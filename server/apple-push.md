# Apple push setup

Churn runs with Apple Push Notification service (APNs) disabled by default.
You can review the code, run the server tests and try the Apple simulator
demo without a paid membership or a real push key. Only configure APNs on
a server you control. It connects directly to Apple.

## Provision your app

1. For real device pushes, use your own [Apple Developer Program team](https://developer.apple.com/programs/).
   An existing team works. Ask its Account Holder or Admin to manage the APNs key.
   A key from your team can only send to app identities it is authorized for.
   Installing somebody else's TestFlight build does not give your server that access.
2. In Certificates, Identifiers & Profiles, register an explicit App ID for
   your bundle ID and enable Push Notifications. Use the same main bundle
   ID on iOS and macOS for this configuration. Register the extensions
   separately and enable the matching App Group on the targets that share it.
   Enable Time Sensitive Notifications for the apps that receive VPN warnings.
3. For the Apple client sources, replace `org.example.churn` and
   `group.org.example.churn` consistently in `clients/apple/App/project.yml`,
   the entitlements and ChurnKit's `TopShelf.swift`. Regenerate with
   `xcodegen generate` in the App directory. Select your team in Xcode,
   refresh the profiles for every target and check the signed entitlements.
   Use a provisioned build. The ad hoc Mac Debug build omits push.
4. In [Keys, create an APNs signing key](https://developer.apple.com/help/account/keys/create-a-private-key).
   Prefer a key restricted to your app and environment. Record the Key ID
   and the Team ID from Membership details. Download the .p8 once and keep
   an encrypted backup. Never upload it to GitHub, ship it with a client,
   paste it into a support request or put it in an image.

## Configure the dashboard

Choose one app and environment per server. Match the signed APNs entitlement
and the client's registration. Use `development` for a development-signed
Debug app and `production` for TestFlight or App Store distribution.
Use separate servers and credentials for sandbox and production.

Mount the key read-only outside the source tree, accessible only to the
dashboard service account. For example, add this bind mount in a private
Compose override and include the override each time you recreate the dashboard.
The host file must be readable by the dashboard UID. Restrict its mode to 0600.

```yaml
services:
  dashboard:
    volumes:
      - /secure/churn/apns.p8:/run/secrets/churn-apns.p8:ro
```

Set these values in the server's private `.env` or service environment.
Replace all placeholders. The file path is inside the container.

```dotenv
CHURN_APNS_KEY_FILE=/run/secrets/churn-apns.p8
CHURN_APNS_KEY_ID=<10-character key ID>
CHURN_APNS_TEAM_ID=<10-character team ID>
CHURN_APNS_BUNDLE_ID=<main app bundle ID>
CHURN_APNS_ENVIRONMENT=development
```

A secret manager may instead inject `CHURN_APNS_KEY` as PEM with real
newlines or literal `\n` separators. Set only one key source. Keep secrets
out of shell history and logs. Recreate the dashboard to reload changed
mounts or settings. Missing, incomplete or invalid configuration keeps push
off. Loading the key locally does not prove Apple accepts it.

To rotate, provision a replacement, update the private settings and
recreate the dashboard. Verify delivery before revoking the old key.
If a key leaks, revoke it immediately. To disable push, remove all
`CHURN_APNS_*` settings and the key mount, then recreate the dashboard.

## Check the provider locally

From `server/`, run `npm ci` and `npm run test -w backend -- test/apns.test.ts`.
Tests generate disposable keys and need no external services.

## Pair and verify registration

1. Use HTTPS. With the dashboard running, check `GET /api/v1/meta` for
   `live-activity-push` and `sign-in-alerts`. These flags mean the local
   configuration loaded. They do not confirm delivery.
2. Pair the provisioned app and allow notifications. A phone can receive
   sign-in requests. Macs handle nearby pairing locally. On iPhone, allow
   Live Activities and start a download you have permission to use.
3. Start a TV pairing. Verify the phone shows the device name and code.
   Only approve a request you started and whose code matches the TV.
   The prompt itself grants no access. A phone or computer starting its own
   passkey sign-in stays quiet unless it requests phone approval.
4. Check the iPhone Lock Screen while a download progresses. The server
   polls the shared activity feed every 30 seconds while an activity is
   registered and sends meaningful changes. An empty healthy queue ends
   the activity. A queue outage does not. The app handles ordinary
   “Ready to watch” notices locally to avoid duplicate alerts.

### Registration API and privacy

Paired clients send their bearer token over HTTPS. POST to
`/api/v1/sign-in-alerts` with the app's device token or to
`/api/v1/live-activity` with the individual ActivityKit token.
The JSON fields are `token` (lowercase hex), `environment` and `bundleId`.
Use DELETE on the same path to unregister. Success returns 204. A missing
session returns 401, an ineligible device or mismatched app/environment
returns 403, and disabled push returns 501 on registration. Pair again if
a legacy session has no device kind. Save any offline copies first.

Churn stores registrations and last activity summaries in
`sign-in-alerts.json` and `live-activity.json` under the private state
directory (mode 0600). Protect this volume and its backups. Do not post
these files or request bodies in bug reports. Push payloads sent to Apple
may include pairing codes, device names and download titles. Review Lock
Screen previews on shared devices. Session revocation stops future sends.

If delivery fails, check app permissions, the signed bundle ID, the
environment, the key's scope and the server clock. Test with a fresh
registration after changing identities. An APNs success means Apple
accepted the request. Confirm the result on the device too.

## Optional VPN warnings

After verifying APNs, set `CHURN_APNS_VPN_ALERTS=true` in the private
server configuration and recreate the dashboard. Leave it unset to keep
the monitor off. This setting applies to **all eligible paired phones,
tablets and Macs registered for device alerts on this server**. It shares
the sign-in alert token. TVs, browsers, revoked sessions and pairings
without a recorded device kind are ineligible.

Check `/api/v1/meta` for `vpn-alerts`, confirm the VPN status page reports
fresh results, and allow notifications for Churn on each device. To receive
warnings during a Focus, allow Time Sensitive Notifications for the app and
in that Focus on each device. Focus settings are controlled by the user.
Turning on that Focus option may allow other eligible apps through too.

While devices are registered, the dashboard checks the existing VPN status
agent every two minutes. Failed isolation checks trigger an immediate
warning on that poll. Two consecutive missing, stale or unverifiable results
trigger a verification warning. Both warnings are Time Sensitive. Churn
retries failed deliveries independently and sends a quiet recovery only
after all five checks pass with a fresh result. The private state file
`vpn-alerts.json` holds token digests and the last warning levels across
restarts. Alerts contain no IP addresses, provider names or download titles.

This is a notification feature. It cannot enforce VPN isolation or warn
during a dashboard outage or loss of connectivity to Apple. Keep the VPN
gate enabled. To verify alert behavior safely, run
`npm run test -w backend -- test/vpn-alerts.test.ts` in `server/`. It uses
a fake VPN probe, clock and push sender. Leave the real tunnel connected.
