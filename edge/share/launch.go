package main

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"syscall"
	"time"
)

var validHost = regexp.MustCompile(`^[a-z0-9-]+[.][a-z0-9-]+[.]ts[.]net[.]$`)

func launch(key string, cfg brokerConfig) func(context.Context, context.CancelFunc, string, sharePolicy, [32]byte) (string, error) {
	return func(ctx context.Context, stop context.CancelFunc, slug string, policy sharePolicy, digest [32]byte) (string, error) {
		dir, err := os.MkdirTemp(cfg.runDir, "node-")
		if err != nil {
			return "", err
		}
		socket := filepath.Join(dir, "ts.sock")
		// Never operate the host daemon. Each link owns its state, socket, and ephemeral identity.
		daemon := exec.CommandContext(
			ctx,
			"tailscaled",
			"--tun=userspace-networking",
			"--state=mem:",
			"--statedir="+dir,
			"--socket="+socket,
			"--port=0",
			"--no-logs-no-support",
		)
		daemon.Cancel = func() error { return daemon.Process.Signal(syscall.SIGTERM) }
		daemon.WaitDelay = 3 * time.Second
		if err = daemon.Start(); err != nil {
			stop()
			_ = os.RemoveAll(dir)
			return "", err
		}
		done := make(chan struct{})
		go func() {
			_ = daemon.Wait()
			stop()
			_ = os.RemoveAll(dir)
			close(done)
		}()
		ready, finish := context.WithTimeout(ctx, 80*time.Second)
		defer finish()
		cli := func(args ...string) ([]byte, error) {
			return exec.CommandContext(ready, "tailscale", append([]string{"--socket=" + socket}, args...)...).Output()
		}
		for {
			if _, err = os.Stat(socket); err == nil {
				break
			}
			select {
			case <-ready.Done():
				stop()
				return "", ready.Err()
			case <-time.After(100 * time.Millisecond):
			}
		}
		name := "share-" + randomHex(10)
		if _, err = cli("up", "--auth-key=file:"+key, "--hostname="+name, "--accept-dns=false", "--accept-routes=false", "--timeout=60s"); err != nil {
			stop()
			return "", err
		}
		status, err := cli("status", "--json")
		var node struct {
			Self struct {
				DNSName string
				Tags    []string
			}
		}
		if err != nil || json.Unmarshal(status, &node) != nil || !validHost.MatchString(node.Self.DNSName) ||
			len(node.Self.Tags) != 1 || node.Self.Tags[0] != cfg.shareTag {
			stop()
			return "", errors.New("invalid Funnel identity")
		}
		host := node.Self.DNSName[:len(node.Self.DNSName)-1]
		listener, err := net.Listen("tcp4", "127.0.0.1:0")
		if err != nil {
			stop()
			return "", err
		}
		deadline, _ := ctx.Deadline()

		gate := &guest{
			host:     host,
			deadline: deadline,
			digest:   digest,
			now:      time.Now,
			app:      appProxy(cfg, slug, policy),
		}
		server := http.Server{
			Handler:           gate,
			ReadHeaderTimeout: 10 * time.Second,
			ReadTimeout:       30 * time.Second,
			IdleTimeout:       60 * time.Second,
			MaxHeaderBytes:    32768,
			BaseContext:       func(net.Listener) context.Context { return ctx },
		}
		// Hold the loopback port until the daemon exits so a replacement process
		// cannot inherit traffic while Funnel is shutting down.
		go func() { <-done; _ = server.Close() }()
		go func() { _ = server.Serve(listener); stop() }()
		if _, err = cli("funnel", "--bg", "--yes", "--https=443", "http://"+listener.Addr().String()); err != nil {
			stop()
			return "", err
		}
		return host, nil
	}
}
