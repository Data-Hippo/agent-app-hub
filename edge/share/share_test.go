package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testConfig(upstream *url.URL, runDir string) brokerConfig {
	return brokerConfig{
		hubDomain:   "apps.example.com",
		routingMode: "subdomain",
		appsDir:     runDir,
		socketPath:  filepath.Join(runDir, "share.sock"),
		runDir:      runDir,
		shareTag:    "tag:agent-app-hub-share",
		upstreamURL: upstream,
		lifetime:    72 * time.Hour,
		limit:       8,
	}
}

func issue(b *broker, method, slug string, change func(*http.Request)) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "/api/platform/apps/"+slug+"/share", nil)
	r.Host = b.cfg.hubDomain
	r.Header.Set("Origin", "https://"+b.cfg.hubDomain)
	r.Header.Set("X-Agent-App-Hub-User-Email", "reviewer@example.com")
	r.Header.Set("X-Agent-App-Hub-Actor", "human")
	r.Header.Set("X-Agent-App-Hub-Share", "1")
	if change != nil {
		change(r)
	}
	w := httptest.NewRecorder()
	b.ServeHTTP(w, r)
	return w
}

func TestOnlyHumanShares(t *testing.T) {
	u, _ := url.Parse("http://127.0.0.1:3000")
	cfg := testConfig(u, t.TempDir())
	b := &broker{
		cfg:    cfg,
		ctx:    context.Background(),
		active: make(map[*lease]bool),
		lookup: func(s string) (sharePolicy, bool) { return defaultSharePolicy(), s == "demo" || s == "other" },
	}
	for _, field := range []string{"Origin", "X-Agent-App-Hub-Actor", "X-Agent-App-Hub-User-Email", "X-Agent-App-Hub-Share"} {
		if issue(b, "POST", "demo", func(r *http.Request) { r.Header.Del(field) }).Code != 403 {
			t.Fatal(field)
		}
	}
	for _, change := range []func(*http.Request){
		func(r *http.Request) { r.Header.Set("Origin", "https://foo."+cfg.hubDomain) },
		func(r *http.Request) { r.Host = "foo." + cfg.hubDomain },
		func(r *http.Request) { r.Header.Set("X-Agent-App-Hub-Actor", "agent") },
	} {
		if issue(b, "POST", "demo", change).Code != 403 || issue(b, "DELETE", "demo", change).Code != 403 {
			t.Fatal("untrusted action")
		}
	}
	for _, slug := range []string{"unknown", "Herdr", "a/b", "herdr", "../foo", "foo.bar", "%2e%2e"} {
		if issue(b, "POST", slug, nil).Code != 404 {
			t.Fatal(slug)
		}
	}
	var calls []context.Context
	b.start = func(ctx context.Context, _ context.CancelFunc, _ string, _ sharePolicy, _ [32]byte) (string, error) {
		calls = append(calls, ctx)
		return "sample.demo.ts.net", nil
	}
	for i := 0; i < cfg.limit; i++ {
		slug := "demo"
		if i == 0 {
			slug = "other"
		}
		if issue(b, "POST", slug, nil).Code != 200 {
			t.Fatal("creation")
		}
	}
	if issue(b, "POST", "demo", nil).Code != 429 {
		t.Fatal("link cap")
	}
	if issue(b, "DELETE", "demo", nil).Code != 200 {
		t.Fatal("revoke")
	}
	for i, ctx := range calls {
		if (ctx.Err() == nil) != (i == 0) {
			t.Fatal("revocation scope")
		}
	}
	issue(b, "DELETE", "other", nil)
}

func TestGuestExpiry(t *testing.T) {
	start := time.Now()
	now := start
	key := strings.Repeat("a", 64)
	g := &guest{
		host:     "sample.demo.ts.net",
		digest:   sha256.Sum256([]byte(key)),
		deadline: start.Add(72 * time.Hour),
		now:      func() time.Time { return now },
		app:      http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) }),
	}
	check := func(method, path, body, token string, code int) {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Host = g.host
		r.Header.Set("Origin", "https://"+g.host)
		r.Header.Set("Cookie", cookieName+"="+token)
		w := httptest.NewRecorder()
		g.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%s %s got %d", method, path, w.Code)
		}
	}
	check("POST", exchange, key, "", 204)
	check("POST", exchange, "bad", "", 404)
	check("GET", landing, "", "", 200)
	check("GET", "/", "", "", 404)
	for _, p := range []string{"/_herdr", "/herdr", "/healthz", "/api/platform", "/api/platform/apps", "/foo/../api/platform", "//api/platform", "/%61pi/plat%66orm/", "/api%252Fplatform", "/.env", "/.git/config"} {
		check("GET", p, "", key, 404)
	}
	check("POST", "/", "", key, 404)
	check("DELETE", "/", "", key, 404)
	now = start.Add(72*time.Hour - time.Second)
	check("GET", "/", "", key, 200)
	now = now.Add(time.Second)
	check("GET", "/", "", key, 410)
	check("POST", exchange, key, "", 410)
}

