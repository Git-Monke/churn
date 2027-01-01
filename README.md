<p align="center">
  <img src="assets/churn-logo.svg" alt="Churn — for those who hate streaming apps, and love open source" width="560">
</p>

<p align="center">
  <a href="https://git-monke.github.io/churn/"><strong>Website</strong></a> · <a href="#install">Install</a>
</p>

A self-hosted media stack that installs itself. One installer sets up the whole
pipeline — search for media, find a torrent, download it, store it, watch it —
and one interface to drive it all. No torrent stack headaches, no security
surprises.

Two roles, one machine each (or both on the same box):

| stack     | what it runs                                       | what it does |
| --------- | -------------------------------------------------- | ------------ |
| `server`  | Jellyfin + Sonarr + Radarr + dashboard | Manages your media, provides high-quality search results when looking for new movies and shows, and displays it all from one interface. |
| `torrent` | qBittorrent + Prowlarr + FlareSolverr | Runs a full torrent and indexer stack inside a VPN-jailed container. You bring your own VPN. VPN security is tested four times: during release, on download, before startup and during runtime. |

## Features

- **One-command installer** — one command sets up every part of the stack,
  connects the services to each other, and leaves you with a working install.
- **Integrated indexers** — Prowlarr is wired to public indexers out of the box,
  with FlareSolverr behind Cloudflare-protected sites. An admin can find and add
  more, or turn any of them off, from the dashboard.
- **Four layers of VPN leak protection** — checks at release time, on download,
  before startup and during runtime, plus a kill switch. Everything torrent-side
  is jailed behind the VPN.
- **Automatic setup and wiring** — categories, download clients, indexers,
  indexer proxies and app connections are configured through the service APIs,
  idempotently, so reruns are safe.
- **Jailed and hardened containers** — the torrent apps share the VPN network
  namespace with no route of their own; the dashboard runs read-only with all
  capabilities dropped.
- **One unified interface** — search for media, search indexers, install media,
  manage the library and watch it, all from a single dashboard.

## Install

On a fresh Linux machine (root required):

```bash
curl -fsSL https://raw.githubusercontent.com/Git-Monke/churn/main/install.sh | sudo sh
sudo churn
```

`install.sh` downloads the latest static release binary. churn then installs
Docker if it is missing, writes the stack files, pulls the prebuilt dashboard
image, and configures the services.

Or hand the whole thing to an agent. `churn llm-install` prints a prompt that
walks an LLM through the install — discover the machine, gather the answers,
adopt an existing library, confirm the plan, then run the non-interactive
install and verify the VPN — so "install churn for me" is a complete
instruction:

```bash
churn llm-install          # markdown prompt to paste into your agent
```

