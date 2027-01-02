# Web dashboard

The dashboard is a TypeScript app under `server/` with two workspaces. It has
three pages — Library, Search and Status — selected by hash routes
(`#/library`, `#/search`, `#/services`). An empty or unknown hash lands on the
library (`#/library`). The selected season lives in the URL
(`#/library/show/<source>/<id>/season/<n>`), and the player records
where it was opened from so it can return to that season. Status is available
to every signed-in user and has **Services**, **Stats** and **VPN** tabs; the
VPN tab runs a live test when opened and on demand. Stats ranks the torrents
with the most downloaded and uploaded bytes, and the Sonarr/Radarr titles using
the most disk space, from live upstream data.

```
server/backend/    Fastify API, also serves frontend/dist
server/frontend/   React + Vite SPA
```

The backend is a BFF. It calls Jellyfin, Sonarr and Radarr and keeps no
database. The browser only requests `/api/*`; API keys and upstream service URLs
are never sent to it. Login sessions live in process memory, so restarting the
backend signs everyone out. The app binds to `127.0.0.1` by default and requires
a Jellyfin login.

## Running it

```bash
cd server
npm install
npm run dev        # UI http://127.0.0.1:5173, API http://127.0.0.1:4001
```

Vite proxies `/api` to Fastify in development. The dev backend listens on
`4001` so a `docker compose` dashboard container keeps its `4000`; set `PORT`
to move the backend and the proxy together. For a single production server:

```bash
cd server
npm run build
npm start          # http://127.0.0.1:4000
```

## Configuration

`server/.env` is read after the process environment, so real environment
variables win. Churn preserves keys it does not manage, so hand-added settings
survive a rerun. Churn writes the file as `root:PGID` with mode `0640`, so the
dashboard container (which runs as `PUID:PGID`) can read it while only root can
change the values compose interpolates; a rerun repairs the permissions.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` in the compose container | Backend bind address |
| `PORT` | `4001` in dev, `4000` in production | Backend port (`DASHBOARD_PORT` in compose) |
| `JELLYFIN_URL` | `http://127.0.0.1:8096` | Jellyfin base URL used by the backend |
| `JELLYFIN_PUBLIC_URL` | request host, LAN address as fallback | Browser-facing Jellyfin URL for service links and redirects |
| `SONARR_PUBLIC_URL` / `RADARR_PUBLIC_URL` | request host, LAN address as fallback | Browser-facing arr URLs for service links and redirects |
| `JELLYFIN_API_KEY` | — | Written by churn after Jellyfin setup |
| `JELLYFIN_ADMIN_USER` | `admin` | Optional non-interactive setup username |
| `JELLYFIN_ADMIN_PASSWORD` | — | Optional non-interactive setup password |
| `SONARR_URL` / `RADARR_URL` | localhost ports | Arr base URLs |
| `SONARR_API_KEY` / `RADARR_API_KEY` | `config.xml` | Optional overrides |
| `VPN_STATUS_URL` | `http://127.0.0.1:8098` | Loopback address of the torrent stack's VPN status agent |
| `VPN_STATUS_TIMEOUT_MS` | `25000` | Timeout for the agent's live checks |
| `REQUEST_TIMEOUT_MS` | `5000` | Upstream timeout for status probes and normal API calls |
| `SEARCH_TIMEOUT_MS` | `20000` | Timeout for media search and request-option lookups |
| `RELEASE_TIMEOUT_MS` | `120000` | Timeout for Sonarr/Radarr release lookups; direct grabs go to qBittorrent |
| `PROWLARR_URL` | `http://127.0.0.1:9696` | Prowlarr base URL for progressive release search |
| `PROWLARR_API_KEY` | `torrent/config/prowlarr/config.xml` | Optional Prowlarr API-key override |
| `INTRODB_URL` | `https://api.introdb.app` | IntroDB base URL for intro/recap/credits timestamps |
| `INTRODB_TIMEOUT_MS` | `5000` | Timeout for unauthenticated IntroDB reads |
| `CHURN_SESSION_TTL_MS` | `43200000` (12 hours) | Server-side idle session TTL; clamped to 5 minutes–30 days |
| `CHURN_STATE_DIR` | `server/.churn-state` (`/app/state` in the container) | Persisted profiles, sessions and added-by tags |
| `CHURN_COOKIE_SECURE` | `auto` | `auto`, `true` or `false` for the session cookie's `Secure` flag |
| `CHURN_SERVER_DIR` | module-relative | Override `server/` root |

