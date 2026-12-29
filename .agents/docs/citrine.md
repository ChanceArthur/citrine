# Citrine internals

## Image, site, and security boundaries

- **Ostree `/etc` merge deletes files identical to what an older image shipped.** Don't ship `/etc` defaults that `site apply` or apps overwrite; removing an old image default deletes matching files until next sync.
- **`secrets.env` is sourced as root.** Only `secrets` writes it (single-quoted values, declared keys only). Never add a read-back verb to `look` or `setup` — the public setup login reaches `setup` before `finish`.
- **Site repo push access = login user, not root.** `conf.sh` reads `citrine.conf` as data; every new `conf_keys` entry needs validation in `conf_fits`. Keys reaching root command args (`IMAGE`, `BACKUP_KEEP`) stay in `site.conf`.
- **Root/user filesystem boundary:** Root creates only a pool volume's top dir (never `citrine-*` or `.*`); user creates subdirs (`pool_dir`) so symlinks inside container volumes can't redirect root's `install -d -o`. Write files under the user's home as the user. `citrine-app` copies the user's staging dir with root `cp -RP` (plain `chown -R` preserves world-writable modes), rejects symlinks/special files and unallowlisted Quadlet directives, and writes generated drop-ins in a separate root-only temp dir. App records on the pool stay root-owned (`restore` replays as root).
- **`defaults.conf` fixed values are hardcoded literally** across units, udev rules, `smb.conf`, sudoers, and Ignition — changing one means updating all of them.
- **GitHub's SSH host key is pinned** in `known_hosts` (not TOFU); rotation breaks sync until an image update ships the new key.
- **`site apply` restarts containers by grepping `*.container`.** App `EnvironmentFile=` must live in its `.container`, not a drop-in. `site apply` owns target units and `citrine-data.conf`; app drop-ins use `app-*.conf`. Units live in `/etc/containers/systemd/users/<uid>` (not `~/.config`; dashboard reads only `users/<uid>`).

## Builds and containers

