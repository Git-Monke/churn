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