Churn completes Jellyfin's first-run setup after starting the server stack. It
asks for a Jellyfin admin username and password when none is configured yet,
creates the first admin, completes the wizard with remote access disabled, and
creates an API key named `churn`. It also adds the private LAN ranges and
Tailscale's `100.64.0.0/10` range to Jellyfin's LAN networks, so LAN and tailnet
clients (including Churn's playback proxy) reach Jellyfin without enabling
remote access. The key is
written to `server/.env`:

```bash
JELLYFIN_API_KEY=<generated-key>
```

The admin password is not written to `.env`. Set `JELLYFIN_ADMIN_USER` and
`JELLYFIN_ADMIN_PASSWORD` in the environment for non-interactive setup. Reruns
reuse a valid existing key.

## Authentication

Churn uses Jellyfin as its account system, with household profiles in front of
it. The login screen lists the people an admin has added. Selecting a profile
posts its password (or the one-time PIN on first use) to the backend, which
calls Jellyfin's `/Users/AuthenticateByName` and stores the returned user access
token in a server-side session. The browser gets only an opaque `churn_session`
cookie: `HttpOnly`, `SameSite=Lax`, path-scoped, and `Secure` when served over
HTTPS.

An admin signs in with a Jellyfin administrator account and opens **People** to
add a person. Churn creates a real Jellyfin user for that person and shows a
6-digit PIN next to them until their first login. The person enters the PIN,
then chooses their own password. Each person has a distinct Jellyfin user, so
watch progress stays separate. Deleting a person deletes their Jellyfin user
and history.

Jellyfin is the source of truth for accounts. On every backend start Churn
reads Jellyfin's user list and adopts the non-administrator users it does not
know about, so a person created outside Churn — or a profile orphaned by a lost
state file — shows up in the picker and the People page instead of failing with
an upstream error. Adopted profiles are already password-protected: the person
signs in with their Jellyfin password, and an admin can reset it from People.
Adding a person whose name already exists in Jellyfin is rejected by name
before Churn calls Jellyfin's user endpoint.

Sessions are a TTL map keyed by a SHA-256 hash of the cookie value, persisted
atomically to `CHURN_STATE_DIR/auth-state.json` (mode 0600) with the profiles.
Requests made through Churn also record who added each title in
`CHURN_STATE_DIR/media-attribution.json`. The default idle TTL is 12 hours and
slides on activity; dashboard restarts and `churn` reruns keep people signed in.
`churn uninstall` removes the `churn-state` volume. Signing out clears the
cookie, destroys the session and makes a best-effort Jellyfin logout call.

Each session has a unique Jellyfin device id, so multiple people (and multiple
browsers for the same person) can be signed in at once without revoking each
other's tokens.

Library, show and image requests use the signed-in user's Jellyfin token, so
Jellyfin still enforces that user's library access. The Jellyfin API key remains
server-side for status checks and user management. Every logged-in Jellyfin user
gets the full dashboard, including search, requests, release grabs, and
cancel/delete actions, which mutate global Sonarr/Radarr state. Only profile
management is admin-only; use Jellyfin user permissions to limit library
visibility.

Failed logins and PIN attempts are throttled to 10 attempts per 15 minutes per
IP and username/profile. Cross-origin mutating requests are rejected. Playback
uses the signed-in user's Jellyfin session token rather than a static token in
`.env`, so resume positions and watched state are per user.

## API

| Route | Purpose |
| --- | --- |
| `GET /api/health` | Backend liveness (no session required) |
| `POST /api/auth/login` | Validate Jellyfin credentials and set the session cookie |
| `GET /api/auth/profiles` | Public profile picker list |
| `POST /api/auth/profile-login` | Sign in as a profile or complete first-login setup |
| `GET /api/profiles` | Admin: list people and pending PINs |
| `POST /api/profiles` | Admin: create a person and Jellyfin user |
| `POST /api/profiles/:id/pin` | Admin: reset a PIN and sign out that profile |
| `DELETE /api/profiles/:id` | Admin: delete a person and Jellyfin user |
| `GET /api/indexers` | Admin: list the indexers set up in Prowlarr |
| `GET /api/indexers/catalog` | Admin: list public indexers that can be added |
| `POST /api/indexers` | Admin: test and add a public indexer |
| `PATCH /api/indexers/:id` | Admin: turn an indexer on or off |
| `POST /api/indexers/:id/test` | Admin: test the connection to an indexer |
| `DELETE /api/indexers/:id` | Admin: remove an indexer from Prowlarr |
| `POST /api/auth/logout` | Destroy the session and clear the cookie |
| `GET /api/auth/session` | Current session state (200 when signed out) |
| `GET /api/status` | Service health, version and latency |
| `GET /api/stats` | All-time transfer totals, disk usage, and top downloads, uploads and library titles by size |
| `GET /api/vpn` | On-demand VPN leak test from the torrent stack's protected namespace |
| `GET /api/library` | Jellyfin movies and series with provider ids and `addedBy`, scoped to the user's library views |
| `GET /api/library/images/:itemId` | Image proxy for posters, episode stills and 16:9 backdrops; `?tag=`, `?type=Primary\|Backdrop`, `?maxWidth=`, `?maxHeight=` |
| `GET /api/library/resume` | Continue watching: the signed-in user's own Jellyfin resume list merged with the next episode after the last completed one, one card per series |
| `GET /api/library/requested` | Sonarr/Radarr library titles with `addedBy`, including requested items not yet downloaded |
| `GET /api/disk-share/suggestions` | Titles the signed-in person could delete to make room, stalest first; `?service=sonarr\|radarr&id=N` leaves out the title being downloaded |
| `DELETE /api/library/requested/:service/:id` | Cancel queue items, delete the title (and files) from the arr, remove matching qBittorrent torrents, refresh Jellyfin |
| `DELETE /api/library/jellyfin/:itemId` | Delete a Jellyfin-only movie/show and its files, or use the matching arr title when one is found |
| `GET /api/library/shows/:source/:id` | Show seasons, episodes and download overlays |
| `GET /api/library/shows/:source/:id/downloads` | Lightweight per-episode qBittorrent stats, polled twice per second while downloading |
| `GET /api/library/movies/:source/:id/download` | Lightweight live qBittorrent stats for one movie, polled twice per second while downloading |
| `GET /api/library/shows/:source/:id/releases?season=N` | Progressive per-indexer Prowlarr search with live progress |
| `POST /api/library/shows/:source/:id/releases/refresh?season=N` | Start a fresh Prowlarr search |
| `POST /api/library/shows/:source/:id/releases/grab` | Send the chosen torrent or magnet directly to qBittorrent |
| `DELETE /api/library/shows/sonarr/:id/episodes/:season/:episode/download` | Cancel one episode's active download and blocklist the release |
| `GET /api/playback/items/:itemId` | Playable item metadata, resume position, quality presets, cached segments, audio and subtitle tracks, next episode and same-origin stream URL; `?quality=max\|high\|medium\|low`, `?audio=` and `?subtitle=` |
| `GET /api/playback/items/:itemId/stream` | Proxy Jellyfin's direct stream for this session, forwarding `Range` and the media headers |
| `GET /api/playback/items/:itemId/hls.m3u8` | Proxy a Jellyfin HLS transcode (H.264/AAC) when the source is not browser-compatible, rewriting the playlist at same-origin URLs; honours `?quality=`, `?audio=` and `?subtitle=` |
| `GET /api/playback/items/:itemId/jellyfin/*` | Proxy the HLS child playlists and segments referenced by that manifest |
| `POST /api/playback/items/:itemId/start` | Report playback start to Jellyfin |
| `POST /api/playback/items/:itemId/progress` | Report position and paused state to Jellyfin |
| `POST /api/playback/items/:itemId/stop` | Report playback stop to Jellyfin |
| `GET /api/activity` | Active qBittorrent downloads grouped by local library title |
| `GET /api/search?q=<term>` | Sonarr/Radarr lookup with Jellyfin availability and local catalog markers |
| `GET /api/search/images/:service` | Proxied artwork (allowlisted CDN `remoteUrl`) |
| `GET /api/requests/options` | Quality profiles, root folders and defaults |
| `POST /api/requests` | Add a movie or series, cache metadata, and start its Prowlarr release search in the background |
| `GET /api/services/:id/open` | Redirect to a native service UI |

Errors use `{ "error": { "code": "...", "message": "..." } }`. The library route
returns HTTP 200 with an empty list and a setup state when Jellyfin is not ready;
unexpected backend failures are 5xx.

Jellyfin can keep orphaned items in its database after a library folder is
removed, and those records are still returned by a global
`/Items?Recursive=true` query. The backend therefore lists items per user view
(`/Users/{userId}/Views`, then `/Users/{userId}/Items?ParentId=...`) instead of
querying all items globally. Items outside the user's current libraries, such as
files from an in-progress download that was previously indexed, no longer appear.

## VPN status

The Services → VPN tab calls `GET /api/vpn`. The backend asks the torrent
stack's `vpn-status` agent to run the same checks as `vpn-check`: Gluetun must
report the tunnel running and the public exit must be a public IPv4 address,
direct `eth0` egress must be blocked, DNS must use Gluetun's resolver, IPv6 must
be disabled, and the firewall exception must be a local address. The response
also includes the provider and protocol, the exit IP, country and organization,
and whether qBittorrent, Prowlarr and FlareSolverr answer on their loopback
ports inside the shared namespace.

The agent listens on `127.0.0.1:8098` only and is never exposed on the LAN. If
the torrent stack is not running, the tab shows an error with the command to
start it:

```bash
cd torrent && docker compose up -d --no-deps --force-recreate vpn-status
```

If Gluetun itself was recreated, recreate the whole torrent stack:
`docker compose down && docker compose up -d`.

## Indexers

An admin opens **Indexers** from the account menu. **Your indexers** lists what is
set up in Prowlarr, with a switch, a connection test and a remove button, and says
when Prowlarr is skipping a site that keeps failing. **Add an indexer** searches
Prowlarr's catalog of public torrent sites that have movies or TV; trackers that
need an account are set up in Prowlarr. Prowlarr stays the only store of indexers,
and its tracker credentials never reach the browser.

Adding a site tests it first. A failed test adds nothing and offers **Add anyway**,
for sites that are temporarily down. Sites are tagged for FlareSolverr, and anime
sites that offer options to add seasons and years to release names get them
turned on.

Any change makes titles that were already searched search again the next time they
are opened. Their earlier releases stay visible meanwhile, except those from
indexers that are now off or removed.

## Search and requests

Searching runs a debounced query against Sonarr and Radarr at the same time. Each
result carries its metadata ids, rating, runtime, certification and a
backend-proxied poster. **Available** comes only from a matching Jellyfin item
(`tvdbId` / `tmdbId`). A title that is only in the Sonarr/Radarr catalog is
marked **Requested** so it remains selectable before anything downloads. Arr file
state and queue state are not used for availability.

Hovering (or keyboard-focusing) a requestable card shows **Request Film** or
**Request Series** over the whole card; clicking it requests the title and opens
its release chooser. A requested card's overlay reads **Pick a version** and
opens that chooser again.

**Request options** persists the quality profile and root folder in
`localStorage`. Requesting a title only adds it unmonitored; it never starts a
download. It starts the progressive Prowlarr release search in the background,
after caching the Radarr/Sonarr metadata for the title (including TMDB/TVDB ids
and seasons) under `server/cache/releases/media`. For a series, every regular
season is queued for a Prowlarr search immediately, in season order, so opening a
season usually finds its results already cached. Seasons Sonarr has already
completed are skipped.

Release search is Prowlarr-first. Opening a movie or season sends one search to
each enabled Prowlarr indexer in parallel. The chooser opens as soon as the first
usable result arrives, then keeps adding results as each indexer finishes, with
progress such as `5/9 indexers finished` and a chip per indexer. If the user has
not picked a tier, the chooser selects `1080p` when it is available, otherwise
steps down to `720p`, then `480p`, and only falls back to `2160p` when nothing at
or below 1080p exists. 4K is never the default while a lower tier is available.
Sonarr/Radarr's own `/api/v3/parse` endpoint supplies title/year,
season, episode and quality metadata used to filter unrelated releases. Options are grouped into the quality
tiers that actually have releases (`480p`, `720p`, `1080p`, `2160p`, `Other`)
and ordered with releases that play without conversion first, then by seeders,
then size. A **Sort** menu next to **Quality** switches to plain seeder order;
the best match says what its name implies — plays directly, audio conversion
(DTS), video conversion (AV1), or a codec the name does not state — and a video
conversion offers to sort for direct play; expanded rows only flag conversions. The best release is shown first, with
**Show more options** to expand the tier.

Every enabled Prowlarr indexer is shown, including indexers that are not synced
to Sonarr/Radarr. A result with a torrent or magnet URL is downloaded directly
by qBittorrent; there is no second arr search or arr grab. Direct downloads are
tagged `churn-direct` and saved into the existing show/movie folder under
`/data/media`, so Jellyfin sees them without an arr import.

Snapshots persist in `server/cache/releases/prowlarr` (or
`server/.churn-cache/releases/prowlarr` when the container-owned `cache/`
directory is not writable) across backend restarts. Later opens show the
snapshot until **Search again** starts a fresh search or the set of
[indexers](#indexers) changes. A tier whose best release
has fewer than 50 seeders displays a stale-results warning and a **Search again**
button.

Picking a release sends that exact torrent or magnet to qBittorrent. A movie is
saved in its Radarr movie folder; a single season or episode is saved under
`Show/Season N`; a multi-season pack is saved in the show folder. These direct
downloads are tagged `churn-direct`, so Sonarr monitoring and arr import are not
required. Episode level picking remains available for repairing one missing
episode: the episode chooser reuses the per-indexer Prowlarr season search and
narrows the cached results to that episode, so the same indexer progress and
direct qBittorrent grabs apply.
If qBittorrent has an older arr-managed download that Sonarr never queued, the
show page matches its filename to the series and season/episode and shows live
progress. Once that download finishes, churn asks Sonarr to scan its content
path; `churn-direct` downloads are already in the library and skip that scan.
A background watcher sees `churn-direct` torrents finish in qBittorrent and asks
Jellyfin to refresh, so direct downloads do not depend on Jellyfin's own
filesystem watcher.

On `POST /api/requests` the backend re-fetches canonical metadata by id, checks
for duplicates, validates the profile and root folder against the live arr APIs,
then adds the title unmonitored with no search command. Movie adds use
`released` minimum availability. When one app is unavailable, search and request
options still work for the other.

### Anime

Anime release names often carry the Japanese title first, count episodes from the
start of the show, or give no season at all, so the usual matching drops them.
Looser rules apply by themselves when **both** Sonarr gives the show the `Anime`
genre and the indexer files the release under TV/Anime (`5070`). Every other show
and release is matched as before.

The rules accept any of several names in one release, ignore `OVA` and `and`/`&`,
read ranges such as `1-4`, turn running numbers into seasons using Sonarr's episode
list, and accept a release without a number when the show has one season. Sequels,
spin-offs, films, remakes from another year and a TV show's bonus OVAs stay out.
Indexers with an anime category are also searched for the bare title. Anime seasons
searched before these rules existed search again when they are opened.

A release that only uses a title Sonarr does not know, such as `Tsuiokuhen` for
"Rurouni Kenshin: Trust & Betrayal", is still not found. Films are matched through
Radarr and are not affected.

Downloads churn starts are tagged in qBittorrent with the title's Sonarr or Radarr
id (`churn-series-10`), so show progress, cancelling and deleting do not depend on
the release name. The season comes from the `Season N` folder; a single episode or
a multi-season pack also gets a tag such as `churn-covers-s2-e5`.

## Library and activity

`GET /api/activity` reads qBittorrent's active downloads and groups them by the
local Sonarr/Radarr catalog. It does not read the arr queues. Completed and
seeding torrents are excluded; queued, downloading and stalled downloads are
included, with progress, size, speed, ETA, season hints and warning messages
coming directly from qBittorrent. The route keeps a short-lived snapshot (400 ms)
and caches the catalog for five minutes, so polling stays cheap and concurrent
tabs share one refresh.

Library merges `/api/library` (Jellyfin), `/api/library/requested` (the local
arr catalog) and `/api/activity` (qBittorrent):

- **Available** and play links require a matching Jellyfin item;
- **Downloading** requires an active qBittorrent torrent;
- **Requested** means the title is in the local arr catalog but not Jellyfin or
  qBittorrent yet;
- **Scanning** is only a transitional, non-playable state while the arr has
  imported files and Jellyfin has not indexed them yet;
- active downloads sort first, then the most recently added titles; a new episode
  moves its show up, and a title not in Jellyfin yet uses its Sonarr/Radarr date;
- qBittorrent failures show a download notice without hiding Jellyfin, and arr
  failures only affect release search/request actions.

**Continue watching** sits above the toolbar and reads Jellyfin's own per-user
resume list (`/UserItems/Resume`) with the signed-in user's token, so every
profile sees its own progress and nothing is stored in Churn. A partly watched
show can appear once per episode upstream, so the backend keeps only the most
recently played episode per series and drops finished items; Jellyfin remains the
source of truth. Cards show a 16:9 still (episode screenshot, or a movie backdrop
capped with `maxWidth`), the played percentage and `S1 · E6 · 24 min left`.
Clicking one resumes the item in the player, and episodes carry their show and
season in the back-link (`#/play/<itemId>?source=jellyfin&show=<id>&season=<n>`).

The row also offers the **next episode of a show you finished**: the backend
merges Jellyfin's Next Up list (`/Shows/NextUp`) into the same response, and a
next-up card reads `S1 · E7 · Up next` without a progress bar. Jellyfin picks the
episode itself — the first unplayed one after the highest completed episode,
skipping gaps in the season and leaving specials out — so churn never guesses,
and an episode that is not in the library yet is not offered. An up-next card
only appears for a series where the user has completed at least one episode
(the backend reads their finished episodes with `Filters=IsPlayed` as a gate,
because Next Up otherwise falls back to a series' first episode), and the
in-progress episode always wins when a show has both. Cards are ordered by their
most recent activity. The row hides itself when the list is empty, when nobody
is signed in, or when Jellyfin is unreachable; a failing Next Up query leaves the
resume cards untouched.

The Library toolbar has a search box that filters the grid in the browser: no
API call, no navigation. It matches every word of the query against the title,
and any word can instead hit the year, network, content rating, score or
overview, so `2021`, `hbo` or `spiders` work. Title hits are listed before
metadata-only hits, the type tabs and their counts follow the search, and
Escape or the clear button resets it.

A row of **genre chips** under the Library heading lists every genre Jellyfin
reports for the titles in the library. Each chip toggles on and off; with several
on, the grid shows titles in any of them. The chips compose with the search, the
type tabs and **Added by me**. Shows that Jellyfin has not indexed yet have no
genre, so they are hidden while a chip is on. Each chip's color is derived from
the genre's name, so it stays the same across restarts and devices.

**Added by me** is a separate toolbar toggle that composes with the search and
the type tabs. Requesting a title records the signed-in Jellyfin user as its
adder, and each card shows a small `Added by <name>` line. The toggle shows only
titles added by the current user; titles added directly in Sonarr, Radarr or
Jellyfin stay untagged. Deleting a title clears its attribution, and the tag is
stored by TMDB/TVDB id, so it is independent of the download client.

Every card has a trash button. Sonarr/Radarr-backed cards call
`DELETE /api/library/requested/:service/:id`, which removes the title's queue
records with `removeFromClient=true`, deletes the movie or series with
`deleteFiles=true`, removes any matching qBittorrent torrents that the arr no
longer knows about, and refreshes Jellyfin. A follow-up refresh covers scans that
started midway through deletion.

Jellyfin-only cards call `DELETE /api/library/jellyfin/:itemId`. Before deleting
from Jellyfin, churn checks Sonarr/Radarr for the same provider id or the same
normalized title and compatible year. If exactly one arr title matches, it uses
the normal arr delete instead. Otherwise it deletes the Jellyfin item and its
files, and removes matching qBittorrent torrents. If the arr catalog cannot be
checked, churn refuses the Jellyfin delete rather than risking an orphaned arr
entry.

### Suggested deletes

When a person has a storage limit and the version they want does not fit, the
version picker shows titles to delete in place of the download options. Deleting
one updates the storage reading, and the options come back once the version
fits. **See all versions anyway** shows them sooner, since a smaller one may fit.

Only titles that count toward the person's limit are suggested. The one they
last touched longest ago comes first, where "touched" is the later of the last
watch and the newest file. A title downloaded three months ago and never watched
therefore ranks with one last watched three months ago. Watches by every Jellyfin
user count, because a delete removes the title for everyone. A title churn cannot
match in Jellyfin is never suggested, and nothing is suggested when any user's
history cannot be read.

The backend watches Sonarr/Radarr import history and qBittorrent for finished
`churn-direct` downloads. Either event asks Jellyfin to refresh, even when no
dashboard tab is open. A finished direct download keeps requesting a scan every
15 seconds for up to 10 minutes until Jellyfin exposes the series or movie, so a
scan that starts before the files are visible is retried instead of losing the
download. While a Library card is **Scanning**, the page polls Jellyfin every 2
seconds so the card becomes playable as soon as the item is indexed.

Movies stay at card level. Clicking a show opens
`/api/library/shows/:source/:id`, which unions Jellyfin and Sonarr episodes by
season/episode. Jellyfin alone marks an episode playable; Sonarr `hasFile` without
Jellyfin is shown as **Waiting for Jellyfin**, not as Available. Downloads come
only from qBittorrent and are matched to the show and covered episodes by the
torrent name, including season packs and active upgrades. Jellyfin shows are
matched to Sonarr through `ProviderIds.Tvdb`; catalog-only shows use the Sonarr
source directly.

Open movie and show pages show live download speed, downloaded/total size,
connected and swarm seeders, and ETA. While a download is active, the page polls
the lightweight movie/show download endpoint twice per second. Those endpoints
read only qBittorrent plus a cached title/episode identity populated by the
full detail route, so Jellyfin, Sonarr and Radarr are not queried on every tick.
Finished and imported downloads stay on the slower full-detail cadence. Once
Jellyfin exposes an episode, a still-seeding finished torrent is hidden from the
live show endpoint so **Available** and **Importing** never appear together.

If a qBittorrent download finished before Sonarr imported it, churn asks Sonarr
to scan its content path. This recovers downloads whose queue record was lost
when a series was re-added or Sonarr restarted. The normal import watcher then
refreshes Jellyfin.

Jellyfin can keep a series item while failing to link its on-disk episodes, for
instance after a restart or an interrupted import. When a Jellyfin show loads
with no episodes, the backend requests a library scan (at most once every five
minutes) and the page polls every two seconds while that scan is likely still
running, so the episode list fills in without a manual reload.

Episode rows also carry the signed-in user's own watch state. The show detail
route asks Jellyfin for episodes with `?userId=<user>`, which is the only way
Jellyfin fills `UserData`; a finished episode gets a **Watched** label with an
accent check at the right of the row, and a started one gets an accent progress
bar along the bottom of its thumbnail. Churn invents no threshold: Jellyfin's
`Played` flag decides watched, and the bar uses its `PlayedPercentage` (falling
back to position over runtime, clamped to 1–99) only while Jellyfin still counts
the episode as unplayed. Episodes with no Jellyfin user data — Sonarr-only rows —
stay unmarked rather than guessed at. The show's Play button resumes the episode
in progress (most recently played first), otherwise the first unwatched episode,
otherwise the first playable one, and it always skips specials. Positions are
read fresh on every request and the page already polls, so returning from the
player shows the new progress.

For shows tracked in Sonarr — including Jellyfin-backed shows — **Choose
release** runs the progressive Prowlarr season search. The whole-season picker
only offers season packs (or batches covering every aired episode of the season),
never single episodes. The chooser opens on the first result and updates as
each indexer finishes; the progress line says how many indexers are still
running. Grabbing a release closes the chooser and stays
on the current season; while its download is active, **Choose release** is
disabled so the same season cannot be grabbed twice. Results are parsed through
Sonarr/Radarr's `/api/v3/parse` endpoint and grouped by the quality tiers they
actually cover; each row shows size, quality, indexer, seeders and
season/episode coverage. Grabbing sends the exact torrent to qBittorrent:
single seasons use `Show/Season N`, while a multi-season pack uses the show
folder and Jellyfin groups the files by `SxxExx`.

Missing individual episodes also get their own **Choose release** action. That
runs the same per-indexer Prowlarr season search and filters the results down to
the episode, so single-episode releases and episode-covering season packs both
appear with the usual indexer progress. An episode that is
already downloading gets a **Cancel download** action instead: it removes the
matching Sonarr queue records and download when available, or falls back to
removing the matched qBittorrent torrent, and leaves imported files alone. A
season-pack download cancels the whole pack, and the confirmation says so.
Upstream GUIDs, magnet URLs and indexer ids stay on the backend. A show that
exists only in Sonarr still opens a Sonarr-backed detail page.

## Playback

Movies in Library and episodes in show detail open `#/play/<itemId>`. The player
starts playback automatically once the source is ready (or resumes at the
Jellyfin position), then sends playback start/progress/stop reports so Jellyfin
apps see the same position and watched state.

Episode metadata also carries intro, recap and credits ranges from
[IntroDB](https://introdb.app). They are fetched in the background when a season
or episode release is grabbed, and again on demand if the player opens an
episode the cache does not know yet (a season imported before this feature, or
one whose cache was lost). Results are cached per series in
`server/cache/releases/introdb/<imdbId>.json`, inside the persistent
`churn-cache` volume in the container. `GET /api/playback/items/:itemId`
exposes them as `segments` (`intro`, `recap`, `outro`, `postCredits`, in
seconds) when the cache has data; the on-demand fetch waits two seconds at most,
so a slow IntroDB never stalls playback. IntroDB receives only the IMDb id and
season/episode number; no session, account or viewing progress is sent. While
playback is inside the intro range, the player shows a **Skip intro** button
that jumps to the end of the intro.

For episodes, the playback response also includes `nextEpisode` (`id`, `name`,
`seasonNumber`, `episodeNumber`) resolved from Jellyfin's episode list. The next
episode is the first entry after the current `(season, episode)`; specials stay
in season 0 and do not roll into season 1. At the credits marker
(`segments.outro.startSec`) the player shows a small **Next episode in 3 → 2 →
1** prompt. The countdown starts when the credits begin and advances three
seconds later, so the first few seconds of credits play unless **Cancel** is
chosen. Without outro data the prompt appears after the video ends instead.
**Cancel** dismisses the prompt for that episode; during the credits path
playback continues normally. An **Autoplay next episode** switch beside the
quality picker is remembered per browser in `localStorage`; with autoplay off
the prompt still offers **Play next** but does not count down. Autoplay only arms
when playback reaches the countdown naturally; seeking into the credits shows a
static **Play next** prompt instead of jumping to the next episode. Any advance
the player makes — the countdown, **Play now**, or the natural end of the file —
opens the next episode at 0:00 (`#/play/<id>?restart=1`) rather than resuming a
partly watched one, while opening an episode from a show or Continue watching
still resumes at its Jellyfin position. The `restart` flag is consumed when the
player opens: the hash keeps only the return context, so coming back to the
episode later (back navigation, or a reload after the tab went stale) resumes
where the viewer stopped instead of starting over.

Playback is codec-aware and fully proxied, so the browser only talks to the
dashboard origin. Browser-compatible sources use a same-origin
`/api/playback/items/:itemId/stream` URL; the backend validates the session,
fetches Jellyfin's `static=true` stream with the user's token in a header and
streams the bytes back, preserving status and `Range` handling. MP4 and WebM
with common codecs always qualify. HEVC in MP4, and H.264 or HEVC in MKV, qualify
when the browser lists the format in the `direct` query parameter of
`GET /api/playback/items/:itemId`; the audio must be one browsers decode. If such
a file then fails or shows no picture, the player asks again without `direct` and
continues from the same position. Sources the browser cannot decode (for example
HEVC/AC3 in an MKV) use
`/api/playback/items/:itemId/hls.m3u8`, which requests a Jellyfin HLS transcode
with 8-bit H.264 video (10-bit H.264, common in anime, is converted) and AAC
stereo audio at the source resolution and rewrites
every playlist URI to `/api/playback/items/:itemId/jellyfin/...`; child
playlists and segments are proxied by that route. The frontend plays HLS with
`hls.js`, which buffers minutes ahead, and uses native HLS only where
`MediaSource` is missing (iPhone).

The player has a **Quality** picker for slow connections.
`GET /api/playback/items/:itemId?quality=` accepts `max` (default), `high`
(1080p, 10 Mbps), `medium` (720p, 5 Mbps) and `low` (480p, 2 Mbps). `max` keeps
the original stream and may direct-play; any other preset always transcodes and
caps both `MaxHeight` and `VideoBitrate` in the Jellyfin request, so Jellyfin
downscales a 1080p file to 720p during the encode it already runs. Presets never
exceed the source: a 3 Mbps file at `high` encodes at 3 Mbps, and presets at or
above the source bitrate are not offered at all (a file below 2 Mbps shows no
picker). The HLS route accepts the same `quality` parameter.

The response advertises the applied `quality` and the selectable `qualities`,
so the UI needs no preset table of its own. The chosen preset is remembered per
browser (`localStorage["churn:play:quality"]`) and reused for the next episode.
If a file cannot offer that tier, the backend falls back to `max` for that item
without erasing the preference, so a later high-bitrate episode uses the saved
tier again. Switching quality mid-playback asks
for a new item (fresh `PlaySessionId`, because Jellyfin keys transcoding jobs by
session), rebuilds the HLS pipeline at the current position, stops the old
Jellyfin session and reports the new one; playback continues without a page
reload and a paused player stays paused. A switched tier also reports
`PlayMethod: Transcode` so Jellyfin's dashboard shows the real method instead of
claiming DirectPlay.

The settings menu also lists the file's **Audio** tracks (when there is more than
one) and **Subtitles**. Browsers can neither switch audio tracks inside a file nor
draw image subtitles (PGS, DVD, DVB), so both need a new stream, requested with
the track's `index` in `audio=` and `subtitle=` on the item and HLS routes. Any
audio track other than the file's first one uses HLS; compatible video is copied,
so that is cheap. Image subtitles (`burnIn: true` in the response) are burned into
the picture, which always re-encodes the video. An index the file does not have
returns `invalid_track`. Text subtitles are WebVTT overlays and never change the
stream; styled ASS subtitles lose their fonts and positions that way.

Switching tracks keeps the position and paused state like a quality switch, and a
failed switch returns to the stream that was playing. The choice is remembered per
show or movie in `localStorage["churn:play:tracks"]` by language, track name and
forced flag, because indexes differ between episodes. Full subtitles are never
replaced with a signs-only track. Without a saved choice the file's default audio
plays with subtitles off.

If Jellyfin's transcode job stops because the source file has a damaged
section, the player retries transient network and media errors in place. If the
stream stays stuck, it recreates the HLS pipeline with an explicit start
position a few seconds ahead; that segment request makes Jellyfin restart FFmpeg
past the damaged keyframe. Retries skip further ahead (5s, 15s, then 30s) and
continue automatically even if the player emits no further error. Only after
those attempts does it show the interruption alert with a **Retry** action.

Neither the Jellyfin address nor the token reaches the browser: the token stays
server-side, playlists are rewritten to same-origin URLs, and the backend
aborts the upstream transfer when the player seeks away or closes the tab.
Playback therefore works through a Tailscale Funnel, a reverse proxy or a LAN
address without mixed-content blocking and without publishing Jellyfin.
Playback failures show the media error alert with an **Open Jellyfin** fallback,
except for an HLS interruption, which offers **Retry**.

The browser-facing rule still applies to the Services page and
`/api/services/:id/open`: each service link uses the host the browser used to
reach the dashboard, so a tailnet client sees `http://100.x.y.z:8096` rather
than `http://127.0.0.1:8096`. Internal health probes still call the configured
internal URLs. `JELLYFIN_PUBLIC_URL`, `SONARR_PUBLIC_URL` and
`RADARR_PUBLIC_URL` override those links when a service is reachable at a
different public address.

## Roadmap

1. Library + service status dashboard — done
2. Search and media requests — done
3. Active downloads in Library — done
4. Jellyfin login and per-user sessions — done
5. Download history and queue actions — next
6. Jellyfin playback/session controls — done

## Container note

Docker support is deferred. For a later container, set `HOST=0.0.0.0`, use
Compose service names for the URLs, pass keys in the environment, and mount
`server/config/{sonarr,radarr}` read-only if relying on `config.xml` discovery.