See [`churn llm-install`](#churn-llm-install) for the details.

## Managing your media agentically

Once churn is running, install `churn-cli` on any Linux or macOS machine (no
root needed) to use it from a terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/Git-Monke/churn/main/install-cli.sh | sh
churn-cli set-server http://media.local:8080
churn-cli login <username>
```

From there you can do everything the dashboard does for getting media: browse
your library, check how much space you have left, search for a movie or show,
request it, compare the download options and start a download.

The CLI is built for agents too. Have yours run:

```bash
churn-cli agent-brief
```

It prints everything the agent needs to manage your media for you: how to sign
in, the full search → request → download workflow, and how to pick a good
release (1080p, direct play, well seeded, never a cam copy, no huge files
without asking). After that, "get me The Odyssey" is a complete instruction.
See [Use churn from the terminal](#use-churn-from-the-terminal-or-let-an-agent)
for the details.

## Update

Update the churn CLI, the server dashboard and the installed stacks to the
latest release:

```bash
sudo churn update
```

`churn update` downloads and checksum-verifies the same release binary that
`install.sh` installs and replaces it atomically, pulls the matching dashboard
image, then reconciles both stacks against the compose files that ship in the
new binary. Reconciling means containers added in a release are created,
removed ones are pruned, and changed ones are recreated; containers that did not
change are left running. The previous binary is kept as `churn.previous` until
the dashboard is healthy and the stacks are reconciled.

Drift is not visible as a version difference, so `churn update` still reconciles
when the version is already current. A stack that is not installed is skipped,
and the torrent stack is only touched after the VPN isolation and default route
checks pass.

Check versions without changing anything (no root required):

```bash
churn update --check
```

Use `--binary-only` to update the CLI alone, `--dashboard-only` to skip the CLI
but still update the dashboard and reconcile the stacks, `--stacks server` to
reconcile one stack, and `--to 0.1.4` to pin a specific release. `--dry-run`
lists the containers that would be created or recreated. Jellyfin, Sonarr,
Radarr, qBittorrent and Prowlarr stay on their pinned image versions.

## Usage from a source checkout

To build and run the installer from a checkout:

```bash
cargo build --release
sudo ./target/release/churn
```

The wizard first runs two preflight checks:

- **Root access** — required, because churn writes config files as root and may
  install packages. It stops with a `sudo` hint if you are not root.
- **Docker** — churn checks for Docker and the Compose plugin *before* asking
  any setup questions. If they are missing it detects Ubuntu, Debian, Fedora or
  Arch Linux and offers to install Docker with that distribution's official
  commands. If you decline, it stops and asks you to install Docker and re-run.

Then it asks which roles this machine should run and collects what it needs:

- **VPN provider** — churn supports Mullvad, IVPN, ProtonVPN, NordVPN,
  Surfshark and Private Internet Access. Pick one and churn prints that
  provider's exact steps for generating credentials, then asks for them:
  - WireGuard key for Mullvad, IVPN, ProtonVPN, NordVPN and Surfshark, plus
    the interface address for Mullvad, IVPN and Surfshark (ProtonVPN and
    NordVPN assign it for you). WireGuard is the default because torrent
    traffic is throughput-bound.
  - OpenVPN username and password, for Private Internet Access. It is the one
    provider Gluetun has no native WireGuard support for, so it is the only
    case where churn uses OpenVPN.

  It also asks for an exit location and rejects one the provider does not
  offer. Rerunning after a switch rewrites `torrent/.env` and drops the previous
  provider's credentials, so a stale key can never be read by Gluetun.
- **Download directory** (`DOWNLOAD_DIR`) — where qBittorrent writes in-progress
  downloads and seeds from. Recommended on an SSD or fast local disk: files are
  written and re-read while seeding, so a slow drive stutters playback. Defaults
  to `/data`.
- **Media directory** (`MEDIA_DIR`) — the library Jellyfin indexes and streams
  from. Recommended on a large hard drive or a NAS: space matters more than
  speed. Defaults to `<DOWNLOAD_DIR>/media`, which keeps the layout of an
  install from before the split.

Downloads are asked for first, because the media default derives from that
answer. The two paths are then checked together: the download directory may not
be the media directory or live inside it, because Jellyfin would index files
that are still downloading and partial files would appear in the library.

Point `MEDIA_DIR` at an existing library to adopt it in place — no copy. Jellyfin
indexes `movies/` and `tv/` as two typed libraries, though, so existing films and
shows need to live in those two folders. Anything beside them is left alone but
not indexed, and churn says so during setup.

Answers are shared between installers, so selecting both roles asks for the
storage paths once. Reruns prefill previous answers and reuse them if you press
Enter. An older `.env` that still holds `DATA_DIR` is read as the download
directory and rewritten with `DOWNLOAD_DIR` on the next run, so the existing
location is kept. Path prompts autocomplete as you type: use ↑/↓ to highlight a suggestion,
then Tab or Enter to accept it.

Once the answers are written, churn starts each selected stack with
`docker compose up -d` and reports the URLs to open. While Docker pulls images
and starts containers, churn shows one live line per process (each image,
container, network or volume) with that process's latest state, instead of a
rolling window that mixes parallel pulls together. If Compose fails, the
formatted end of its output is included in the error.

```bash
sudo ./target/release/churn --stacks server,torrent   # skip the menu
sudo ./target/release/churn --dry-run                # collect answers, write nothing
```

On a rerun, churn inspects the existing Compose project before asking for ports.
If its containers are still running or stopped, churn reuses their published
host ports instead of treating its own Jellyfin on 8096 as a conflict and moving
the service to a new port. Older `.env` files that predate configurable ports
are filled in from the containers themselves.

## Non-interactive installs

`--non-interactive` runs the same install without opening a single prompt. It
never asks for ports, storage paths or credentials: every answer comes from a
flag, an environment variable, an answers file, or the `.env` file of an
existing installation.

```bash
sudo churn --stacks server,torrent --non-interactive \
  --download-dir /data --media-dir /data/media \
  --vpn-provider mullvad --answers ./churn-answers.env
```

`--answers` takes a file in `.env` syntax:

```bash
DOWNLOAD_DIR=/data
MEDIA_DIR=/data/media
VPN_SERVICE_PROVIDER=mullvad
WIREGUARD_PRIVATE_KEY=...
WIREGUARD_ADDRESSES=10.64.0.2/32
```

Secrets belong in that file, never on the command line, so it must not be
readable by other users — churn refuses a file with looser permissions than
`0600` and asks you to `chmod 600` it first. A redirect creates the file `0644`,
so run `umask 077` first or start from `install -m 600 /dev/null ./churn-answers.env`.
Pass `--answers -` to read the same syntax from stdin. Keep the file out of the
repository: `churn-answers.env` is in `.gitignore`, but an untracked file is one
`git add -A` away.

The stack `.env` files churn writes are root-owned. `torrent/.env` is `0600`
because it holds the WireGuard private key. `server/.env` is `root:PGID` with
mode `0640`, because the dashboard container runs as `PUID:PGID` and has to read
the Jellyfin API key; keeping root as the owner means only root can change the
values compose interpolates.

Ports are not a question: churn keeps the port a previous run chose, uses the
conventional one when it is free, and otherwise picks the nearest free port. The
same applies to exit locations (the provider's default is used when none is
given) and to the Jellyfin admin account (a 24-character password is generated
and written to `server/.env` with mode 640 unless you supply
`JELLYFIN_ADMIN_PASSWORD`).

`--non-interactive` implies `-y`: the caller is the confirmation. If anything is
missing churn writes nothing and exits with status 2, naming the keys it still
needs:

```
churn: non-interactive install is still missing: DOWNLOAD_DIR, MEDIA_DIR
Supply them with a flag, --answers <file>, the environment, or an existing .env.
```

Add `--json` for one machine-readable object instead of human narration, and
`--install-docker` to allow churn to install Docker without asking. Set
`CHURN_NON_INTERACTIVE=1` to make the mode the default for every invocation.

### `churn llm-install`

For an LLM or another agent driving the install, `churn llm-install` prints a
prompt that explains the whole contract:

```bash
churn llm-install --stacks server,torrent            # markdown to stdout
churn llm-install --format json                       # one JSON object
churn llm-install --write /tmp/churn-prompt.md         # save it
```

It is read-only and needs neither root nor Docker. The prompt is generated from
the same tables the installer enforces — the provider list, which credentials
each provider needs, and the real answer keys — so it cannot drift out of date.
It tells the agent to discover the machine first (`df -hT`, `churn show --json`,
an existing Jellyfin library), to gather every answer before running anything,
to choose a storage layout and confirm it, to present the full plan and get an
explicit yes, to keep secrets in a mode-600 answers file, to leave ports to
churn, and to verify the VPN afterwards with `churn verify-vpn`.

`churn show --json` reports the installed services as JSON for the same callers:

```bash
churn show --json
```

## Use churn from the terminal (or let an agent)

`churn-cli` is a separate, unprivileged client for a running churn server. Install
it on any Linux or macOS machine — your laptop, not just the server — and you
(or an AI agent acting for you) can do everything the dashboard does for
getting media: browse the library, check your disk space, search, request,
compare download options and start a download.

```bash
curl -fsSL https://raw.githubusercontent.com/Git-Monke/churn/main/install-cli.sh | sh
churn-cli set-server http://media.local:8080   # once; checks /api/health
churn-cli login jacob                          # prompts for the password; caches a session
churn-cli search "the matrix" --limit 3        # tmdb:603 ... (--year 1999 to narrow)
churn-cli request movie 603                    # prints the Radarr id
churn-cli releases movie 42 --wait             # download options, grouped by quality
churn-cli releases movie 42 --quality 1080p --no-cam --max-size 15GB --limit 5
churn-cli grab movie 42 <releaseId>
churn-cli progress movie 42
churn-cli space                                # your share of the disk
```

Every command takes `--json`. Errors are actionable and have stable exit codes:
no server configured exits 3 and says to run `churn-cli set-server`, an
unreachable server exits 4, and a missing or expired session exits 5 with
`The server responded, but you are logged out … Run: churn-cli login <user>`.
Destructive commands (`cancel`, `delete`, admin changes) do nothing without
`--yes`. Sessions are the same ones the dashboard uses, so they expire after
the same period of inactivity (`CHURN_SESSION_TTL_MS`, 12 hours by default).
The config lives in `~/.config/churn-cli/config.json`
(`~/Library/Application Support/churn-cli/` on macOS, or `CHURN_CLI_CONFIG`),
mode 600; it holds the session cookie, never the password.

For an agent, point it at the brief:

```bash
churn-cli agent-brief                # markdown; --format json for structured
```

Every release carries its `source` (`bluray`, `remux`, `webdl`, `webrip`,
`tv`, `dvd`, or a pre-release `cam`/`telesync`/`telecine`/`screener`/`workprint`)
and `cam: true` for recordings made in a cinema; cams sort last in their
quality tier, in the dashboard too, and are never chosen automatically while a
proper rip exists. `releases` can narrow the list with `--quality`, `--source`,
`--no-cam`, `--max-size`, `--min-seeders` and `--limit` (per quality), and
reports how many it hid in `filters.hidden`.

It explains how to sign in (password on stdin, never echoed), the
search → request → releases → grab workflow (narrow first with `--limit`,
widen only when needed), and how to pick a release: the first of the chosen
quality, never a cam or screener unless asked, 1080p before 720p and 4K, direct
play over transcoding, healthy seeders, no oversized files (over 15 GB per movie, 4 GB
per episode or 40 GB per season pack) without the user's OK, and never more
than the space left. The command list in the brief is generated from the
binary, so it cannot describe a command that doesn't exist. `churn-cli help`
lists every command.

## Service URLs

`churn show` prints the exact URL for every installed service, using the host
ports in the generated `.env` files and the machine's detected LAN address:

```bash
churn show
churn show --stacks torrent
```

It is read-only: it does not need root, Docker, or running containers. Set
`CHURN_HOST_IP` when the machine has several addresses or detection picks the
wrong one:

```bash
CHURN_HOST_IP=192.168.1.20 churn show
```

## Uninstall

`churn uninstall` stops and removes the stack containers with `docker compose
down --remove-orphans`, then deletes the generated app state:

```
server/config      server/cache      server/.env
torrent/config     torrent/.env
```

The download and media directories (`DOWNLOAD_DIR`, `MEDIA_DIR`), Docker images,
and the committed compose files and scripts are left untouched. A stack that was
never installed is skipped with a note instead of failing, so uninstalling a
partially installed machine still removes whatever is there. If Docker Compose
fails to remove a stack that *is* installed, churn stops before deleting any
config so the containers and their credentials stay consistent.

```bash
sudo ./target/release/churn uninstall              # both stacks
sudo ./target/release/churn uninstall --dry-run    # show the plan only
sudo ./target/release/churn uninstall --stacks torrent
sudo ./target/release/churn uninstall --yes        # no confirmation
```

## Migrating storage

`churn migrate` moves a storage directory to a new host path without
reinstalling. It moves the media library (`MEDIA_DIR`) by default — the large
tree you outgrow when adding a disk or a NAS — and leaves the download
directory, and therefore every in-flight torrent, exactly where it is. Pass
`--download` to move `DOWNLOAD_DIR` instead.

It detects the current path from the `.env` files, validates the destination,
stops the installed stacks, copies and verifies the data, rewrites both `.env`
files and restarts the services. The old copy is kept by default so playback and
imports can be checked before deleting it:

```bash
sudo churn migrate --to /mnt/library --dry-run   # show the plan, change nothing
sudo churn migrate --to /mnt/library             # move the library; keep the old copy
sudo churn migrate --to /mnt/library --move      # delete the old copy afterwards
sudo churn migrate --download --to /mnt/ssd      # move the download directory instead
sudo churn migrate                               # prompt for the destination
```

The path prompt uses the same autocomplete and validation as the installer.
Only the selected host directory changes: every container still mounts the
download directory at `/data` and the library at `/data/media`, so qBittorrent,
Sonarr, Radarr and Jellyfin keep the same container paths and need no
per-service reconfiguration. A download move carries a library nested inside the
old download directory (`<DOWNLOAD_DIR>/media`) with it; a library on its own
disk is left alone.

Moving the library to a different filesystem from the download directory means
Sonarr and Radarr can no longer hardlink imports, so each import becomes a copy
followed by a delete. The plan says so before anything is stopped.

Before copying, churn refuses a destination that is inside the current data
directory (or vice versa), is not writable, is on a read-only filesystem, is on
a network filesystem (override only with `--allow-network-fs`), or does not have
enough free space. Nested and unwritable targets fail before any container is
stopped.

The whole installed stack is stopped for the copy, because SQLite databases and
in-flight downloads must not change underneath it. rsync is used when available
so an interrupted copy can be resumed by running the same command again; without
rsync the copy restarts the affected file with `cp -a`. A marker in the
destination records the source, and `.env` is only switched after every file has
been verified by size and symlink target. Each stack's previous `.env` is saved
as `.env.churn-migrate.bak`; the command prints the exact `cp` commands to roll
back. `--dry-run` stops nothing and writes nothing.

Each location is migrated independently; nothing moves both at once.

## What it writes

`.env` files only; the compose files are static and committed. churn then runs
`docker compose up -d` in each selected stack directory.

```
server/.env      DOWNLOAD_DIR, MEDIA_DIR, PUID, PGID, TZ, host ports,
                 JELLYFIN_API_KEY (after setup)
torrent/.env     the above + HOST_IP + VPN provider, protocol, credentials
                 and exit location
```

`PUID`/`PGID` come from whoever owns the storage directory and `TZ` from the
host. Keys churn does not manage are preserved on rerun, so hand edits survive.
`.env` is gitignored — secrets never land in the repo.

## Web dashboard

`server/backend` and `server/frontend` hold an optional dashboard for the
Jellyfin library, the health of Jellyfin, Sonarr and Radarr, and searching,
requesting and tracking new media. It has three pages — Services, Library and
Search. It is a BFF: it reads the service APIs, stores no database, and the
browser only talks to the backend. It binds to `127.0.0.1` by default.

The dashboard now requires a Jellyfin login. Churn supports household profiles:
an admin adds a person, which creates a Jellyfin user for them, and hands over a
one-time PIN that the person replaces with their own password. Sessions use a
unique Jellyfin device per login, last 12 hours of inactivity, and are persisted
to a state volume, so simultaneous users and dashboard restarts no longer sign
everyone out. Every logged-in Jellyfin user gets full access to the dashboard, including
Sonarr/Radarr requests and cancel/delete actions; Jellyfin's own library
restrictions still apply because
library calls use the user's token. See `server/README.md` for session settings
and the full-access warning.

The Services page has **Services** and **VPN** tabs. The VPN tab runs an
on-demand leak test from the torrent stack's `vpn-status` agent and shows the
verdict, the provider and protocol, the tunnel exit IP/location, DNS and
kill-switch checks, IPv6 state,
and whether qBittorrent, Prowlarr and FlareSolverr are sharing the protected
network namespace.

```bash
cd server
npm install
npm run dev        # UI http://127.0.0.1:5173, API http://127.0.0.1:4001
```

The dev backend uses port `4001` so the dashboard container started by
`docker compose` (`DASHBOARD_PORT`, default `4000`) can keep running while you
develop; set `PORT` to move it, and the Vite proxy follows.

After the server stack starts, churn completes Jellyfin's first-run setup,
creates an API key named `churn`, and writes it to `server/.env` as
`JELLYFIN_API_KEY`. It makes sure `Movies` and `Shows` libraries cover
`/data/media/movies` and `/data/media/tv`, with real-time monitoring on,
trickplay extraction on, internet metadata on and `.nfo` writing off; a library
that already points at either folder is reused as it is. It also removes any
`/data` library path so Jellyfin does not index qBittorrent's in-progress
downloads, and adds the private LAN ranges and Tailscale's `100.64.0.0/10`
range to Jellyfin's LAN networks, so LAN and tailnet clients (including
Churn's playback proxy) reach Jellyfin while remote access stays disabled. The
installer asks for a Jellyfin admin username and password when needed; the
password is not saved. Reruns reuse a valid key. Sonarr and Radarr keys are
read automatically from
`server/config/*/config.xml`.

Production build:

```bash
cd server
npm run build
npm start          # Fastify serves the SPA at http://127.0.0.1:4000
```

Search across Radarr and Sonarr from the dashboard and request a movie or show.
Requests only add the title to the library: they do **not** start a download or
run an automatic search. Churn adds the title unmonitored and caches the metadata
Radarr/Sonarr returned (title, year, TMDB/TVDB/IMDB ids, seasons and poster).

Release search is Prowlarr-first. Opening a movie or season runs one Prowlarr
search per enabled indexer in parallel, and the chooser opens as soon as the
first usable result arrives and keeps updating as each indexer finishes. A
progress line shows `5/9 indexers finished`, with a chip for every indexer, so
you can see whether more results are still coming. For a series, seasons are
searched in ascending order, one season at a time; seasons Sonarr already has
complete are skipped, and opening another season manually starts it immediately.
Churn's own release-name parser filters the results by title, year, season and episode and
extracts quality, season ranges and episode ranges. Results are grouped by
quality tier (`480p`, `720p`, `1080p`, `2160p`, and `Other`), ordered with
releases that play without conversion first, then by seeders and size. A
**Sort** menu switches to plain seeder order when download speed matters more
than transcoding. The best match says what its name implies — plays directly,
audio conversion (DTS), video conversion (AV1), or a codec the name does not
state — and a video conversion offers to switch back to direct-play order; rows
in the expanded list only flag conversions. Only the best release is
shown initially; **Show more options** expands the tier.

Every enabled Prowlarr indexer is represented and every result with a torrent
or magnet URL can be downloaded, whether or not Sonarr/Radarr has that indexer.
Choosing a release sends exactly that torrent straight to qBittorrent; there is
no second arr search and no arr grab. qBittorrent saves into the existing
Sonarr/Radarr show or movie folder, using `Show/Season N` for a single season
and the show folder for a multi-season pack. The `churn-direct` tag identifies
these downloads so churn does not ask Sonarr to re-import them.

Release-search snapshots persist in `server/cache/releases/prowlarr` (or
`server/.churn-cache/releases/prowlarr` when the container-owned `cache/`
directory is not writable); in the container that is the `churn-cache` volume,
which a one-shot `cache-init` service hands to the dashboard's `PUID:PGID` so it
survives restarts. Later opens show the snapshot until **Search again**
starts a fresh search, or until an indexer is added, removed or switched on the
Indexers page, which makes each title search again the next time it is opened. When the best option in a tier has fewer than 50 seeders,
the chooser shows a “may be stale” warning and a refresh button instead of
hiding the options.

The Library page uses Jellyfin as the only source of playable titles and
qBittorrent as the only source of active download progress. The requested-library
catalog still lists titles added to Sonarr/Radarr so a show or movie remains
available for release selection before anything has downloaded. Movies show
qBittorrent progress and ETA on their card. Every card has a trash button:
Sonarr/Radarr-backed titles are removed there, cleaned up in qBittorrent and
refreshed in Jellyfin, while Jellyfin-only titles are deleted from Jellyfin and
its filesystem. When the provider ids differ, churn matches a Jellyfin title back
to Sonarr/Radarr by title and year before falling back to a Jellyfin delete.
Shows open a season and episode view with
Sonarr's missing episodes, Jellyfin playability and qBittorrent download
progress, including season-pack handling. A downloading episode has its own
**Cancel download** action that stops just that download and keeps imported
files; shows that are in Jellyfin still get Sonarr release search through the
matched Sonarr series.
Movies and Jellyfin episodes also open an in-app player:
video streams from Jellyfin, transcoding to HLS when the browser cannot decode
the source, resume positions come from the signed-in user, and progress is
reported back to Jellyfin. Episodes show a three-second next-episode countdown
when the credits start (IntroDB outro data, or the end of the file as a
fallback), and the chosen quality is remembered for the next episode. Playback follows the hostname
used to open the dashboard, so the same install works through a LAN IP, a
Tailscale IP or a MagicDNS name without extra configuration. See `server/README.md` for
configuration, `JELLYFIN_PUBLIC_URL` and container notes. Development is
planned in this order: library/status dashboard, search and media requests
(done), active downloads in Library (done), Jellyfin login and per-user sessions
(done), Jellyfin playback (done), then download history and queue actions.

## Running a stack

The installer starts the stacks for you. To bring them up again later (for
example after a reboot):

```bash
cd server  && docker compose up -d    # then open the JELLYFIN_PORT, SONARR_PORT
                                     #   and RADARR_PORT URLs from server/.env
cd torrent && docker compose up -d    # temporary password: docker compose logs qbittorrent
```

Both web UIs are published on the `gluetun` container (the other three share its
network namespace), so Prowlarr is at the `PROWLARR_PORT` shown in the install summary.

## Prowlarr and qBittorrent

Prowlarr, qBittorrent, FlareSolverr and gluetun share one network namespace, so
qBittorrent is reachable from Prowlarr at `http://localhost:8080` and
FlareSolverr at `http://localhost:8191` — no hostnames or VPN round-trip needed.

The wiring is automatic on first `docker compose up`:

1. `qbittorrent-init` seeds `config/qbittorrent` with a stable qBittorrent API
   key before the app starts. The image otherwise regenerates a random WebUI
   password on every restart.
2. Once the apps are up, `prowlarr-init` reads Prowlarr's generated API key, the
   qBittorrent key and the Sonarr/Radarr keys, then wires everything through the
   APIs (all steps are idempotent):
   - creates the qBittorrent categories `prowlarr`, `tv` and `movies`;
   - registers qBittorrent in Prowlarr as a download client (category `prowlarr`);
   - adds and enables the public indexers `EZTV`, `YTS`, `The Pirate Bay`,
     `1337x`, `LimeTorrents`, `Torrent Downloads` and `Uindex`, once each;
   - registers FlareSolverr as a Prowlarr indexer proxy and tags the managed
     indexers so Cloudflare-protected sites such as EZTV work;
   - registers Sonarr and Radarr as Prowlarr applications, so Prowlarr pushes
     its indexers to them, and keeps their sync categories limited to normal
     TV/movie categories (adult XXX categories are excluded);
   - registers qBittorrent in Sonarr and Radarr with the `tv` and `movies`
     categories.
3. Prowlarr and Sonarr/Radarr sit in different network namespaces, so they talk
   over the host's LAN address, written to `torrent/.env` as `HOST_IP` (auto-
   detected, override with `CHURN_HOST_IP`). gluetun gets that single address
   as `FIREWALL_OUTBOUND_SUBNETS`, so the VPN kill switch still blocks
   everything else.

Because every container mounts the download directory at `/data` and the media
directory at `/data/media`, download paths line up without translation. Direct
release grabs are saved into `/data/media/tv` and `/data/media/movies`; older
arr-managed downloads still use `/data` (incomplete files under `/data/incomplete`).
Media lives in `/data/media`, which is what Jellyfin's library points at; never
add `/data` itself as a Jellyfin library.

Re-run the one-shots by recreating the stack (a plain `docker compose up -d`
leaves already-exited one-shots alone):

```bash
cd torrent
docker compose down && docker compose up -d
```

To re-apply the wiring after deleting a download client, proxy or application in
the UIs (or after adding the server stack later), run just the one-shot — it is
idempotent, and it leaves your choice of indexers alone:

```bash
docker compose run --rm prowlarr-init
```

The default public indexers need no accounts and are enough to get started.

### Managing indexers

An admin opens **Indexers** from the account menu to turn an indexer on or off,
test it, remove it, or search Prowlarr's catalog of public sites and add one —
an anime site, for example. churn tests the connection before adding a site and
offers to add it anyway if the test fails. Trackers that need an account are
still set up in Prowlarr; once there, they appear on the page too.

On anime indexers that offer them, such as Nyaa, churn turns on the options that
add season numbers and years to release names. Release search also reads anime
names by looser rules, automatically, when Sonarr gives the show the `Anime` genre
and the release is filed under TV/Anime. Releases that only use a Japanese title
are not found yet.

### Default indexers

Choose what a new install starts with using a comma-separated list in
`torrent/.env`:

```bash
PROWLARR_INDEXERS=eztv,yts,thepiratebay,1337x,limetorrents,torrentdownloads,uindex
```

Supported keys are `1337x`, `eztv`, `yts`, `thepiratebay`, `limetorrents`,
`torrentdownloads`, `torrentdownload` and `uindex`; unknown names are skipped.
Indexers named in `PROWLARR_INDEXERS` are added to Prowlarr and tagged for
FlareSolverr automatically. They are enabled even when Prowlarr's immediate
connectivity test fails; Prowlarr can then back off that indexer until it
responds.

Each key is seeded once. `prowlarr-init` records it in
`torrent/config/prowlarr/.churn-seeded-indexers`, and later runs only keep the
FlareSolverr tag, so an indexer you turned off or removed stays that way. A key
added to the list later is still seeded. To get a default back, add it from the
Indexers page, or delete that file and re-run the one-shot to restore all of them.

Installs from before this file existed have no record, so the first run after
updating adds and enables the defaults one last time. Turn off or remove the ones
you do not want again after that update.

Indexer availability depends on the VPN exit country. Courts in some countries
order blocks for specific sites, and Cloudflare answers those with **HTTP 451
(Unavailable For Legal Reasons)** — a legal block, not a challenge, so
FlareSolverr cannot solve it. The Netherlands, for example, blocks EZTV, 1337x,
YTS, The Pirate Bay and LimeTorrents. churn writes the exit location you picked
to `VPN_LOCATION` and to the provider's own filter key — `SERVER_COUNTRIES`
for most providers, `SERVER_REGIONS` for Private Internet Access — instead of
hardcoding a country. To pin a different exit, change it in `torrent/.env`:

```bash
SERVER_COUNTRIES=USA
# Private Internet Access instead uses its own region names:
# SERVER_REGIONS=US Seattle
```

Prowlarr does not have a global "hide adult categories" setting. churn filters
adult releases where it can do so reliably: the Sonarr and Radarr applications
are synced with only TV and movie categories, never the `6000`-series XXX
categories, and re-running `prowlarr-init` updates existing synced indexers to
match. Prowlarr's own Search page can still return adult results when a search
does not restrict categories; that is a Prowlarr limitation. The filter follows
indexer categories, so an adult release a tracker files under TV or Movies can
still slip through.

FlareSolverr only runs when Prowlarr detects a Cloudflare challenge, so ordinary
indexers do not pay the Chromium startup cost. Its network traffic shares
Gluetun's namespace and therefore exits through the VPN like the other torrent
containers.

## VPN leak protection

The torrent stack is designed to fail closed, not merely to prefer the VPN:

- Only `gluetun` joins a Docker network. qBittorrent, Prowlarr, FlareSolverr,
  the one-shots and `vpn-check` all use `network_mode: "service:gluetun"`, so
  they have no network path of their own. `qbittorrent-init` writes files only
  and runs with `network_mode: "none"`.
- Gluetun's kill switch is explicitly enabled. The only non-VPN exception is
  `HOST_IP/32`, which must be a loopback/LAN address; a public or broad
  exception is rejected. IPv6 is disabled in the shared namespace because the
  imported tunnel config is IPv4-only.
- Every sidecar with network access bind-mounts a static
  `torrent/resolv.conf` containing only
  `nameserver 127.0.0.1`, Gluetun's DNS-over-TLS resolver. Docker does not
  allow the `dns:` option together with `network_mode: service:gluetun`, so the
  mount is what prevents a host or Docker nameserver fallback.
- Before qBittorrent, Prowlarr or FlareSolverr starts, `vpn-check` verifies that
  Gluetun reports its tunnel running, the address the internet sees from inside
  the namespace is a public IPv4 address, `eth0` cannot reach the internet
  directly, and DNS is using Gluetun's resolver. It does not compare against
  Gluetun's cached `/v1/publicip/ip`, because providers can rotate exits without
  reconnecting. The check is provider-neutral, so it holds for all six
  providers. A failure stops the dependent containers from starting.
- `vpn-status` stays running beside the apps and exposes the same live checks as
  JSON on `127.0.0.1:8098`. It shares Gluetun's namespace, so the dashboard's
  Services → VPN tab tests the same path qBittorrent uses. The port is bound to
  the host loopback only and is not reachable from the LAN.
- `churn` validates the effective `docker compose config --format json` before
  `compose up` and refuses to start `torrent` if any service could bypass the
  VPN namespace, publish its own ports, use a non-Gluetun network, expose the
  status agent beyond localhost, or if the firewall/DNS/IPv6 settings are
  unsafe.

Gluetun can restart its own tunnel without recreating the namespace. The
sidecars keep the namespace, but qBittorrent keeps the libtorrent session it
built on the old exit: DHT falls to zero nodes, the status shows
`firewalled`, and every download sits at 0%. `qbit-watch` shares the namespace,
watches Gluetun's control API for a reconnect or an exit-IP change (and
qBittorrent's DHT for a stall), and restarts qBittorrent through
`POST /api/v2/app/shutdown`. The linuxserver image runs qbittorrent-nox under
s6, so the process comes back inside the same container — no Docker socket and
no lift of the kill switch. Watch it with
`cd torrent && docker compose logs -f qbit-watch`.

Re-run the startup check at any time:

```bash
cd torrent && docker compose up --force-recreate vpn-check
```

A passing run ends with `PASS: torrent egress is confined to the VPN`. Check
`docker compose logs vpn-check` for the result of the last automatic startup check.

Before starting the torrent stack, churn starts a throwaway container on the
Compose network and verifies it has an IPv4 default route. If gluetun reports
`default route not found`, Docker's bridge or the existing Compose network is
broken; check `/etc/docker/daemon.json`, remove the stale network, and restart
Docker before rerunning churn.

Re-run the dashboard's VPN test by opening Services → VPN and pressing **Run
test again**, or restart the agent:

```bash
cd torrent && docker compose up -d --no-deps --force-recreate vpn-status
curl -s http://127.0.0.1:8098/status
```

Do not recreate `gluetun` by itself. Every torrent app shares its network
namespace, so if Gluetun is recreated the apps must be recreated too:

```bash
cd torrent && docker compose down && docker compose up -d
```

## Sonarr and Radarr

Both run on the `server` box, outside the VPN, and share `/data` with Jellyfin.
Images are pinned (`sonarr:4.0.20.3014-ls1`, `radarr:6.4.4.10685-ls324`) so
upstream releases do not move under you. Bump those tags deliberately after
checking the release notes.

They are wired up automatically by `prowlarr-init`. The `server` stack also
runs `server-init`, which creates `/data/media/tv` and `/data/media/movies`
inside the media directory, sets their ownership to `PUID`/`PGID`, and
registers them as the Sonarr/Radarr root folders. It also adds the TMDB/TVDB id
to the default Sonarr/Radarr folder format (`9 (2009) [tmdbid-12244]`), so
Jellyfin looks new titles up by id instead of guessing from the name; a custom
format is left alone. It waits for both APIs and is idempotent. Add media under
those directories: Jellyfin indexes `movies/` and `tv/` as two typed libraries,
and anything else under the media directory is not indexed.

`prowlarr-init` reads the Sonarr/Radarr API keys from `../server/config`, so it
expects both stacks on **one machine**. The installer starts `server` before
`torrent` for this reason. If the server stack was not up yet, re-run the wiring
after starting it:

```bash
cd torrent && docker compose run --rm prowlarr-init
```

If the root folders were removed in the UI, re-run the server one-shot:

```bash
cd server && docker compose run --rm server-init
```

**Separate machines (not wired yet):** the current setup hardcodes the
same-host assumption through `HOST_IP`. Moving Sonarr/Radarr to their own box
means passing the server's address and API keys into the torrent stack (or
vice versa) instead of reading `../server/config`; that is a planned follow-up,
not something the installer supports today. Until then, keep both stacks on the
same host.

## Development

```bash
cargo test --workspace     # installer (churn) and client (cli/, churn-cli)
```

### Releasing

`Cargo.toml` is the single source of truth for the version. The `churn`
binary embeds it (`CARGO_PKG_VERSION`) and CI refuses to publish an image whose
`v*` tag does not match it. Use the helper so the version bump, lockfile, commit
and tag cannot drift apart:

```bash
scripts/release.sh                 # next patch, or repair the newest broken tag
scripts/release.sh minor           # 0.1.5 -> 0.2.0
scripts/release.sh 0.2.0           # exact version
scripts/release.sh --dry-run       # show the plan without changing anything
```

That updates `Cargo.toml`, `cli/Cargo.toml` and `Cargo.lock` (churn-cli ships
from the same tag, for Linux and macOS), commits `Release vX.Y.Z`, creates
the annotated tag and pushes the branch and tag. Before it touches the
version it runs the VPN release gate (see below); if that fails, nothing is
tagged or pushed. If the newest tag is
inconsistent with its tagged `Cargo.toml` (for example, `v0.1.5` was created
while Cargo still said `0.1.4`), the default command repairs that tag instead
of bumping past it. The working tree must be clean, so commit the release
script itself before using it. The published assets are what `install.sh` and
`churn update` download, and the image tag must match the same version. To
check the files without releasing:

```bash
scripts/check-version.sh          # Cargo.toml <-> cli/Cargo.toml <-> Cargo.lock
scripts/check-version.sh v0.1.4   # ...and the tag
```

### The VPN release gate

A release promises that the torrent stack cannot leak traffic. `scripts/release.sh`
will not tag or push unless `scripts/vpn-gate.sh` proves it, and CI re-checks the
static half on every pull request and release tag.

```bash
scripts/vpn-gate.sh                 # the full proof (skips if nothing changed)
scripts/vpn-gate.sh --force         # always prove it, even if nothing changed
scripts/vpn-gate.sh --static-only   # deterministic checks only; no tun device
scripts/vpn-gate.sh --check-changed # exit 0 if there is work, 1 if there is not
scripts/vpn-gate.sh --keep          # keep the sandbox project and temp dir
```

The gate only judges the torrent stack, so it skips itself when nothing that can
change its verdict has moved since the last release tag (or since the last
recorded run when no tag exists). The paths it watches are listed in
`gate_inputs()` in `scripts/vpn-gate.sh`: `torrent/`, `tests/vpn-gate/`, the
validator (`src/security.rs`), the renderer (`src/system.rs`), the `verify-vpn`
wiring (`src/main.rs`) and the gate script itself. A skip always prints its
reason; `--force` (or `VPN_GATE_FORCE=1`) overrides it.

`scripts/release.sh` always passes `--force`, so a release is never published
without a fresh proof. CI's `vpn-config` job uses `--check-changed` to decide
whether to schedule itself at all.

The full gate has four stages:

1. **static** — `cargo test` and `cargo build`, shellcheck, then `churn
   verify-vpn` against the shipped `torrent/docker-compose.yml` rendered with
   both committed fixtures (WireGuard and OpenVPN). Formatting and lint checks
   are deliberately not part of this gate — CI's `rust` job owns them — so the
   proof can run on a machine with a plain cargo/rustc toolchain.
   Afterwards it renders each known-unsafe layout from
   `tests/vpn-gate/unsafe/cases.tsv` (a sidecar on its own network, a published
   sidecar port, a missing `resolv.conf` mount, IPv6 enabled, the firewall off,
   a public `HOST_IP`, a LAN-exposed status port, ...) and requires every one to
   be rejected for the expected reason.
2. **live** — starts the whole pinned stack in the isolated Compose project
   `churn-vpn-gate` on ports 18080/19696/18098 with a throwaway `DOWNLOAD_DIR`
   and `MEDIA_DIR`, then
   requires `vpn-check` to exit 0 with `PASS: torrent egress is confined to the
   VPN`, `vpn-status` to report `secure: true` with every check, and a probe
   inside the shared namespace to observe Gluetun's own exit address. Service
   coverage is
   recorded and warned about, but not gated: an application that crashes is not
   a VPN leak.
3. **negative** — makes each control fail on purpose and requires the checks to
   notice: a `resolv.conf` with a public nameserver, a public `HOST_IP`, an
   `iptables` rule that re-opens `eth0`, and a blackholed tunnel.
4. **restore** — recreates the namespace (dropping every injected rule), proves
   it is secure again, removes the sandbox and writes
   `.churn-state/vpn-gate.json` with the per-check results, image refs and a
   fingerprint of the files that define the boundary. Exit IPs and the VPN
   credentials are never recorded.

The live stages need Docker access, `/dev/net/tun` and real credentials for the
configured provider in `torrent/.env` (or `VPN_GATE_ENV=<path>`). The static
stage validates both protocols with committed fixtures — WireGuard
(`tests/vpn-gate/fixture.env`) and OpenVPN
(`tests/vpn-gate/fixture-pia.env`) — so a credential change cannot break one
path unseen. `--dry-run` releases run only the
static stage so a release can be rehearsed anywhere; a real release always runs
the full gate.

`churn verify-vpn` is the same validator the installer uses, exposed for use
elsewhere:

```bash
churn verify-vpn                                    # the installed stack
churn verify-vpn --env-file tests/vpn-gate/fixture.env
churn verify-vpn --config -                         # rendered compose JSON on stdin
```

### Documentation

The stack notes are an mdBook in `docs/`. Markdown pages live in `docs/src/`.

```bash
cargo install mdbook
mdbook serve docs    # preview at http://localhost:3000
mdbook build docs    # render the static site to docs/book
```

`src/lib.rs` holds the testable core ([`question`](src/question.rs),
[`mullvad`](src/mullvad.rs), [`stack`](src/stack.rs),
[`envfile`](src/envfile.rs), [`vpn`](src/vpn.rs), [`system`](src/system.rs));
`src/main.rs` is the wizard flow. Dedupe of questions, the VPN-before-storage
ordering, and the per-provider credential questions are covered by
`tests/installer.rs`; distro detection and root-uid parsing by
`tests/system.rs`.

`vendor/cliclack` is a local patch for path autocomplete: the first suggestion
is selected automatically, Tab completes it without submitting, and Enter only
submits the typed value.
