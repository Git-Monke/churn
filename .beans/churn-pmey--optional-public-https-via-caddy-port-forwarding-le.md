---
# churn-pmey
title: Optional public HTTPS via Caddy + port forwarding + Let's Encrypt
status: todo
type: feature
created_at: 2026-12-18T05:39:52Z
updated_at: 2026-12-18T05:39:52Z
---

## Goal
Add an optional public-HTTPS exposure mode to the server installer: Caddy on host ports 80/443 with automatic Let's Encrypt TLS, reverse-proxying only the Churn dashboard. Alternative to the existing Tailscale Funnel option (and the fast path for clients that cannot run Tailscale, e.g. TVs). Free/cheap, direct to the host's WAN upload (~38 Mbps on jarvis vs ~2.4 Mbps through Funnel).

## Reference implementation proven live on jarvis (2026-12-17)
- Caddy 2.10.0-alpine container, `--network host`, `/opt/churn-public/Caddyfile`:
  ```
  {
      admin off
  }
  67.181.167.48.sslip.io {
      reverse_proxy 127.0.0.1:4000 {
          flush_interval -1
      }
  }
  ```
  Data/config mounted for certs; `flush_interval -1` matters for video/streaming.
- Let's Encrypt certificate issued via TLS-ALPN-01; HTTP 80 redirects 308 to HTTPS. `curl https://67.181.167.48.sslip.io/api/health` → 200 from outside.
- UPnP on router (NETGEAR CAX80, IGD v1): `WANIPConnection:1` control URL `/Public_UPNP_C3`; `AddPortMapping` works for TCP 80 and 443 → host LAN IP, lease 0. Not persistent across router reboot; static router rules preferred.
- NAT hairpin is NOT supported by this router: LAN clients cannot reach the public IP; they must use the LAN URL (`http://<lan-ip>:<dashboard-port>`) or a local DNS override pointing the hostname at the LAN IP. Caddy's cert works over the LAN IP if SNI/hostname matches.
- UFW already allows 80/443 globally; dashboard stays on 127.0.0.1:4000 behind Caddy. Only the dashboard is proxied (not Jellyfin/Sonarr/Radarr).
- Passkeys: `CHURN_PASSKEY_ORIGIN` must be `https://<public-host>` (same requirement as Funnel) so WebAuthn rpID/origin match; set before first dashboard start and roll back on failure like Funnel.

## Existing code to integrate with
- `src/funnel.rs`: Tailscale Funnel state/ownership (`HTTPS_PORT=8443`, `ORIGIN_ENV="CHURN_PASSKEY_ORIGIN"`, `detect/enable/disable/status/save_origin/clear_origin`). New Caddy mode should follow the same ownership/rollback model; `CHURN_PASSKEY_ORIGIN` is the marker.
- `src/main.rs`: `churn funnel [off|status]`, `--tailscale-funnel`, install flow ~3150-3295 (`prepare_funnel` at 3298, `show_plan` at 1070, `install_result_json` at 3374, next-steps outro at ~3270), update/uninstall hooks.
- `src/question.rs`: `Question` enum + `Question::ALL` (15 variants), `env_key`, `label`, `is_secret`, `applies_to`, `from_env_key`; `src/answers.rs` non-interactive resolution (env/answers-file/previous `.env`/default) must cover any new keys.
- `src/assets.rs`: embeds `server/docker-compose.yml` and server scripts written to the install root. `server/docker-compose.yml` has `dashboard` on `network_mode: host` port `${DASHBOARD_PORT:-4000}`.
- `src/llm.rs`: `churn llm-install` prompt lists installer options; update to mention the new mode.
- `docs/server.md`, `README.md`: document the option.

## Plan
- [ ] Decide CLI/answer surface: e.g. `churn public [status|on <hostname>|off]` and install flag `--public-https <hostname>` (mutually exclusive with `--tailscale-funnel`); non-interactive keys `PUBLIC_HTTPS_HOSTNAME` and optional `DUCKDNS_TOKEN` (secret, never printed/logged).
- [ ] Add caddy service to `server/docker-compose.yml` under a compose profile (e.g. `public`) or generate a separate compose file; `network_mode: host`, image `caddy:2.10.0-alpine`, bind Caddyfile read-only and cert data dir; proxy `127.0.0.1:${DASHBOARD_PORT}` with `flush_interval -1`.
- [ ] New module (e.g. `src/public.rs`): validate hostname, render Caddyfile, detect/reconcile state (owned site marker in Caddyfile / env), enable/disable/status, set/clear `CHURN_PASSKEY_ORIGIN` and restart/recreate dashboard; refuse to clobber an unowned Caddy config; rollback on start failure.
- [ ] Hostname/TLS choices: accept custom domain, DuckDNS subdomain, or `<public-ip>.sslip.io` fallback for zero-DNS setup. Optional DuckDNS updater (tiny curl container or timer) with token stored 0600/0640 in `.env`, skipped when not DuckDNS; warn that sslip.io/raw-IP URLs break on IP change.
- [ ] Port-forwarding UX: print exact router rules (external TCP 80 and 443 → `<lan-ip>` same ports, nothing else); optionally attempt UPnP `WANIPConnection:1` `AddPortMapping` from the installer as a convenience and report that it is non-persistent; detect whether 80/443 are reachable/validated and surface clear errors (ISP blocking, hairpin NAT caveat for LAN clients).
- [ ] Security: proxy only the dashboard; keep UFW to 80/443 only; ensure TLS redirects 80→443; do not expose Jellyfin/Sonarr/Radarr/Prowlarr ports; document no-hairpin workaround (LAN URL or local DNS override).
- [ ] Wire into interactive + non-interactive install (`prepare_funnel` analogue, `show_plan`, `install_result_json`, next steps), `churn update` reconciliation, and `churn uninstall` cleanup; keep Funnel path unchanged.
- [ ] Update `src/llm.rs`, `docs/server.md`, `README.md`.
- [ ] Tests: Caddyfile rendering/hostname validation, answers resolution for new keys, ownership/rollback logic, compose profile presence, non-interactive install flag validation. Run cargo fmt/clippy/test.

## Open decisions
- Own domain vs DuckDNS vs sslip.io as first-class default.
- Whether installer auto-attempts UPnP or only prints instructions.
- Command naming: extend `churn funnel` vs new `churn public`.
