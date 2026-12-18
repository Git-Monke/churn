# qBittorrent incident: false "no metadata" warnings + qbit-watch restart loop

Reported after my father used the Churn frontend on jarvis (`100.90.93.111`).

## What he saw

- qBittorrent showed 0 peers and apparently only a couple of titles downloading.
- The Churn dashboard showed **2 title cards**, both in `warning` state, even though qBittorrent had 5 active/non-complete torrents:

  - `Iron Wok Jan!` — 3 episodes downloading, 1 episode queued (`queueCount: 4`)
  - `The Odyssey` — 1 movie queued (`queueCount: 1`)

- Both cards carried this warning:

  > qBittorrent has not received torrent metadata after 5 seconds. No peer is sharing it; cancel this download and pick another release.

## Findings

### 1. Queued magnets get a false "no metadata" warning

`server/backend/src/metadata-wait.ts:7-10`:

```ts
export function isAwaitingMetadata(torrent: QbittorrentTorrent): boolean {
  const state = (torrent.state ?? "").trim().toLowerCase();
  return torrent.has_metadata === false || state === "metadl";
}
```

and `metadataWaitExpired` (`server/backend/src/metadata-wait.ts:28-33`) warns purely on elapsed time since `added_on`.

qBittorrent reports `has_metadata: false` for magnets that are waiting in the download queue (`queuedDL`) or stalled before metadata (`stalledDL`), not only torrents actively fetching metadata (`metaDL`). With queueing enabled (`max_active_downloads = 3`), a healthy magnet queued behind 3 active downloads is therefore marked as a dead release after 5 seconds.

Observed on jarvis:

- `Iron Wok Jan` E07/E08/E11 were `downloading` with 5–24 peer connections (~600 KB/s combined).
- E10 was `queuedDL`, `has_metadata: false`, `connections: 0`, size `0`.
- `The Odyssey` was `queuedDL`/`stalledDL`, `has_metadata: false`, `connections: 0`, size `0`.
- `/api/activity` collapsed those 5 torrents into the 2 title cards above, both `warning`.

Likely fix:

- Only treat a torrent as awaiting metadata while it is actively trying to fetch metadata (`state === "metaDL"`), or explicitly exclude `queuedDL`/`pausedDL`/`stalledDL` and reset the timer when the torrent enters a queued state.
- Do not show "No peer is sharing it; cancel this download and pick another release" for a torrent that has not yet reached the front of the queue.
- Add tests for `queuedDL` + `has_metadata: false` and `stalledDL` + `has_metadata: false`.

### 2. qbit-watch can restart qBittorrent forever on a persistent external-IP mismatch

`torrent/scripts/qbit-watch.sh:203-223` compares qBittorrent's tracker-derived `last_external_address_v4` with Gluetun's `/v1/publicip/ip`. On Dec 10 the logs showed:

```text
qbit-watch: restarting qBittorrent: qBittorrent still sees 23.234.90.234, VPN exit is 23.234.90.226
```

This repeated every ~12 minutes (10-minute divergence timer + 2-minute grace) for over two hours. Restarting qBittorrent did not change what it reported as its external address, so the watcher looped indefinitely, resetting the session each time.

Likely fix:

- Do not use a persistent external-address mismatch alone as proof of a missed VPN reconnect. Verify the actual egress address from the shared namespace, or compare against the address qBittorrent uses through a fresh request.
- Cap/back off divergence restarts and log the mismatch without repeatedly restarting once the VPN status is `running` and stable.

## Not bugs (observed configuration)

- `VPN_PORT_FORWARDING=off` and `/v1/portforward` returns `{"port":0,"ports":[]}`; qBittorrent listens on `6881`. Outbound downloading works, but incoming peering/seeding has no port.
- Queue limits (`max_active_downloads = 3`, `max_active_uploads = 3`, `max_active_torrents = 5`) explain why queued torrents show 0 connections.
- The dashboard intentionally groups torrents by title, so 3 episodes of one show appear as one series card.
