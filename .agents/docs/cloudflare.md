# Cloudflare shield and WAF

Servers deploy `cloudflare/` to their own zone via `citrine-cloudflare` (boot, hourly, secret change). CI holds no Cloudflare credentials; `CF_WORKERS_TOKEN` is never written to env files.

Manual test deploy from `cloudflare/`:

```sh
CF_ACCOUNT_ID=<account> ZONES=example.com,example.org npx cf deploy
```

## Deploy constraints

- **Single-file module per Worker in `src/` with no imports.** Server deploy parses `compatibilityDate` from `cloudflare.config.ts` with `sed` — imports or reformatting break server deploy even if `npx cf deploy` succeeds.
- **Deploy markers are local** (`/var/lib/citrine/shield-deployed`, `shield-waf-deployed`), so manual edits stay until image/rules/IPs change; delete markers to force redeploy.
- **`SHIELD=no` only stops future deploys** — existing Worker, routes, and `citrine-` WAF rules remain live on Cloudflare.

## Shield Worker

- **Worker-less `_astro/*` bypass routes exist only in the Cloudflare dashboard;** deploy leaves non-Worker route patterns alone.
- **`msg: "visit"` log shape is coupled to `dashboard/probe_visits.go`.** Never log query strings.

## WAF rules

`waf/*.rule` deploy as custom rules (line 1 = rule name shown in dashboard) and run before the Worker.

- **Stay in WAF, not Worker:** Free lacks `cf.client.bot` in Workers and caps Workers at 100k req/day; WAF blocks are free.
- **Free plan limits:** 5 custom rules total (shared with owner — merge tests into existing rules; no scanner-path rule since `agent`/`scripts` stop them first), no `matches` regex (`contains`/`starts_with`/`in` only), 4096-char max expression.
- **Dynamic browser placeholders (`@CHROME@`, `@FIREFOX@`, `@SAFARI@`, `@IPHONE@`):**
  - Lagging Chromium forks (except `SamsungBrowser/`, `Ladybird/`) get blocked. Allowing Firefox ESR also allows stale regular Firefox of that version.
  - Safari major comes from Apple's RSS `iOS` titles (`gdmf` uses Apple's private CA); jump 18→26 is Apple's renumbering.
  - Safari check matches `Mac OS X` (covers iOS/iPadOS) because Safari 26 froze `iPhone OS` at `18_6`. `@IPHONE@` keeps `18_` for non-Safari iOS browsers (no `Version/`/`Chrome/`/`Firefox/`; iPadOS non-Safari sends `CPU OS`).
- **`SHIELD_ALLOW_SELF=no` by default** (CGNAT shares IPv4); exempts the IPv6 `/64` so containers and LAN peers in the delegated prefix match.
