# Churn for Apple platforms

[ChurnKit](Packages/ChurnKit) is a local Swift package for tvOS, iOS and
macOS 26 or later. ChurnAPI handles discovery, device sessions, library
requests and media URLs. ChurnPlayback manages resume position, skip controls
and playback reports. Neither library needs a running server for its tests.

From this directory, use Xcode 26 or later with Swift 6.2 and run

```sh
swift test --package-path Packages/ChurnKit --parallel
```

## Connecting to Churn

Before pairing, check `GET /api/v1/meta`. The clients expect version 1 in
`api.versions` and both `device-pairing` and `playback-client-tvos` in
`features`. All three platforms use the same AVPlayer profile. A server
without those capabilities cannot pair and play through these clients.

Recommendations, Learn, cast and person pages, Live Activity updates and
push alerts require additional server support. Their client types do not
imply that these endpoints are available on every server.

## Attribution

Adapted from [Churn Home at e2109c1](https://github.com/malpern/churn-tvos/tree/e2109c17dcb454737869b95f2f95201068d183c2).
The [original history](https://github.com/malpern/churn-tvos/commits/e2109c17dcb454737869b95f2f95201068d183c2/)
and [MIT license](LICENSE) identify the source and contributors.

## Apple TV

Install XcodeGen and the tvOS simulator runtime. From this directory, run
`(cd App && xcodegen generate)` and open `App/Churn.xcodeproj`. Select the
**Churn** scheme and an Apple TV simulator. Use Product → Test to run
the model tests and the remote-driven UI tests.

To try the app without a server, edit the scheme's Run environment and set
`CHURN_DEMO=1` and `CHURN_DEMO_IMAGES=1` in Debug. The TV pairs automatically
with an in-memory library. Browse the shelves, try Search or simulate a
request. Restarting resets the demo. Real posters load from TMDB and TheTVDB.
Playback uses a public sample stream. For offline browsing set
`CHURN_DEMO_IMAGES=0` and skip playback.

Remove the demo variables to connect to your server. Enter its HTTPS address
and approve the displayed code from a signed-in dashboard. To prefill a
server for a local build, set `CHURN_SERVER` in Xcode.

The project uses ad hoc signing for local development. For physical devices,
replace `org.example.churn` consistently in the project specification, Swift
sources and entitlements, select your development team and provision the
capabilities for each target. Regenerate the project after changing the spec.
Keep private signing material and deployment settings outside this tree.

Run `Scripts/check.sh tv` to compile the app, extension and tests without
starting a simulator. Set `CHURN_DERIVED_DATA` to reuse a build directory.

## iPhone and iPad

Select **ChurnPhone** on an iPhone or iPad simulator. Run
`Scripts/check.sh ios` to compile both test bundles and the universal app.
In the Debug demo, select **Sign In with Passkey** to simulate approval.
A live sign-in opens the dashboard for authentication.

Requesting a title adds it to the server queue. Saving a playable title
offline stores a separate copy on this device. Signing out removes those
local copies. An offline test needs a server with downloadable media.

## Mac

Choose **ChurnMac** and **My Mac** for a native macOS build. Use the same
Debug demo settings and simulated sign-in as on iPhone. The Mac shares the
phone model and uses AppKit for the player window. Offline saves are limited
to iPhone and iPad.

Run `Scripts/check.sh mac` for a compile check. To run the playback
regressions, use Product → Test in a logged-in Mac session with a display.
The tests use a local clock video and exercise elapsed time, Space after
seeking, and entering and leaving full screen.

## Widgets, Live Activities and notifications

The iOS extension shows downloads on the Lock Screen and in the Dynamic
Island. The iOS and Mac widgets use snapshots from the app's shared App
Group. Provision the same group for the app and extension. The ad hoc Mac
Debug build omits the App Group and push entitlements, so use a provisioned
build for shared widget data and remote alerts.

Local progress updates work while the app is running. Remote updates need
a server that implements `/api/v1/live-activity` and `/api/v1/sign-in-alerts`
and is configured for the bundle ID and APNs environment of your build.
The registration client treats 404 and 501 as unsupported. Keep APNs
credentials on the server. Enabling the client entitlements alone does
not enable server delivery.
