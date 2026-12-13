---
# churn-c0mj
title: Choose the audio track in the web player
status: todo
type: feature
created_at: 2026-12-13T23:37:48Z
updated_at: 2026-12-13T23:37:48Z
---

## Goal

Let a viewer switch between the audio tracks of a file, for example Japanese and
English, from the player settings.

## Why

Anime releases usually carry several audio tracks. "Rurouni Kenshin: Trust &
Betrayal" (philosophy-raws) has Japanese FLAC 5.1 (default) and stereo, English DTS
and AC3, and two Cantonese AAC tracks. churn always plays the default one, and that
file's subtitles are image-based, so an English speaker cannot follow it in churn.

## Current state

Neither the backend nor the frontend mentions `AudioStreamIndex`.
`buildJellyfinHlsUrl` in `server/backend/src/playback.ts` leaves the choice to
Jellyfin, and direct play leaves it to the browser.

## Work

- [ ] Backend: list audio streams on `PlaybackItem` (index, language, title,
      channels, default), next to `subtitles`.
- [ ] Backend: accept the chosen track and pass `AudioStreamIndex` to Jellyfin's HLS
      URL. Validate it against the item's own streams.
- [ ] Use HLS when the chosen track is not the one the browser would play directly;
      most browsers cannot switch tracks inside a file.
- [ ] Frontend: a track list in `PlaybackSettingsMenu`, hidden when there is one
      track, that keeps the position the way a quality switch does.
- [ ] Remember the language per show so the next episode starts with it.
- [ ] Tests for the URL, the validation and the direct-play decision.
- [ ] Update `docs/src/web-ui.md` and `server/README.md`.

## Related

- churn-1tuc: subtitle support, including burn-in of image subtitles.
