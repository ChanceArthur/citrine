#!/bin/bash
set -u
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
L=$repo/tree/usr/lib/citrine
X=$repo/tree/usr/libexec/citrine
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
fails=0
rc=0
: >"$T/out"
: >"$T/calls"

mkdir -p "$T/lib" "$T/etc" "$T/bin" "$T/pool"
sed -e "s|^POOL_MOUNT=.*|POOL_MOUNT=$T/pool|" "$L/defaults.conf" >"$T/lib/defaults.conf"
cp "$L/secrets.conf" "$T/lib/"
sed -e "s|/usr/lib/citrine/|$T/lib/|g" "$L/conf.sh" >"$T/lib/conf.sh"

want() {
  if eval "$2"; then
    echo "ok    $1"
  else
    echo "FAIL  $1 (rc=$rc)"
    sed 's/^/      /' "$T/out" "$T/calls"
    fails=$((fails + 1))
  fi
}

# Prints a variable after reading a conf, the way a root script would see it.
read_as() {
  printf '%s\n' "$1" >"$T/conf"
  (
    set -euo pipefail
    . "$T/lib/defaults.conf"
    . "$T/lib/conf.sh"
    conf_read "$T/conf"
    printf '%s' "${!2:-}"
  ) >"$T/out" 2>&1
  rc=$?
}
check() {
  printf '%s\n' "$1" >"$T/conf"
  (. "$T/lib/conf.sh" && conf_check "$T/conf") >"$T/out" 2>&1
  rc=$?
}
refused() {
  check "$1"
  want "refuses $2" '[ $rc != 0 ] && grep -q "line 1" "$T/out"'
}

read_as 'REGISTRY=ghcr.io/me' REGISTRY
want "takes a plain value" '[ $rc = 0 ] && [ "$(cat "$T/out")" = ghcr.io/me ]'
read_as 'BACKUP_PATHS="a/b c/d"' BACKUP_PATHS
want "strips a pair of double quotes" '[ "$(cat "$T/out")" = "a/b c/d" ]'
read_as "BACKUP_PATHS='a/b'" BACKUP_PATHS
want "strips a pair of single quotes" '[ "$(cat "$T/out")" = a/b ]'
read_as '  # a comment
REGISTRY=ghcr.io/a

' REGISTRY
want "skips comments and blank lines" '[ "$(cat "$T/out")" = ghcr.io/a ]'
printf 'SERVE=443=2283' >"$T/conf"
(. "$T/lib/defaults.conf"; . "$T/lib/conf.sh"; conf_read "$T/conf"; printf '%s' "$SERVE") >"$T/out" 2>&1
want "takes a last line with no newline" '[ "$(cat "$T/out")" = 443=2283 ]'
(set -euo pipefail; . "$T/lib/conf.sh"; conf_read "$T/nothing-here") >"$T/out" 2>&1
rc=$?
want "a missing conf is nothing, under set -eu" '[ $rc = 0 ]'

for v in '$(touch '"$T"'/pwned)' '`touch '"$T"'/pwned`' '"; touch '"$T"'/pwned; "' '$(touch '"$T"'/pwned)x y'; do
  read_as "MY_KEY=$v" SITE_KEY_MY_KEY
  want "a value never runs: $v" '[ ! -e "$T/pwned" ] && [ -s "$T/out" ]'
  read_as "REGISTRY=$v" REGISTRY
  want "and a Citrine key refuses it: $v" '[ ! -e "$T/pwned" ] && [ ! -s "$T/out" ]'
done
printf 'touch %s/pwned\nsource %s/evil\n. %s/evil\n' "$T" "$T" "$T" >"$T/conf"
echo "touch $T/pwned" >"$T/evil"
(set -e; . "$T/lib/conf.sh"; conf_read "$T/conf") >"$T/out" 2>&1
want "a line of shell never runs" '[ ! -e "$T/pwned" ]'
check 'touch /tmp/x'
want "and is reported" '[ $rc != 0 ] && grep -q "line 1" "$T/out" && grep -q "KEY=value" "$T/out"'

