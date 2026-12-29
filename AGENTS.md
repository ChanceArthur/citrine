# Citrine

Generic Fedora CoreOS image (`tree/`, `dashboard/`, `cloudflare/`) shared by every server. It knows no site: servers fetch `SITE_DIR` from `SITE_REPO` at runtime and store secrets in `/etc/citrine/secrets.env`.

## Commands

```bash
./.github/build/os.sh                                                      # build citrine:latest
./.github/build/iso.sh                                                     # build universal install ISO
cd dashboard/web && npm ci && npm run build                                # build web UI assets
cd dashboard && go vet ./... && test -z "$(gofmt -l .)" && go test ./...   # dashboard checks
shellcheck -S warning <scripts>                                            # include conf.sh / common when touched
for t in pool app setup secrets conf cloudflare; do bash .github/test/test-$t.sh; done  # bash 5+ (Homebrew on macOS)
```

Run the matching `.github/test/test-*.sh` (or the full loop) for any touched script:
`pool` (`pool`), `app` (`citrine-app`), `secrets` (`secrets`, `site`), `setup` (`setup`), `cloudflare` (`cloudflare`, `cloudflare/`), `conf` (`conf.sh`, `common`, `backup`, `restore-db`, `containment`).

## Docs

Read before editing; maintain quietly when facts change (fix what is wrong, don't pad):

- [.agents/docs/citrine.md](.agents/docs/citrine.md) — `tree/`, `ignition/`, build/CI
- [.agents/docs/dashboard.md](.agents/docs/dashboard.md) — `dashboard/`, web server, setup TUI
- [.agents/docs/cloudflare.md](.agents/docs/cloudflare.md) — `cloudflare/`, `tree/usr/libexec/citrine/cloudflare`

## Rules

- **No site config in the image or ISO.** Site needs become conf keys in the site's `citrine/`. The ISO is identical for every server.
- **No credentials in the image, this repo, or a site repo.** Secrets enter via `setup`/`secrets`, stay in `/etc/citrine/secrets.env`, and leave only via the pool record and backups.
- **Only a site's `BUILD` builds on-server** (rootless, as user); every other container is a registry image.
- **Never run or source app image contents as root.** `citrine-app` extracts with `podman cp` and parses `app.conf` as data.
- **No heredocs in Containerfiles** — runner podman treats `COPY <<'EOF'` as a filename; use `printf '%s\n'`.
- **Latest everything.** No compatibility fallbacks beyond what the docs name.
- **Zero-comment default.** Add a comment only for non-obvious "why" (prefer a `.agents/docs/` pointer). Keep `.md` free of anything readable from code and never copy code values into prose.
