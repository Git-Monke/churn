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
