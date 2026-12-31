# Dashboard internals

## Web server, setup, and auth

- **User service on loopback, exposed via Tailscale Serve:** `citrine-dashboard.service` runs as the pool user (started at boot once `first-boot` enables linger) and refuses to start while setup is pending or on a non-loopback `--listen` address; `dashboard-serve` (called from `first-boot` and `citrine-dashboard-serve.service` for upgrades) exposes it over Tailscale HTTPS unless the site's `SERVE`/`SERVE_TCP` already claims the port. `containment.nft` blocks rootless containers from the dashboard's loopback port while root-owned `tailscaled` can still proxy to it. Proxy headers (`X-Forwarded-Proto`, `Tailscale-User-*`) are trusted only from loopback peers.
- **`--setup` stays a standalone SSH TUI** (`setup.go` + `setup_tui.go`) so the main server never runs under the public setup password. Post-setup SSH drops straight to a normal shell.
- **Authenticated sessions, passkeys, and no-TTY sudo:** every `/api/*` route and `/api/terminal/ws` (outside `/api/sudo/{status,unlock,lock}` and `/api/passkeys/login/{begin,finish}`) requires an authenticated `HttpOnly; SameSite=Strict` session cookie (unless running in `sudoFree`). WebAuthn passkeys (stored in `~/.config/citrine/passkeys.json`, scoped per RP ID on Tailscale HTTPS or `localhost`, enrolled/deleted only with sudo unlocked) open passkey-only sessions without a cached password; root actions and passkey mutations return `401 sudo_required` and step up via `/api/sudo/unlock`, rotating the cookie while preserving active streams. Verified passwords stay in memory as zeroable `[]byte` slices with idle/absolute TTL, periodic background reaping, unlock backoff/concurrency caps, and immediate cancellation of session-bound SSE, log, and PTY streams on lock or expiry. Root actions run via `sudo -k -S -p ""`; when a root action also sends `stdin` (`secrets set`), it authenticates via `sudo -k -A` over a single-use `0700` runtime-dir Unix socket (verifying `SO_PEERCRED`) so credentials never share stdin with secrets.
- **Host, CSRF, and WebSocket checks:** `Host` allowlisting blocks DNS rebinding; API requests block cross-site `Sec-Fetch-Site`; mutating endpoints require same-origin (matching scheme and host) plus `X-Citrine: 1`; WebSocket PTY upgrades require auth and same-origin.
- **Zero-idle polling:** the probe scheduler runs only while at least one SSE client is connected, and reloads config automatically when `/etc/citrine` config or `dashboard.env` changes on disk.
- **Reboot, poweroff, and dashboard self-restart delay briefly** (`spec.delay`) so the HTTP response and SSE event reach the browser before the connection drops.

## Execution, probes, and terminals

- **State changes run as systemd units** (`systemctl start` / `systemd-run --collect`) detached in their own session.
- **User is in `wheel` (password required; FCOS NOPASSWD is `sudo`).** `/etc/sudoers.d/citrine` grants NOPASSWD for `look` and `setup` — keep `look` strictly read-only with validated args.
- **Secrets pass via `spec.stdin` directly** (never `argv` or `systemd-run`, which leak to `/proc` and journal).
- **CLI contracts:** dashboard invokes `usb-adopt … force`, `restore-db` (answers `yes` via `StandardInputText`), `secrets`, `citrine-app`, `deploy`, `setup`, and `look`. Keep flags, prompts, and output in sync.
- **Child commands run with `LC_ALL=C.UTF-8`** (`btrfs scrub status` localizes dates).
- **`podman auto-update --dry-run` skips units without `AutoUpdate`:** remaining images compare `skopeo inspect --raw` (or platform manifest) digest against local `RepoDigests`.
- **Containers come from `/etc/containers/systemd/users/<uid>` quadlets, not `podman ps`** (quadlets run with `--rm`, dropping failed containers).
- **In-browser PTY terminals** (host shell, container shell, `agy`) validate container names against known running quadlets, require `install=1` confirmation when `agy` isn't installed yet, cap concurrent sessions with an idle timeout, use `podman exec --detach-keys=` with an `exit 0` wrapper (so nonzero means podman failure or missing shell, not the last command's exit code), and bound PTY drain before closing on process exit.
- **Systemd forgets exit status across reboots.** User manager logs `Deactivated successfully` at debug, so user-unit success uses `UNIT_STARTED` ("Finished"). Timers retain last trigger only via `Persistent=true`.
- **Podman logs all container stderr at journal priority 3** (noisy for `cloudflared`/Postgres) — filter by parsed log level, not `journalctl -p`.
- **Tailscale SELinux health warning is intentionally suppressed** (always fires on enforcing FCOS).

## Cloudflare

- **Token lives in `/etc/citrine/env/dashboard.env`** (`secrets.env` is root-only).
- **Free plan limits:** 31d retention, max 30d/query; no grouped `firewallEventsAdaptive` (rule names exist only on raw events); no raw HTTP logs, Tail Workers, or Logpush; Workers Logs keep 3d.
- **`link_maze_injected` is a served page, not a block** — only `link_maze_visited` is a caught bot.
- **Visitors come from `dashboard --visits` tailing Worker logs into `citrine-visits` journal.** Tails stop silently at `expires_at` without closing the socket, so `--visits` overlaps a new tail and dedupes by `cf-ray` (max 10 tails/Worker; busy Workers sample). WebSocket pings detect dead TCP paths in seconds (TCP keepalive takes minutes; pings don't prevent NAT/IPv4 drops).
- **Dead-tail warning ignores `cacheStatus == "none"`** (edge-served `/cdn-cgi/`, redirects, `robots.txt` bypass Worker); Worker-less `_astro/*` routes still count.
- **Stops GraphQL query is separate:** one unknown field fails every alias in the request.
- **Worker origin fetches count as a second request** in `httpRequestsAdaptiveGroups` — filter `eyeball`, except for origin timing.
- **Shield 403 isn't a firewall event:** inferred from eyeball 403 with no security source (assumes the site never returns 403). Free omits `clientAsn`, query string, and ray.
