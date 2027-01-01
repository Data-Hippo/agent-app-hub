// One public origin per link. The Hub, Herdr, and other apps are never targets.
package main

import (
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"strings"
	"time"
)

const landing = "/_preview/open"
const exchange = "/_preview/session"
const cookieName = "__Host-preview"
const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Private preview</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#1a1d33;color:#eef0fa;font:15px/1.55 ui-sans-serif,system-ui,-apple-system,sans-serif;background-image:linear-gradient(rgba(241,242,246,.014) 1px,transparent 1px),linear-gradient(90deg,rgba(241,242,246,.014) 1px,transparent 1px);background-size:64px 48px}main{width:min(420px,100%);background:#232744;border:1px solid #32365a;border-radius:14px;padding:28px;box-shadow:0 16px 40px rgba(4,5,16,.45)}h1{margin:0 0 8px;font-size:20px;letter-spacing:-.015em}p{margin:0 0 20px;color:#b6bad6}button{font:600 14px/1 ui-sans-serif,system-ui,sans-serif;padding:11px 16px;background:#8e9bf0;color:#0e0f1c;border:0;border-radius:8px;cursor:pointer}button:hover{background:#a9b3f5}button:disabled{opacity:.65;cursor:default}</style>
<main><h1>Private preview</h1><p>This read-only preview link expires automatically.</p><button>Open preview</button></main>
<script>
const key=location.hash.slice(1)
history.replaceState(null,'',location.pathname)
const button=document.querySelector('button')
button.onclick=async()=>{
 button.disabled=true
 try {
 const response=await fetch('/_preview/session',{method:'POST',body:key})
 if(response.ok){location.replace('/');return}
 }catch{}
 button.textContent='Link unavailable'
}
</script></html>`

// sharePolicy comes from each app's app.json "share" block.
// Modes:
//   - "assets" (default): allows /, /favicon.ico, /assets/*, plus any allow_paths.
//   - "all-read": allows all read-only GET/HEAD paths except /api/* unless listed in allow_paths.
//   - "root-only": allows only / (optionally rewritten via rewrite_root, e.g. "/guest").
type sharePolicy struct {
	Mode        string   `json:"mode"`
	RewriteRoot string   `json:"rewrite_root"`
	AllowPaths  []string `json:"allow_paths"`
}

func defaultSharePolicy() sharePolicy {
	return sharePolicy{Mode: "assets"}
}

func normalizePolicy(p sharePolicy) sharePolicy {
	switch p.Mode {
	case "assets", "all-read", "root-only":
	default:
		p.Mode = "assets"
	}
	if p.RewriteRoot != "" && !strings.HasPrefix(p.RewriteRoot, "/") {
		p.RewriteRoot = ""
	}
	var cleaned []string
	for _, ap := range p.AllowPaths {
		if strings.HasPrefix(ap, "/") && !strings.ContainsAny(ap, "\\%?#") {
			cleaned = append(cleaned, ap)
		}
	}
	p.AllowPaths = cleaned
	return p
}

func pathExplicitlyAllowed(reqPath string, allowPaths []string) bool {
	for _, ap := range allowPaths {
		if strings.HasSuffix(ap, "/") {
			if strings.HasPrefix(reqPath, ap) {
				return true
			}
		} else if reqPath == ap {
			return true
		}
	}
	return false
}

type guest struct {
	host     string
	digest   [32]byte
	deadline time.Time
	now      func() time.Time
	app      http.Handler
}

func (g *guest) valid(token string) bool {
	sum := sha256.Sum256([]byte(token))
	return len(token) == 64 && subtle.ConstantTimeCompare(sum[:], g.digest[:]) == 1
}

func privateHeaders(w http.ResponseWriter) {
	w.Header().Set("X-Robots-Tag", "noindex, nofollow, noarchive")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Cache-Control", "private, no-store")
}

func (g *guest) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	privateHeaders(w)
	if r.Context().Err() != nil || r.Host != g.host || r.URL.IsAbs() || r.Header.Get("Upgrade") != "" {
		http.NotFound(w, r)
		return
	}
	if !g.now().Before(g.deadline) {
		http.Error(w, "Expired", 410)
		return
	}
	switch r.URL.Path {
	case landing:
		if r.Method != "GET" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
		_, _ = io.WriteString(w, page)
		return
	case exchange:
		if r.Method != "POST" || r.Header.Get("Origin") != "https://"+g.host {
			http.NotFound(w, r)
			return
		}
		b, err := io.ReadAll(io.LimitReader(r.Body, 65))
		if err != nil || !g.valid(string(b)) || !g.now().Before(g.deadline) {
			http.NotFound(w, r)
			return
		}
		http.SetCookie(w, &http.Cookie{Name: cookieName, Value: string(b), Path: "/", HttpOnly: true, Secure: true, SameSite: http.SameSiteLaxMode, Expires: g.deadline})
		w.WriteHeader(http.StatusNoContent)
		return
	}
	c, err := r.Cookie(cookieName)
	if err != nil || !g.valid(c.Value) || !publicRequest(r) {
		http.NotFound(w, r)
		return
	}
	g.app.ServeHTTP(w, r)
}

// Refuse ambiguous paths rather than relying on identical normalization across proxies.
func publicRequest(r *http.Request) bool {
	if r.Header.Get("Service-Worker") != "" || (r.Method != "GET" && r.Method != "HEAD") || r.ContentLength != 0 || len(r.TransferEncoding) > 0 {
		return false
	}
	p := strings.ToLower(r.URL.Path)
	if !strings.HasPrefix(p, "/") || strings.ContainsAny(p, "\\%?#") || (p != "/" && path.Clean(p) != strings.TrimSuffix(p, "/")) {
		return false
	}
	for _, blocked := range []string{"/api/platform", "/healthz", "/_herdr", "/herdr", "/_preview", "/.git", "/.env"} {
		if p == blocked || strings.HasPrefix(p, blocked+"/") {
			return false
		}
	}
	return true
}

func appProxy(cfg brokerConfig, slug string, policy sharePolicy) http.Handler {
	policy = normalizePolicy(policy)
	proxy := &httputil.ReverseProxy{
		Rewrite: func(p *httputil.ProxyRequest) {
			p.SetURL(cfg.upstreamURL)
			if cfg.routingMode == "path" {
				p.Out.Host = cfg.hubDomain
				p.Out.URL.Path = "/s/" + slug + p.In.URL.Path
				p.Out.URL.RawPath = ""
			} else {
				p.Out.Host = slug + "." + cfg.hubDomain
			}
			p.Out.Header = make(http.Header)
			for _, k := range []string{"Accept", "Accept-Language", "Range", "If-Range"} {
				if v := p.In.Header.Get(k); v != "" {
					p.Out.Header.Set(k, v)
				}
			}
			p.Out.Header.Set("Accept-Encoding", "identity")
			p.Out.Header.Set("X-Forwarded-Proto", "https")
			p.Out.Trailer = nil
		},
		ModifyResponse: func(r *http.Response) error {
			if loc := r.Header.Get("Location"); loc != "" {
				u, err := url.Parse(loc)
				if err != nil || u.IsAbs() || u.Host != "" || !strings.HasPrefix(loc, "/") || strings.HasPrefix(loc, "//") || strings.Contains(u.Path, "\\") {
					return errors.New("external redirect blocked")
				}
			}
			for _, k := range []string{"Refresh", "Set-Cookie", "Cache-Control", "Referrer-Policy", "X-Robots-Tag", "Access-Control-Allow-Origin", "Access-Control-Allow-Credentials", "Service-Worker-Allowed"} {
				r.Header.Del(k)
			}
			r.Header.Add("Content-Security-Policy", "frame-ancestors 'none'")
			return nil
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reqPath := r.URL.Path
		switch policy.Mode {
		case "root-only":
			if reqPath != "/" && !pathExplicitlyAllowed(reqPath, policy.AllowPaths) {
				http.NotFound(w, r)
				return
			}
			if reqPath == "/" && policy.RewriteRoot != "" {
				r.URL.Path = policy.RewriteRoot
				r.URL.RawPath = ""
			}
			r.URL.RawQuery = ""
		case "all-read":
			if strings.HasPrefix(strings.ToLower(reqPath), "/api/") && !pathExplicitlyAllowed(reqPath, policy.AllowPaths) {
				http.NotFound(w, r)
				return
			}
		default: // "assets"
			if reqPath != "/" &&
				reqPath != "/favicon.ico" &&
				!strings.HasPrefix(reqPath, "/assets/") &&
				!pathExplicitlyAllowed(reqPath, policy.AllowPaths) {
				http.NotFound(w, r)
				return
			}
			r.URL.RawQuery = ""
		}
		proxy.ServeHTTP(w, r)
	})
}
