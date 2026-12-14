---
# churn-1tuc
title: Subtitle support in the web player
status: completed
type: feature
priority: normal
tags:
    - frontend
    - playback
    - subtitles
created_at: 2026-11-10T00:13:01Z
updated_at: 2026-12-14T00:25:44Z
---

## Goal

Let a viewer pick a subtitle track while playing, and turn subtitles off, from the
web player — for both direct play and HLS transcode.

## Why

Jellyfin already delivers subtitle streams with every item, but nothing in our UI
exposes them. Watching a foreign-language film currently means leaving the app.
The `<video>` element in `server/frontend/src/pages/PlayPage.tsx:1100` has no
`<track>` children and `PlaybackSettingsMenu` (`server/frontend/src/features/player/PlaybackSettingsMenu.tsx`)
only offers quality, autoplay and start-over.

## Current state

Text tracks are WebVTT overlays; image tracks are burned in by Jellyfin. Both are
in the same list in the player settings, and the choice is remembered per show.

## Work

- [x] Backend: `PlaybackItem.subtitles` (`index`, `title`, `language`, `url`)
      built from text subtitle streams in
      `server/backend/src/playback.ts` (`mapSubtitles`); bitmap codecs
      (`hdmv_pgs_subtitle`, `dvd_subtitle`) are skipped.
- [x] Backend: same-origin WebVTT proxy
      `GET /api/playback/items/:itemId/subtitles/:index?mediaSourceId=…` in
      `server/backend/src/routes/playback.ts`, backed by
      `JellyfinClient.getSubtitle`; the Jellyfin token stays in the backend.
- [x] Frontend: Off/each-track radio group in `PlaybackSettingsMenu`, wired
      through `PlayPage` like `onQualityChange`.
- [x] Frontend: `<track kind="subtitles">` children on the `<video>`; selection
      flips `video.textTracks[i].mode` and is re-applied when a quality switch
      refetches the item (`PlayPage.tsx`).
- [x] Sidecar sync through seek is the browser's job; a quality switch reloads
      the same `<track>` URL, so cues stay aligned with the new stream.
- [x] TV mode: the picker reuses the existing `DropdownMenu` (`churn-drxi`), so
      the D-pad already reaches it.
- [x] Persist the choice per title/series. The first play of a show still starts
      with subtitles off, because burning in re-encodes the video.
- [x] Backend: bitmap tracks burn in via `SubtitleMethod=Encode` +
      `SubtitleStreamIndex` on the transcode URL, restarting playback at the
      current position.

## Why burn-in came later

Burn-in was out of scope until a bitmap-subtitle item showed up.
It is not just a URL flag: direct play must flip to HLS, the transcode must run
at source caps (`qualityTranscodeCaps(source, "max")`), and the restart path
must reuse the quality-switch machinery (`qualitySwitchRef` / Jellyfin session
stop + start at the same ticks). A probe of _3 Body Problem_ Season 1 found
every subtitle track was `subrip` (text), so sidecars cover the current library;
only PGS/DVDSUB discs would need the follow-up.

## Verification

Done: backend tests cover text-track mapping (bitmap skipped) and the WebVTT
proxy route (`server/backend/test/playback.test.ts`,
`server/backend/test/routes.test.ts`); `npm run typecheck` passes in both
workspaces; frontend `test` and `build` pass. The Jellyfin
`/Videos/{itemId}/{mediaSourceId}/Subtitles/{index}/Stream.vtt` endpoint was
probed directly against the live server and returns `text/vtt`.

Still manual: with a text-subtitle file, pick each track, confirm cues render
and seek correctly; switch quality with subtitles on, confirm they survive;
confirm Off hides them.

## Findings from an anime release (2026-12-13)

Anime makes burn-in matter more than it did. The first one downloaded, "Rurouni
Kenshin: Trust & Betrayal" (philosophy-raws, BDRip), has Japanese default audio and
only PGS subtitles (stream 7 `jpn` default, stream 8 `eng`), so it plays in churn
with no subtitles at all and has to be watched in Jellyfin's own player.

- Jellyfin reports the codec as `PGSSUB`, not `hdmv_pgs_subtitle`.
- Jellyfin's own web player burns it in: its ffmpeg command overlays `[0:7]` in a
  `-filter_complex` and encodes with `libx264 -profile:v high`.
- `CanStreamCopyVideo` in Jellyfin 10.11.11 refuses to copy video when
  `SubtitleStreamIndex` is set with the `Encode` method, so adding both to
  `buildJellyfinHlsUrl` is enough to force the encode.
- A file that would direct-play has to switch to HLS while a bitmap track is on.
- Related: churn-side audio track choice, tracked in its own bean.

## Summary of Changes

- Image tracks are listed with `burnIn: true`; `subtitle=<index>` on the item and HLS
  routes burns one in. The quality-switch code in `PlayPage.tsx` now handles quality,
  audio and burned subtitles together, including rollback when a switch fails.
- Fixed on the way: switching while paused started playback, a switch after an error
  recovery jumped to the recovery position, and iPhone lost the stream when going
  from HLS back to direct play.
- Checked in Chromium against a throwaway Jellyfin 10.11.11 with generated PGS files.
- Not covered: styled ASS subtitles are still flattened to plain WebVTT.