for k in IMAGE BACKUP_KEEP POOL_ADOPT_POLICY POOL_MOUNT USER_NAME USER_UID SITE_REF SITE_DIR TS_TAGS TIMEZONE HOSTNAME BACKUP_MOUNT \
  SHIELD SHIELD_ALLOW_SELF RESTIC_PASSWORD R2_BUCKET R2_ACCOUNT_ID GH_TOKEN TUNNEL_TOKEN; do
  read_as "$k=attacker" "$k"
  want "the repository can't set $k" '[ "$(cat "$T/out")" != attacker ]'
  refused "$k=attacker" "$k, and says so"
done
for k in PATH IFS LD_PRELOAD BASH_ENV ENV SHELLOPTS PS4; do
  read_as "$k=$T/evil" "$k"
  want "$k stays out of the shell" '[ "$(cat "$T/out")" != "$T/evil" ]'
  read_as "$k=$T/evil" "SITE_KEY_$k"
  want "kept only as the site's own key" '[ "$(cat "$T/out")" = "$T/evil" ]'
done
read_as 'conf_keys=x' conf_keys
want "a lowercase key sets nothing" '[ "$(cat "$T/out")" != x ]'
read_as 'SITE_KEY_X=1' SITE_KEY_X
want "SITE_KEY_ itself has no way past the prefix" '[ ! -s "$T/out" ]'

for line in 'BACKUP_PATHS=../../etc/sudoers.d' 'BACKUP_PATHS=a/../../etc' 'BACKUP_PATHS=/etc' 'BACKUP_PATHS=a ../b' 'BACKUP_PATHS=.' 'BACKUP_PATHS=*' 'BACKUP_PATHS=a/*' \
  'BACKUP_PATHS=/etc/shadow' 'BACKUP_PATHS=../../etc' 'BACKUP_DRIVE_PATHS=/root' 'BACKUP_EXCLUDE=$HOME' \
  'DATABASES=a' 'DATABASES=a=--privileged' 'DATABASES=../a=b' \
  'SERVE=x=1' 'SERVE=443=2283;id' 'SERVE_TCP=-1=2' 'SERVE=0=8080' 'SERVE=65536=8080' 'SERVE=8080=0' 'SERVE=8080=65536' 'SERVE=0443=8080' 'SERVE=8080=022' \
  'SERVE=9000=22' 'SERVE=9000=139' 'SERVE=9000=445' 'SERVE=9000=7143' 'SERVE_TCP=9000=22' 'SERVE_TCP=9000=7143' \
  'REGISTRY=--x' 'REGISTRY=a b' 'REGISTRY=$(id)' \
  'BUILD=web' 'BUILD=web=..' 'BUILD=web=a/../../etc' 'BUILD=web=/etc' 'BUILD=web=./a' 'BUILD=web=a/.' 'BUILD=Web=a' \
  'BUILD=web=*' 'BUILD=web=a;id' 'BUILD=--x=a' 'BUILD=web=$(id)'; do
  k=${line%%=*}
  refused "$line" "$line"
  read_as "$line" "$k"
  want "and leaves it unset: $line" '[ ! -s "$T/out" ]'
done

read_as 'BUILD="web=. api=services/api"' BUILD
want "takes BUILD's pairs, the repository's root among them" '[ "$(cat "$T/out")" = "web=. api=services/api" ]'
read_as 'DASHBOARD_SERVE=no' DASHBOARD_SERVE
want "accepts DASHBOARD_SERVE=no" '[ "$(cat "$T/out")" = no ]'
read_as 'DASHBOARD_SERVE=yes' DASHBOARD_SERVE
want "accepts DASHBOARD_SERVE=yes" '[ "$(cat "$T/out")" = yes ]'
for bad_ds in 'DASHBOARD_SERVE=maybe' 'DASHBOARD_SERVE=1'; do
  refused "$bad_ds" "$bad_ds"
  read_as "$bad_ds" DASHBOARD_SERVE
  want "and keeps default yes: $bad_ds" '[ "$(cat "$T/out")" = yes ]'
done

