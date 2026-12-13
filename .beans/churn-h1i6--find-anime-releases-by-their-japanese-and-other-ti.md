---
# churn-h1i6
title: Find anime releases by their Japanese and other titles
status: todo
type: feature
created_at: 2026-12-13T23:37:48Z
updated_at: 2026-12-13T23:37:48Z
---

## Goal

Find anime releases that only use a title Sonarr does not know.

## Why

Anime name matching (`server/backend/src/anime-release.ts`) accepts any of several
names in a release, but one must be Sonarr's title. For "Rurouni Kenshin: Trust &
Betrayal", searching Nyaa for "Rurouni Kenshin Tsuiokuhen" returned 19 releases on
2026-12-13, including a 1080p one with 19 seeders. churn never searches that name
and would turn the releases away.

Sonarr cannot supply it: `alternateTitles` for that show (series 10, tvdb 406554) is
empty.

## Work

- [ ] Pick a source of alternative titles. Candidates: TMDB alternative titles and
      translations (needs an API key; Sonarr gives a `tmdbId`), or an anime database
      such as AniDB or AniList. Check licence, rate limits and how to map from
      TVDB/TMDB ids. Seasons often have their own title in those databases.
- [ ] Cache the titles with the series metadata in `media-cache.ts`.
- [ ] Match against every title in `parseAnimeRelease`, keeping the rules that turn
      away sequels, spin-offs, films and remakes.
- [ ] Search the main Japanese (romaji) title too, on indexers with an anime
      category. Limit the number of extra queries per indexer.
- [ ] Bump `ANIME_RULES_VERSION` so cached searches run again.
- [ ] Tests with the real "Tsuiokuhen" and "Sousou no Frieren" names.

## Known limits nearby

- The bare-title search returns one page, so early episodes of very long shows such
  as One Piece may not appear. An episode-number query would fix that.
- Anime films go through Radarr and the strict movie matching.
