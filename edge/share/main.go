// The private Caddy edge authenticates tailnet identities. Only its Unix
// socket route may request a new node. No commands or targets come from apps.
package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

type brokerConfig struct {
	hubDomain   string
	routingMode string // "subdomain" | "path"
	appsDir     string
	socketPath  string
	runDir      string
	shareTag    string
	upstreamURL *url.URL
	lifetime    time.Duration
	limit       int
}

func loadConfig() brokerConfig {
	env := func(key, fallback string) string {
		if v := strings.TrimSpace(os.Getenv(key)); v != "" {
			return v
		}
		return fallback
	}
	ttlHours, err := strconv.Atoi(env("AGENT_APP_HUB_SHARE_TTL_HOURS", "72"))
	if err != nil || ttlHours <= 0 || ttlHours > 720 {
		ttlHours = 72
	}
	limit, err := strconv.Atoi(env("AGENT_APP_HUB_SHARE_LIMIT", "8"))
	if err != nil || limit <= 0 || limit > 64 {
		limit = 8
	}
	up, err := url.Parse(env("AGENT_APP_HUB_HUB_UPSTREAM", "http://127.0.0.1:3000"))
	if err != nil || up.Host == "" {
		log.Fatal("invalid AGENT_APP_HUB_HUB_UPSTREAM")
	}
	root := env("AGENT_APP_HUB_ROOT", "/srv/agent-app-hub")
	appsDir := env("AGENT_APP_HUB_APPS_DIR", filepath.Join(root, "repo", "apps"))
	mode := env("AGENT_APP_HUB_ROUTING_MODE", "subdomain")
	if mode != "subdomain" && mode != "path" {
		mode = "subdomain"
	}
	return brokerConfig{
		hubDomain:   strings.ToLower(env("AGENT_APP_HUB_DOMAIN", "apps.example.com")),
		routingMode: mode,
		appsDir:     appsDir,
		socketPath:  env("AGENT_APP_HUB_SHARE_SOCKET", "/run/agent-app-hub-share/share.sock"),
		runDir:      env("AGENT_APP_HUB_SHARE_RUN_DIR", "/run/agent-app-hub-share"),
		shareTag:    env("AGENT_APP_HUB_SHARE_TAG", "tag:agent-app-hub-share"),
		upstreamURL: up,
		lifetime:    time.Duration(ttlHours) * time.Hour,
		limit:       limit,
	}
}

var endpoint = regexp.MustCompile(`^/api/platform/apps/([a-z0-9][a-z0-9-]{0,39})/share$`)

func isReservedSlug(slug string) bool {
	switch slug {
	case "www", "api", "apps", "herdr", "admin", "auth", "agent", "chat", "dev", "local", "mail", "share", "s":
		return true
	}
	return false
}

func loadAppPolicy(appsDir, slug string) (sharePolicy, bool) {
	if isReservedSlug(slug) {
		return sharePolicy{}, false
	}
	p := filepath.Join(appsDir, slug, "app.json")
	raw, err := os.ReadFile(p)
	if err != nil {
		return sharePolicy{}, false
	}
	var manifest struct {
		Slug  string       `json:"slug"`
		Share *sharePolicy `json:"share"`
	}
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return sharePolicy{}, false
	}
	if manifest.Slug != "" && manifest.Slug != slug {
		return sharePolicy{}, false
	}
	if manifest.Share != nil {
		return normalizePolicy(*manifest.Share), true
	}
	return defaultSharePolicy(), true
}

type lease struct {
	slug string
	stop context.CancelFunc
}

type broker struct {
	cfg      brokerConfig
	mu       sync.Mutex
	active   map[*lease]bool
	lookup   func(slug string) (sharePolicy, bool)
	start    func(ctx context.Context, stop context.CancelFunc, slug string, policy sharePolicy, digest [32]byte) (string, error)
	ctx      context.Context
}

func result(w http.ResponseWriter, code int, body map[string]any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(body)
}

func (b *broker) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	privateHeaders(w)
	fail := func(code int, s string) { result(w, code, map[string]any{"error": s}) }
	if r.Host != b.cfg.hubDomain ||
		r.Header.Get("Origin") != "https://"+b.cfg.hubDomain ||
		r.Header.Get("X-Agent-App-Hub-Actor") != "human" ||
		r.Header.Get("X-Agent-App-Hub-User-Email") == "" ||
		r.Header.Get("X-Agent-App-Hub-Share") != "1" {
		fail(403, "Only signed-in people can share apps.")
		return
	}
	m := endpoint.FindStringSubmatch(r.URL.EscapedPath())
	if m == nil {
		fail(404, "Unknown share route.")
		return
	}
	slug := m[1]
	// A deleted app can still have outstanding links.
	if r.Method == "DELETE" {
		b.mu.Lock()
		revoked := 0
		for l := range b.active {
			if l.slug == slug {
				l.stop()
				revoked++
			}
		}
		b.mu.Unlock()
		result(w, 200, map[string]any{"revoked": revoked})
		return
	}
	if r.Method != "POST" {
		fail(405, "Use POST or DELETE.")
		return
	}
	policy, ok := b.lookup(slug)
	if !ok {
		fail(404, "Unknown app.")
		return
	}
	b.mu.Lock()
	if len(b.active) >= b.cfg.limit {
		b.mu.Unlock()
		fail(429, "Revoke an existing link before sharing again.")
		return
	}
	ctx, stop := context.WithTimeout(b.ctx, b.cfg.lifetime)
	l := &lease{slug: slug, stop: stop}
	b.active[l] = true
	b.mu.Unlock()
	context.AfterFunc(ctx, func() {
		b.mu.Lock()
		delete(b.active, l)
		b.mu.Unlock()
	})
	cancelOnDisconnect := context.AfterFunc(r.Context(), stop)
	token := randomHex(32)
	host, err := b.start(ctx, stop, slug, policy, sha256.Sum256([]byte(token)))
	if !cancelOnDisconnect() || err != nil || ctx.Err() != nil {
		stop()
		fail(503, "Funnel unavailable. Check the share service and tailnet policy.")
		return
	}
	expiry, _ := ctx.Deadline()
	result(w, 200, map[string]any{"url": "https://" + host + landing + "#" + token, "expiresAt": expiry.UTC()})
}

func randomHex(n int) string {
	raw := make([]byte, n)
	if _, err := rand.Read(raw); err != nil {
		panic(err)
	}
	return hex.EncodeToString(raw)
}

func main() {
	cfg := loadConfig()
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer cancel()
	dir := os.Getenv("CREDENTIALS_DIRECTORY")
	if !strings.HasPrefix(dir, "/") {
		log.Fatal("missing credentials directory")
	}
	key := filepath.Join(dir, "funnel-key")
	if f, err := os.Stat(key); err != nil || f.Size() == 0 {
		log.Fatal("missing Funnel key")
	}
	if err := os.Remove(cfg.socketPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Fatal(err)
	}
	listener, err := net.Listen("unix", cfg.socketPath)
	if err != nil {
		log.Fatal(err)
	}
	if err = os.Chmod(cfg.socketPath, 0660); err != nil {
		log.Fatal(err)
	}
	b := &broker{
		cfg:    cfg,
		ctx:    ctx,
		active: make(map[*lease]bool),
		lookup: func(slug string) (sharePolicy, bool) { return loadAppPolicy(cfg.appsDir, slug) },
		start:  launch(key, cfg),
	}
	server := http.Server{
		Handler:           b,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      100 * time.Second,
		MaxHeaderBytes:    16384,
	}
	go func() { <-ctx.Done(); _ = server.Close() }()
	if err := server.Serve(listener); err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
