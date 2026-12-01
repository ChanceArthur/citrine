# Dashboard internals

## Login session

- `profile.d/dashboard.sh` checks interactive login shell + tty because Fedora's `/etc/bashrc` sources `profile.d` for non-login shells. `CITRINE_DASHBOARD` guards shells spawned by the dashboard. `dashboard --login && exit` falls back to a shell on crash; `ssh -t <host> bash` bypasses the dashboard (`bash -l` launches it).
- **Reboot and poweroff quit the dashboard before calling systemd (`spec.last`):** otherwise SSH drops before leaving alt-screen/mouse-reporting, flooding the client's terminal with escape codes.
- **`--setup` runs standalone `setup.go`** so the main app never runs under the public setup password.

## Execution and probes

- **State changes run as systemd units** (`systemctl start` / `systemd-run --collect`). Use a new session only when passwordless — sudo caches passwords per tty.
- **User is in `wheel` (password required; FCOS NOPASSWD is `sudo`).** `/etc/sudoers.d/citrine` grants NOPASSWD for `look` and `setup` — keep `look` strictly read-only with validated args. Because that makes `sudo -n -l` succeed uncached, actions check `sudo -n -v`.
- **Secrets pass via `spec.stdin` directly** (never `argv` or `systemd-run`, which leak to `/proc` and journal).
- **CLI contracts:** dashboard invokes `usb-adopt … force`, `restore-db` (answers `yes` via `StandardInputText`), `secrets`, `citrine-app`, `deploy`, `setup`, and `look`. Keep flags, prompts, and output in sync.
- **Child commands run with `LC_ALL=C.UTF-8`** (`btrfs scrub status` localizes dates).
- **`podman auto-update --dry-run` skips units without `AutoUpdate`:** remaining images compare `skopeo inspect --raw` (or platform manifest) digest against local `RepoDigests`.
- **Containers come from `/etc/containers/systemd/users/<uid>` quadlets, not `podman ps`** (quadlets run with `--rm`, dropping failed containers).
- **Container shell uses `podman exec --detach-keys=`** (default `ctrl+p` eats shell history). Wrapper exits 0 so nonzero means podman failure or missing shell (`126`/`127`), not the last command's exit code.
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

## Drawing

- **`Canvas.Compose(layer)` ignores X/Y and clears the canvas** — use `Compositor`.
- **Huh sizes groups at 80 cols until `WindowSizeMsg`** — `open` sends one so narrow dialogs show buttons.
- **Bubbles `ShortHelpView` overflows when `…` doesn't fit** — `shortHelp` shrinks width until it fits.
- **Tabs handling ↑↓ must implement `selector`**, else the outer scroller captures arrows.
- **`TERM=linux` (console) lacks heavy/eighth-block/rounded glyphs** (`theme.plain`). Dashboard colors stay independent of sites.