func TestOneLink(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir+":/bin:/usr/bin")
	t.Setenv("MOCK_DIR", dir)
	if err := os.WriteFile(filepath.Join(dir, "tailscaled"), []byte(`#!/bin/sh
set -eu
for arg in "$@"; do
 case "$arg" in --socket=*) touch "${arg#--socket=}";; esac
done
exec sleep 30
`), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "tailscale"), []byte(`#!/bin/sh
set -eu
test -f "${1#--socket=}"
case "$2" in
 up) test "$3" = --auth-key=file:/mock/key ;;
 status) echo '{"Self":{"DNSName":"share.example.ts.net.","Tags":["tag:agent-app-hub-share"]}}' ;;
 funnel) test "$3" = --bg; printf %s "$6" >"$MOCK_DIR/port";;
 *) exit 1;;
esac
`), 0700); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != "demo.apps.example.com" || r.Header.Get("Range") != "bytes=0-12" {
			t.Error("lost app host or range")
		}
		for _, k := range []string{"X-Agent-App-Hub-Actor", "X-Agent-App-Hub-User-Email", "Tailscale-Funnel-Request", "Cookie", "Authorization", "X-Forwarded-Host"} {
			if r.Header.Get(k) != "" {
				t.Error("header leaked", k)
			}
		}
		if r.URL.Path == "/assets/redirect" {
			http.Redirect(w, r, "https://apps.example.com", 302)
			return
		}
		w.Header().Set("Set-Cookie", "unsafe=1")
		_, _ = io.WriteString(w, "demo body")
	}))
	defer upstream.Close()
	target, _ := url.Parse(upstream.URL)
	cfg := testConfig(target, dir)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	b := &broker{
		cfg:    cfg,
		ctx:    ctx,
		active: make(map[*lease]bool),
		lookup: func(s string) (sharePolicy, bool) { return defaultSharePolicy(), s == "demo" },
		start:  launch("/mock/key", cfg),
	}
	start := time.Now()
	w := issue(b, "POST", "demo", nil)
	var link struct {
		URL       string
		ExpiresAt time.Time
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &link) != nil {
		t.Fatal(w.Body.String())
	}
	if link.ExpiresAt.Before(start.Add(72*time.Hour)) || link.ExpiresAt.After(time.Now().Add(72*time.Hour)) {
		t.Fatal(link.ExpiresAt)
	}
	u, err := url.Parse(link.URL)
	if err != nil || u.Host != "share.example.ts.net" || len(u.Fragment) != 64 || u.Path != landing {
		t.Fatal("link")
	}
	base, err := os.ReadFile(filepath.Join(dir, "port"))
	if err != nil {
		t.Fatal(err)
	}
	visit := func(method, path, body, cookie string, want int) *http.Response {
		req, err := http.NewRequest(method, string(base)+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Host = u.Host
		req.Header.Set("Origin", "https://"+u.Host)
		req.Header.Set("Cookie", cookie+"; private=1")
		req.Header.Set("X-Agent-App-Hub-Actor", "human")
		req.Header.Set("Authorization", "Bearer test")
		req.Header.Set("Range", "bytes=0-12")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != want || res.Header.Get("Cache-Control") != "private, no-store" {
			t.Fatalf("%s %d", path, res.StatusCode)
		}
		return res
	}
	visit("GET", "/", "", "", 404)
	c := visit("POST", exchange, u.Fragment, "", 204).Cookies()[0]
	if !c.Secure || !c.HttpOnly || c.Expires.Unix() != link.ExpiresAt.Unix() {
		t.Fatal("cookie")
	}
	if len(visit("GET", "/", "", c.String(), 200).Cookies()) > 0 {
		t.Fatal("upstream cookie")
	}
	visit("GET", "/assets/redirect", "", c.String(), 502)
	issue(b, "DELETE", "demo", nil)
	for i := 0; i < 50; i++ {
		nodes, _ := filepath.Glob(filepath.Join(dir, "node-*"))
		if len(nodes) == 0 {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("node survived revocation")
}

func TestDeclarativeSharePoliciesAndPathMode(t *testing.T) {
	var lastHost, lastPath string
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lastHost = r.Host
		lastPath = r.URL.RequestURI()
		w.WriteHeader(200)
	}))
	defer s.Close()
	u, _ := url.Parse(s.URL)
	cfg := testConfig(u, t.TempDir())

	rootOnly := sharePolicy{Mode: "root-only", RewriteRoot: "/guest"}
	allRead := sharePolicy{Mode: "all-read", AllowPaths: []string{"/api/public-feed"}}
	assets := sharePolicy{Mode: "assets"}

	for _, row := range []struct {
		policy sharePolicy
		path   string
		want   int
		expect string
	}{
		{rootOnly, "/?secret=no", 200, "/guest"},
		{rootOnly, "/api/state", 404, ""},
		{rootOnly, "/settings", 404, ""},
		{assets, "/", 200, "/"},
		{assets, "/assets/app.js", 200, "/assets/app.js"},
		{assets, "/api/private", 404, ""},
		{allRead, "/docs/intro", 200, "/docs/intro"},
		{allRead, "/api/public-feed", 200, "/api/public-feed"},
		{allRead, "/api/private", 404, ""},
	} {
		lastPath = ""
		w := httptest.NewRecorder()
		appProxy(cfg, "demo", row.policy).ServeHTTP(w, httptest.NewRequest("GET", row.path, nil))
		if w.Code != row.want {
			t.Errorf("mode=%s path=%s got %d want %d", row.policy.Mode, row.path, w.Code, row.want)
		}
		if row.want == 200 && lastPath != row.expect {
			t.Errorf("mode=%s path=%s upstream path=%q want %q", row.policy.Mode, row.path, lastPath, row.expect)
		}
	}

	// Verify path routing mode forwards to /s/<slug><path> on the hub host
	pathCfg := cfg
	pathCfg.routingMode = "path"
	pathCfg.hubDomain = "mybox.tail123.ts.net"
	w := httptest.NewRecorder()
	appProxy(pathCfg, "demo", assets).ServeHTTP(w, httptest.NewRequest("GET", "/assets/logo.svg", nil))
	if w.Code != 200 || lastHost != "mybox.tail123.ts.net" || lastPath != "/s/demo/assets/logo.svg" {
		t.Fatalf("path mode mismatch: code=%d host=%q path=%q", w.Code, lastHost, lastPath)
	}
}