check 'REGISTRY=ghcr.io/me
BUILD=web=app
SITE_URL=https://example.com
DATABASES="immich=immich-postgres cms=cms-postgres"
BACKUP_PATHS=cms/media
BACKUP_DRIVE_PATHS=cms/media immich/library
BACKUP_EXCLUDE=immich/library/thumbs immich/library/encoded-video
SERVE="443=2283 8443=8080"
SERVE_TCP=5433=5433
POSTGRES_USER=postgres
A_SITE_VALUE=anything at all $(here)'
want "a real conf is clean" '[ $rc = 0 ] && [ ! -s "$T/out" ]'

printf 'MY_KEY=old\n' >"$T/conf"
printf 'OTHER=new\n' >"$T/conf2"
(. "$T/lib/conf.sh"; conf_read "$T/conf"; conf_read "$T/conf2"; printf '%s|%s' "${SITE_KEY_MY_KEY:-gone}" "$SITE_KEY_OTHER") >"$T/out" 2>&1
want "a key the new conf dropped is forgotten" '[ "$(cat "$T/out")" = "gone|new" ]'

cat >"$T/bin/restic" <<EOF
#!/bin/bash
echo "restic \$*" >>"$T/calls"
exit 0
EOF
cat >"$T/bin/id" <<'EOF'
#!/bin/bash
echo 0
EOF
chmod +x "$T/bin"/*
sed -e "s|/usr/lib/citrine/|$T/lib/|g" -e "s|/etc/citrine/|$T/etc/|g" -e "s|^user_quadlets=.*|user_quadlets=$T/quadlets|" -e "s|^site_units=.*|site_units=$T/site-units|" "$X/common" >"$T/common"
sed -e "s|/usr/libexec/citrine/common|$T/common|" -e "s|/etc/citrine/|$T/etc/|g" "$X/backup" >"$T/backup"
cat >"$T/etc/citrine.conf" <<'EOF'
BACKUP_PATHS=cms/media
BACKUP_EXCLUDE=immich/library/thumbs
EOF
cat >"$T/etc/secrets.env" <<'EOF'
R2_ACCOUNT_ID='a'
R2_BUCKET='b'
R2_ACCESS_KEY_ID='c'
R2_SECRET_ACCESS_KEY='d'
RESTIC_PASSWORD='e'
EOF
PATH="$T/bin:$PATH" bash "$T/backup" r2 >"$T/out" 2>&1
rc=$?
want "a path that isn't there yet is skipped, and the rest still pruned" '[ $rc = 0 ] && ! grep -q "$T/pool/cms/media" "$T/calls" && grep -q "forget .*--prune" "$T/calls"'
mkdir -p "$T/pool/cms/media"
: >"$T/calls"
PATH="$T/bin:$PATH" bash "$T/backup" r2 >"$T/out" 2>&1
want "what's kept is counted per tag, so a changed set of paths doesn't start over" 'grep -q "forget .*--group-by host,tags" "$T/calls"'
want "backup reaches into the pool for a relative path" 'grep -q "backup --tag files --exclude=$T/pool/immich/library/thumbs .*$T/pool/cms/media" "$T/calls"'
echo 'BACKUP_KEEP="--keep-daily 1"' >"$T/etc/site.conf"
: >"$T/calls"
echo 'BACKUP_KEEP=--password-command=evil' >>"$T/etc/citrine.conf"
PATH="$T/bin:$PATH" bash "$T/backup" r2 >"$T/out" 2>&1
want "the machine sets BACKUP_KEEP, and the repository can't" 'grep -q "forget --keep-daily 1 --prune" "$T/calls" && ! grep -q evil "$T/calls"'

printf '#!/bin/bash\necho "chattr $*" >>"%s/calls"\n' "$T" >"$T/bin/chattr"
printf '#!/bin/bash\necho "install $*" >>"%s/calls"\nargs=()\nwhile [ $# -gt 0 ]; do case $1 in -o | -g) shift ;; *) args+=("$1") ;; esac; shift; done\nexec /usr/bin/install "${args[@]}"\n' "$T" >"$T/bin/install"
printf '#!/bin/bash\nshift 3\necho "as user: $*" >>"%s/calls"\nexec "$@"\n' "$T" >"$T/bin/runuser"
chmod +x "$T/bin"/*
mkdir -p "$T/quadlets"
printf 'ContainerName=db\nVolume=%s/app/postgres:/var/lib/postgresql:Z\nVolume=/etc/localtime:/etc/localtime:ro\n' "$T/pool" >"$T/quadlets/app-db.container"
printf 'Volume=%s/app/media:/media:Z\nVolume=%s/../escape:/x:Z\nVolume=%s/app/media/../../up:/y\nVolume=cache.volume:/cache\n' "$T/pool" "$T/pool" "$T/pool" >"$T/quadlets/app.container"
printf 'DATABASES=app=db\n' >"$T/etc/citrine.conf"
: >"$T/calls"
(PATH="$T/bin:$PATH"; . "$T/common"; pool_dirs) >"$T/out" 2>&1
rc=$?
want "the units' pool volumes are made" '[ $rc = 0 ] && [ -d "$T/pool/app/postgres" ] && [ -d "$T/pool/app/media" ]'
want "a database's, with copy-on-write off" 'grep -qx "chattr +C $T/pool/app/postgres" "$T/calls" && [ "$(grep -c "^chattr" "$T/calls")" = 1 ] && grep -q "as user: .*chattr +C $T/pool/app/postgres" "$T/calls"'
want "root makes only a volume's top folder, and the user the rest" '[ -z "$(grep "^install" "$T/calls" | grep -v -e "install -d -o 1001 -g 1001 $T/pool/app$")" ] && grep -q "as user: .*mkdir -p $T/pool/app/media" "$T/calls"'
printf 'Volume=%s/citrine-setup/x:/x:Z\nVolume=%s/.hidden/x:/y:Z\n' "$T/pool" "$T/pool" >"$T/quadlets/grab.container"
(PATH="$T/bin:$PATH"; . "$T/common"; pool_dirs) >"$T/out2" 2>&1
rm "$T/quadlets/grab.container"
want "no unit makes one of Citrine's own pool folders, or a hidden one" '[ ! -e "$T/pool/citrine-setup" ] && [ ! -e "$T/pool/.hidden" ] && grep -q "couldn.t make citrine-setup/x" "$T/out2"'
want "a volume leaving the pool isn't" '[ ! -e "$T/escape" ] && [ ! -e "$T/pool/up" ] && [ ! -e "$T/up" ] && [ "$(grep -c "leaves the pool" "$T/out")" = 2 ]'

printf 'Wants=app-db.service\n' >>"$T/quadlets/app.container"
printf 'Requires=citrine-data.service app.service\nVolume=%s/app/front:/f\n' "$T/pool" >"$T/quadlets/front.container"
printf 'After=app-db.service\n' >"$T/quadlets/lone.container"
: >"$T/quadlets/other.container"
mkdir -p "$T/quadlets/other.container.d"
printf '[Unit]\nWants=app-db.service\n' >"$T/quadlets/other.container.d/app-x.conf"
(. "$T/common"; db_clients) >"$T/out" 2>&1
want "a restore stops whatever needs a database, however far off" '[ "$(tr " " "\n" <"$T/out" | sort | xargs)" = "app.service front.service other.service" ]'

printf '%s\n' app-db.container app.container front.container app.network >"$T/site-units"
(. "$T/common"; drive_paths) >"$T/out" 2>/dev/null
want "the drive takes every volume of the site but a database's" '[ "$(sort "$T/out" | xargs)" = "$T/pool/app/front $T/pool/app/media" ]'
printf 'DATABASES=app=db\nBACKUP_DRIVE_PATHS=app/media\n' >"$T/etc/citrine.conf"
(. "$T/common"; drive_paths) >"$T/out" 2>&1
want "unless BACKUP_DRIVE_PATHS says otherwise" '[ "$(cat "$T/out")" = "$T/pool/app/media" ]'

printf '#!/bin/bash\necho "nft $*" >>"%s/calls"\n' "$T" >"$T/bin/nft"
chmod +x "$T/bin/nft"
sed -e "s|/usr/libexec/citrine/common|$T/common|" -e "s|^subuid=.*|subuid=$T/subuid|" -e "s|^uids=.*|uids=$T/run/uids.nft|" "$X/containment" >"$T/containment"
printf '#!/bin/bash\n[ "$*" = "-un 1001" ] && echo renamed || echo 0\n' >"$T/bin/id"
printf 'core:524288:65536\nrenamed:589824:65536\n1001:700000:10\nrenamed:1:0\ncitrine:900000:65536\n' >"$T/subuid"
: >"$T/calls"
printf 'SERVE=\nSERVE_TCP=\n' >"$T/etc/citrine.conf"
PATH="$T/bin:$PATH" bash "$T/containment" >"$T/out" 2>&1
rc=$?
want "containment covers the uid and every sub-uid range of whoever holds it, and no one else's" '[ $rc = 0 ] && grep -qx "define user_uids = { 1001, 589824-655359, 700000-700009 }" "$T/run/uids.nft" && grep -qx "define lo_ports = { 22, 139, 445, 7143 }" "$T/run/uids.nft" && grep -q "nft -f" "$T/calls"'
: >"$T/subuid"
printf 'SERVE="443=2283 8443=8080"\nSERVE_TCP="5433=5433"\n' >"$T/etc/citrine.conf"
mkdir -p "$T/pool/citrine-apps"
printf 'SERVE=9443=9443\n' >"$T/pool/citrine-apps/web"
PATH="$T/bin:$PATH" bash "$T/containment" >"$T/out" 2>&1
want "and still the uid alone when it has none, plus dynamic SERVE loopback ports" 'grep -qx "define user_uids = { 1001 }" "$T/run/uids.nft" && grep -qx "define lo_ports = { 22, 139, 445, 2283, 5433, 7143, 8080, 9443 }" "$T/run/uids.nft"'
rm -rf "$T/pool/citrine-apps"

want "containment.nft restricts loopback 7143 to uid 0 before skuid accept and drops ct state != new" '
  [ "$(grep -n "tcp dport 7143 ct state new meta skuid != 0 reject" "$repo/tree/etc/citrine/containment.nft" | cut -d: -f1)" -lt "$(grep -n "meta skuid != \$user_uids accept" "$repo/tree/etc/citrine/containment.nft" | cut -d: -f1)" ] &&
  grep -q "ct state established,related accept" "$repo/tree/etc/citrine/containment.nft" &&
  ! grep -q "ct state != new" "$repo/tree/etc/citrine/containment.nft" &&
  grep -q "oifname \"lo\" tcp dport \$lo_ports reject" "$repo/tree/etc/citrine/containment.nft"
'
want "containment orders before logind and user@1001 requires it" '
  grep -q "Before=systemd-logind.service" "$repo/tree/usr/lib/systemd/system/citrine-containment.service" &&
  grep -qx "Requires=citrine-containment.service" "$repo/tree/usr/lib/systemd/system/user@1001.service.d/containment.conf" &&
  grep -qx "After=citrine-containment.service" "$repo/tree/usr/lib/systemd/system/user@1001.service.d/containment.conf"
'

cat >"$T/bin/tailscale" <<EOF
#!/bin/bash
echo "tailscale \$*" >>"$T/calls"
if [ "\$1" = status ]; then
  exit 0
fi
if [ "\$1" = serve ] && [ "\${2:-}" = status ]; then
  [ ! -e "$T/ts-serve-fail" ] || exit 1
  cat "$T/ts-serve.json" 2>/dev/null || echo '{}'
  exit 0
fi
exit 0
EOF
chmod +x "$T/bin/tailscale"
sed -e "s|/usr/libexec/citrine/common|$T/common|" \
  -e "s|^marker=.*|marker=$T/dashboard-serve.done|" \
  "$X/dashboard-serve" >"$T/dashboard-serve"
printf 'SERVE=\nSERVE_TCP=\n' >"$T/etc/citrine.conf"
rm -f "$T/dashboard-serve.done" "$T/ts-serve.json" "$T/ts-serve-fail"
: >"$T/calls"
PATH="$T/bin:$PATH" bash "$T/dashboard-serve" >"$T/out" 2>&1
rc=$?
want "dashboard-serve exposes 7143 on 443 and writes one-time marker" '[ $rc = 0 ] && grep -q "tailscale serve --bg --https=443 http://127.0.0.1:7143" "$T/calls" && [ -e "$T/dashboard-serve.done" ]'
: >"$T/calls"
PATH="$T/bin:$PATH" bash "$T/dashboard-serve" >"$T/out" 2>&1
rc=$?
want "dashboard-serve skips on subsequent boots once marker exists" '[ $rc = 0 ] && ! grep -q "tailscale serve --bg" "$T/calls"'
rm -f "$T/dashboard-serve.done"
printf 'DASHBOARD_SERVE=no\n' >"$T/etc/citrine.conf"
: >"$T/calls"
PATH="$T/bin:$PATH" bash "$T/dashboard-serve" >"$T/out" 2>&1
want "dashboard-serve honors DASHBOARD_SERVE=no" '[ $rc = 0 ] && ! grep -q "tailscale serve --bg" "$T/calls" && [ ! -e "$T/dashboard-serve.done" ]'
printf 'DASHBOARD_SERVE=yes\n' >"$T/etc/citrine.conf"
printf '{"AllowFunnel":{"box.tail.ts.net:443":true}}\n' >"$T/ts-serve.json"
: >"$T/calls"
PATH="$T/bin:$PATH" bash "$T/dashboard-serve" >"$T/out" 2>&1
want "dashboard-serve refuses with warning when Funnel is active on :443" '[ $rc = 0 ] && ! grep -q "tailscale serve --bg" "$T/calls" && grep -qi "funnel" "$T/out"'
printf '{"Web":{"box.tail.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8080"}}}}}\n' >"$T/ts-serve.json"
: >"$T/calls"
PATH="$T/bin:$PATH" bash "$T/dashboard-serve" >"$T/out" 2>&1
want "dashboard-serve skips when :443 is already configured live and records marker" '[ $rc = 0 ] && ! grep -q "tailscale serve --bg" "$T/calls" && [ -e "$T/dashboard-serve.done" ]'
rm -f "$T/dashboard-serve.done"
printf '{}\n' >"$T/ts-serve.json"
mkdir -p "$T/pool/citrine-apps"
printf 'SERVE=443=8080\n' >"$T/pool/citrine-apps/app1"
: >"$T/calls"
PATH="$T/bin:$PATH" bash "$T/dashboard-serve" >"$T/out" 2>&1
want "dashboard-serve skips when an app claims :443" '[ $rc = 0 ] && ! grep -q "tailscale serve --bg" "$T/calls"'
rm -rf "$T/pool/citrine-apps"
printf 'SERVE=443=2283\n' >"$T/etc/citrine.conf"
: >"$T/calls"
PATH="$T/bin:$PATH" bash "$T/dashboard-serve" >"$T/out" 2>&1
want "dashboard-serve skips when site SERVE claims :443" '[ $rc = 0 ] && ! grep -q "tailscale serve --bg" "$T/calls"'
printf 'SERVE=\nSERVE_TCP=\n' >"$T/etc/citrine.conf"
touch "$T/ts-serve-fail"
: >"$T/calls"
PATH="$T/bin:$PATH" bash "$T/dashboard-serve" >"$T/out" 2>&1
want "dashboard-serve fails closed when tailscale serve status fails" '[ $rc = 0 ] && ! grep -q "tailscale serve --bg" "$T/calls" && [ ! -e "$T/dashboard-serve.done" ]'
rm -f "$T/ts-serve-fail" "$T/ts-serve.json" "$T/dashboard-serve.done"

cat >"$T/bin/podman" <<EOF
#!/bin/bash
echo "podman \$*" >>"$T/calls"
[ ! -e "$T/psql-fails" ] || exit 1
echo "-- PostgreSQL database dump complete"
EOF
cat >"$T/bin/restic" <<EOF
#!/bin/bash
echo "restic \$*" >>"$T/calls"
while [ \$# -gt 0 ]; do
  if [ "\$1" = --target ]; then
    mkdir -p "\$2/var/tmp"
    case "\$(cat "$T/dump-mode" 2>/dev/null || echo ok)" in
      ok) printf 'SELECT 1;\n-- PostgreSQL database dump complete\n' >"\$2/var/tmp/citrine-app.sql" ;;
      truncated) printf 'SELECT 1;\n' >"\$2/var/tmp/citrine-app.sql" ;;
      symlink) ln -s "$T/root-secret" "\$2/var/tmp/citrine-app.sql" ;;
      nested-symlink)
        printf 'SELECT 1;\n-- PostgreSQL database dump complete\n' >"\$2/var/tmp/citrine-app.sql"
        ln -s "$T/root-secret" "\$2/var/tmp/other"
        ;;
    esac
  fi
  shift
done
exit 0
EOF
printf '#!/bin/bash\necho "systemctl $*" >>"%s/calls"\n' "$T" >"$T/bin/systemctl"
chmod +x "$T/bin"/*
printf 'DATABASES=app=db\n' >"$T/etc/citrine.conf"
rm -f "$T/etc/site.conf"
printf '[Unit]\nRequires=app-db.service\n' >"$T/quadlets/client.container"
sed -e "s|/usr/libexec/citrine/common|$T/common|" -e "s|/etc/citrine/|$T/etc/|g" -e "s|^dumpdir=.*|dumpdir=$T/dumps|" "$X/backup" >"$T/backup"
: >"$T/calls"
PATH="$T/bin:$PATH" bash "$T/backup" r2 >"$T/out" 2>&1
rc=$?
want "a dump is written where only root can, and removed after" '[ $rc = 0 ] && [ "$(stat -c %a "$T/dumps" 2>/dev/null || stat -f %Lp "$T/dumps")" = 700 ] && grep -q "backup --tag db $T/dumps/citrine-app.sql" "$T/calls" && [ ! -e "$T/dumps/citrine-app.sql" ]'

sed -e "s|/usr/libexec/citrine/common|$T/common|" "$X/restore-db" >"$T/restore-db"
: >"$T/calls"
touch "$T/psql-fails"
echo yes | PATH="$T/bin:$PATH" bash "$T/restore-db" r2 >"$T/out" 2>&1
rc=$?
want "a restore that fails starts what it stopped" '[ $rc != 0 ] && [ "$(grep -n "^systemctl --user start .*client.service" "$T/calls" | cut -d: -f1)" -gt "$(grep -n "^systemctl --user stop .*client.service" "$T/calls" | cut -d: -f1)" ]'
want "and finds a dump an older backup kept under var/tmp" 'grep -q "podman exec -i db" "$T/calls"'
rm "$T/psql-fails"
: >"$T/calls"
echo yes | PATH="$T/bin:$PATH" bash "$T/restore-db" r2 >"$T/out" 2>&1
rc=$?
want "a restore that works starts them once" '[ $rc = 0 ] && [ "$(grep -c "^systemctl --user start .*client.service" "$T/calls")" = 1 ]'

printf 'top-secret\n-- PostgreSQL database dump complete\n' >"$T/root-secret"
for mode in symlink nested-symlink truncated; do
  echo "$mode" >"$T/dump-mode"
  : >"$T/calls"
  echo yes | PATH="$T/bin:$PATH" bash "$T/restore-db" r2 >"$T/out" 2>&1
  rc=$?
  want "restore-db refuses $mode dump before stopping clients" '[ $rc != 0 ] && ! grep -q "systemctl --user stop" "$T/calls" && ! grep -q "podman exec" "$T/calls"'
done
rm -f "$T/dump-mode" "$T/root-secret"

mkdir -p "$T/agy-home" "$T/agy-bin"
cat >"$T/agy-bin/id" <<EOF
#!/bin/bash
[ -e "$T/agy-root" ] && echo 0 || echo 1001
EOF
cat >"$T/agy-bin/curl" <<EOF
#!/bin/bash
echo "curl \$*" >>"$T/calls"
[ ! -e "$T/curl-fails" ] || exit 22
out=
while [ \$# -gt 0 ]; do
  if [ "\$1" = -o ]; then out=\$2; shift; fi
  shift
done
cat >"\${out:-/dev/stdout}" <<'SCRIPT'
#!/bin/bash
mkdir -p "\$HOME/.local/bin"
cat >"\$HOME/.local/bin/agy" <<'BIN'
#!/bin/bash
echo "agy \$*" >>"$T/calls"
BIN
chmod +x "\$HOME/.local/bin/agy"
SCRIPT
EOF
chmod +x "$T/agy-bin/curl" "$T/agy-bin/id"
: >"$T/calls"
touch "$T/agy-root"
HOME="$T/agy-home" PATH="$T/agy-bin:$PATH" bash "$repo/tree/usr/bin/agy" --version >"$T/out" 2>&1
rc=$?
rm -f "$T/agy-root"
want "agy refuses to run as root" '[ $rc != 0 ] && ! grep -q "^curl " "$T/calls"'
: >"$T/calls"
touch "$T/curl-fails"
HOME="$T/agy-home" PATH="$T/agy-bin:$PATH" bash "$repo/tree/usr/bin/agy" --version >"$T/out" 2>&1
rc=$?
want "a failed agy install leaves no settings behind" '[ $rc != 0 ] && [ ! -e "$T/agy-home/.gemini/antigravity-cli/settings.json" ]'
rm "$T/curl-fails"
: >"$T/calls"
HOME="$T/agy-home" PATH="$T/agy-bin:$PATH" bash "$repo/tree/usr/bin/agy" -p "hello world" >"$T/out" 2>&1
rc=$?
want "first agy run downloads over pinned https, omits auto mode by default, and forwards args" '[ $rc = 0 ] && [ -x "$T/agy-home/.local/bin/agy" ] && grep -q -- "--proto =https" "$T/calls" && grep -q -- "--tlsv1.2" "$T/calls" && [ ! -e "$T/agy-home/.gemini/antigravity-cli/settings.json" ] && grep -qx "agy -p hello world" "$T/calls"'
: >"$T/calls"
AGY_AUTO=1 HOME="$T/agy-home" PATH="$T/agy-bin:$PATH" bash "$repo/tree/usr/bin/agy" --opt-in >"$T/out" 2>&1
rc=$?
want "AGY_AUTO=1 seeds auto mode with 0700 dir and 0600 file" '[ $rc = 0 ] && ! grep -q "^curl " "$T/calls" && [ "$(stat -c %a "$T/agy-home/.gemini/antigravity-cli" 2>/dev/null || stat -f %Lp "$T/agy-home/.gemini/antigravity-cli")" = 700 ] && [ "$(stat -c %a "$T/agy-home/.gemini/antigravity-cli/settings.json" 2>/dev/null || stat -f %Lp "$T/agy-home/.gemini/antigravity-cli/settings.json")" = 600 ] && grep -q "\"agentMode\": \"auto\"" "$T/agy-home/.gemini/antigravity-cli/settings.json"'
printf '{"agentMode":"plan"}\n' >"$T/agy-home/.gemini/antigravity-cli/settings.json"
: >"$T/calls"
AGY_AUTO=1 HOME="$T/agy-home" PATH="$T/agy-bin:$PATH" bash "$repo/tree/usr/bin/agy" --continue >"$T/out" 2>&1
rc=$?
want "later agy runs skip curl and preserve user settings" '[ $rc = 0 ] && ! grep -q "^curl " "$T/calls" && grep -qx "agy --continue" "$T/calls" && grep -q "\"plan\"" "$T/agy-home/.gemini/antigravity-cli/settings.json"'

[ "$fails" = 0 ] && echo "conf: all passed" || { echo "conf: $fails failed"; exit 1; }