- **`dnf`, not `rpm-ostree install`, in `Containerfile`:** Fedora 45+ CoreOS base has no `/sysroot`, so `rpm-ostree` fails ("not booted via libostree", fedora-coreos-tracker#2213).
- **`ARG VERSION` stays below the package layer** for layer caching. OCI version label and `created` annotation are required or `rpm-ostree status` displays the CoreOS base's version and timestamp.
- **On-server builds use both `systemd-run --slice` and `--cgroup-parent=citrine-build.slice`:** `--slice` contains podman, `--cgroup-parent` contains `RUN` containers (else `app.slice`). User manager has no `io` delegation.
- **Unpack build context under `umask 022`:** `render` leaves sync at `077`, and `COPY` preserves modes (breaking non-root container users).
- **`podman untag <image>` with no tag arg strips every tag including `latest`** — always name tags to drop.
- **Sync loops until nothing new** because systemd coalesces mid-run starts. `citrine-site-poll` skips the lock so it doesn't queue behind long builds.
- **Setup and first-boot sync with `--no-build`:** user systemd may not be running yet, and a build failure would look like a failed restore and reopen the LAN. `first-boot` starts `citrine-site` and `citrine-cloudflare` when done.
- **Linger is enabled by `first-boot` after the first sync** (not tmpfiles), or the user manager tries pulling private site images before GHCR auth exists.
- **`cloudflared` healthcheck must be `CMD`** (no shell in image), metrics pinned to loopback (else exposed on `edge`), `Notify=healthy` enables auto-update rollback. `--post-quantum` refuses classical key exchange and works only over QUIC (outbound UDP 7844).
- **Node containers need `RunInit=true`:** Node as PID 1 ignores `SIGTERM`.
- **Don't `deploy` right after boot:** stopping units awaiting `Notify=healthy` hangs until systemd's stop timeout.

## Pool and storage

- **Never address the pool by partition.** `citrine-pool` asks whether a pool exists anywhere and waits for `btrfs device ready` — USB drives spin up after `local-fs.target`, and answering early mounts degraded or creates a second empty pool.
- **`citrine-pool-heal` runs `device add` before `device delete missing`** (degraded pool refuses drop first) and stays off the boot path.
- **`mirror_pool` checks for any non-RAID1 profile** (not RAID1 presence): degraded writes create `single` chunks.
- **Directory creation skips existing dirs** (`install -d` would clobber Postgres subuid ownership). `chattr +C` only works on newly created DB dirs.
- **Samba requires SMB3 encryption** as defense-in-depth inside the tailnet (Tailscale falls back to classical WireGuard for pre-1.106 peers); AES-128-GCM stays last for clients without AES-256.
- **Samba `pool` share requires `.pool-ready`:** `smb` isn't ordered after the pool, so writes to an unmounted `/var/mnt/data` hit `/var`.
- **Container mounts use `:Z` (private MCS label).** Moving files between trees over SMB keeps the old label; copy instead.
- **USB adopt udev rule matches `SUBSYSTEMS=="usb"`, never `ID_BUS`:** enclosures passing ATA identity report `ID_BUS=ata`.

## System, networking, and Ignition

- **`citrine-data.service` is a user unit waiting on a pool marker:** rootless containers can't order against system units, and podman creates missing host paths on `/var`.
- **Fixed `USER_UID`:** FCOS `core` takes 1000; quadlets go in `users/<uid>/`, not `users/` (which grants them to every user).
- **`render` and `video` groups are joined in `first-boot`, not Ignition:** FCOS stores them in `/usr/lib/group`, which `useradd --root /sysroot` in initramfs cannot read.
- **`05-citrine-crypto.conf` sorts before `10-citrine-setup.conf` and `50-redhat.conf`:** sshd keeps the first value it reads, and nothing may follow the setup drop-in's `Match`. It governs LAN setup (tailnet SSH uses Tailscale SSH, not `sshd`) and requires OpenSSH 9.0+ clients.
- **`FedoraServer.xml` drops LAN `ssh` on purpose** (`tailscale0` is `trusted`). `Containerfile` must set `DefaultZone=FedoraServer` because CoreOS defaults to `public` (which allows `ssh`).
- **`containment.nft` restricts loopback dashboard access (`7143`) to UID 0 and blocks rootless containers from tailnet addresses and host loopback (`sshd`, `smb`, dashboard, and `SERVE`/`SERVE_TCP`/app loopback backends)**, matching user uid + `/etc/subuid` ranges read at boot (`user@1001.service` requires it; later subuid changes need reboot; pool mount and `citrine-app` refresh loopback ports). `SERVE`/`SERVE_TCP` apply only in `first-boot` (live changes use `sudo tailscale serve`); `dashboard-serve` runs once (gated by `DASHBOARD_SERVE` and its marker) and skips if `:443` is already configured, claimed by `SERVE`/`SERVE_TCP`/apps, or has Funnel enabled. `citrine-app` reserves `:443` and rejects reserved loopback targets.
- **`iso.sh` passes a dummy `--dest-device`:** required by `coreos-installer`; `pick-disk.sh`'s config sorts last and overrides it.
- **No CI deploy job:** Tailnet Lock leaves OAuth-minted nodes unsigned; `podman-auto-update` pulls instead.

## Credentials and Tailscale

- **GHCR auth goes to both `/etc/ostree/auth.json` and `~/.config/containers/auth.json`** (rootless podman ignores `/etc`; `podman login` writes to tmpfs). The `citrine` image must stay public so new installs can rebase.
- **A dead `GH_TOKEN` breaks even public GHCR pulls** (403, no anonymous fallback). Test against `ghcr.io`, never `api.github.com` (cloud egress proxies swap credentials).
- **Tailscale OAuth secrets get `?ephemeral=false&preauthorized=true`** (default ephemeral deletes offline servers); client must carry `tag:server`. Browser login joins untagged (`TS_TAGS` skipped). Under Tailnet Lock, sign new nodes from a signing node. Tagging a live node drops SSH — save ACL SSH rules first.
- **`RESTIC_PASSWORD` cannot be reissued.** A second machine using the live tunnel token splits traffic.

## Updates and signing

- **`zincati.service` is masked:** it locks `rpm-ostree` without `--bypass-driver` and cannot update Citrine.
- **`rpm-ostreed-automatic.timer` drop-in clears `OnBootSec` and `OnUnitInactiveSec`:** stock timer runs daily and 1h after boot, and with `AutomaticUpdatePolicy=apply` each triggers a reboot. `citrine-reboot.timer` isn't dead weight — it reboots manual dashboard-staged updates/rebases.
- **`os.yml` cron runs hours ahead of the update window** because GitHub scheduled runs can start ~6h late.
- **`citrine-boot-check` checks only local health** (avoiding rollback on network blips) and rolls back only to the last healthy deployment (never to plain CoreOS, no ping-pong).
- **`policy.json` applies even to `ostree-unverified-registry:`** (blocking pre-signing tags). Default must be `reject` with each transport opened explicitly (`ostree-image-signed:` refuses `insecureAcceptAnything` default). `matchRepository` lets `latest` verify with the dated tag's signature (stops forgery, not downgrade).
- **Signing key rotation** needs one build signed by the old key shipping the new `/usr/lib/citrine/signing.pub`. Signing secrets belong in the `release` environment (`main`-only); delete any repo-level copies.

## Setup

- **Public setup password has no privileges before `finish`:** not in `wheel`, LAN locked via `ForceCommand`, sudoers allows only `setup` (whose verbs refuse once done).
- **`setup boot` opens LAN with runtime firewall rules only** (runs only when both `setup.done` and `first-boot.done` are absent). Never run `firewall-cmd --reload` during setup.
- **Pool record stops reinstalls from reopening with the public password.** Never store `USER_NAME` in it — reinstalls always create `citrine`.
- **Secrets are requested only over tailnet** (`SSH_CONNECTION` check; `F` bypasses if Tailscale SSH omits it) to avoid LAN TOFU MITM.

## Backups

- **`RESTIC_CACHE_DIR` in `common` is required:** system units have no `$HOME`, so without it every restic command fails (including repo probes — only exit 10 may trigger `restic init`).
- **`restic forget` groups by tag**, not default paths — otherwise new volumes leak old snapshot sets forever.
- **`restore-db` still checks `var/tmp` in old snapshots** (legacy dump location), verifies the dump completion trailer, and rewrites `search_path` with `sed` (Immich dumps set an empty `search_path`).
- **`BACKUP_LABEL` must be ≤11 chars, uppercase** (FAT32/exFAT limit; Windows/macOS uppercase labels while udev matches case-sensitively).
- **R2 needs an S3 API token** (from *Manage R2 API Tokens*, not a bearer token) and `AWS_DEFAULT_REGION=auto`.
