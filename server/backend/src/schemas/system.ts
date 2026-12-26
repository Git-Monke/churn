import { Type, type Static } from "typebox";

import { model, PositiveInteger, ref, stringEnum, Timestamp } from "./common.js";

export const HealthResponse = model(
  "HealthResponse",
  Type.Object({ status: stringEnum(["ok"]) }, { description: "The backend is running." }),
);
export type HealthResponse = Static<typeof HealthResponse>;

export const MetaResponse = model(
  "MetaResponse",
  Type.Object({
    api: Type.Object({
      versions: Type.Array(PositiveInteger, { minItems: 1, uniqueItems: true }),
      current: PositiveInteger,
    }),
    features: Type.Array(Type.String(), { uniqueItems: true }),
  }),
);
export type MetaResponse = Static<typeof MetaResponse>;

export const ServiceState = stringEnum(["ok", "unconfigured", "unauthorized", "unreachable"]);
export type ServiceState = Static<typeof ServiceState>;

export const ServiceStatus = model(
  "ServiceStatus",
  Type.Object({
    id: stringEnum(["jellyfin", "sonarr", "radarr"]),
    name: Type.String(),
    url: Type.String({ description: "Address the requesting client can reach." }),
    state: ServiceState,
    version: Type.Optional(Type.String()),
    detail: Type.Optional(Type.String()),
    latencyMs: Type.Optional(Type.Number()),
  }),
);
export type ServiceStatus = Static<typeof ServiceStatus>;

export const StatusResponse = model(
  "StatusResponse",
  Type.Object(
    { checkedAt: Timestamp, services: Type.Array(ref(ServiceStatus)) },
    { description: "Health of each media service." },
  ),
);
export type StatusResponse = Static<typeof StatusResponse>;

export const StatsSource = stringEnum(["qbittorrent", "disk", "library"]);
export type StatsSource = Static<typeof StatsSource>;

export const StatsSourceError = model(
  "StatsSourceError",
  Type.Object({ source: StatsSource, message: Type.String() }),
);
export type StatsSourceError = Static<typeof StatsSourceError>;

export const StatsQbittorrent = model(
  "StatsQbittorrent",
  Type.Object({
    totalDownloadedBytes: Type.Number({ description: "All-time downloaded bytes." }),
    totalUploadedBytes: Type.Number({ description: "All-time uploaded bytes." }),
  }),
);
export type StatsQbittorrent = Static<typeof StatsQbittorrent>;

export const StatsDiskUsage = model(
  "StatsDiskUsage",
  Type.Object({
    totalBytes: Type.Number(),
    freeBytes: Type.Number(),
    usedBytes: Type.Number(),
    usedPercent: Type.Number({ description: "One decimal, 0–100." }),
  }),
);
export type StatsDiskUsage = Static<typeof StatsDiskUsage>;

export const StatsTopItem = model(
  "StatsTopItem",
  Type.Object({
    name: Type.String(),
    bytes: Type.Number(),
    kind: Type.Optional(
      stringEnum(["movie", "series"], {
        description: "Set when the torrent or library entry maps to a Sonarr/Radarr title.",
      }),
    ),
    detail: Type.Optional(
      Type.String({ description: "Torrent release name when `name` is the mapped library title." }),
    ),
  }),
);
export type StatsTopItem = Static<typeof StatsTopItem>;

export const StatsResponse = model(
  "StatsResponse",
  Type.Object(
    {
      checkedAt: Timestamp,
      qbittorrent: Type.Optional(ref(StatsQbittorrent)),
      disk: Type.Optional(ref(StatsDiskUsage)),
      topDownloads: Type.Optional(
        Type.Array(ref(StatsTopItem), { description: "Top torrents by downloaded bytes." }),
      ),
      topUploads: Type.Optional(
        Type.Array(ref(StatsTopItem), { description: "Top torrents by uploaded bytes." }),
      ),
      topStorage: Type.Optional(
        Type.Array(ref(StatsTopItem), {
          description: "Largest Sonarr series and Radarr movies by size on disk.",
        }),
      ),
      errors: Type.Array(ref(StatsSourceError), {
        description: "Sources that could not be read; the rest of the response is still valid.",
      }),
    },
    { description: "Transfer totals, disk usage and the largest titles." },
  ),
);
export type StatsResponse = Static<typeof StatsResponse>;

export const VpnCheckId = stringEnum([
  "tunnel_exit",
  "kill_switch",
  "dns",
  "ipv6",
  "firewall_exception",
]);
export type VpnCheckId = Static<typeof VpnCheckId>;

export const VpnCheck = model(
  "VpnCheck",
  Type.Object({
    id: VpnCheckId,
    label: Type.String(),
    passed: Type.Boolean(),
    detail: Type.String(),
  }),
);
export type VpnCheck = Static<typeof VpnCheck>;

export const VpnExit = model(
  "VpnExit",
  Type.Object({
    ip: Type.Optional(Type.String()),
    country: Type.Optional(Type.String()),
    organization: Type.Optional(Type.String()),
  }),
);
export type VpnExit = Static<typeof VpnExit>;

export const VpnCoverageId = stringEnum(["qbittorrent", "prowlarr", "flaresolverr"]);
export type VpnCoverageId = Static<typeof VpnCoverageId>;

export const VpnCoverageEntry = model(
  "VpnCoverageEntry",
  Type.Object({ id: VpnCoverageId, name: Type.String(), reachable: Type.Boolean() }),
);
export type VpnCoverageEntry = Static<typeof VpnCoverageEntry>;

export const VpnStatusResponse = model(
  "VpnStatusResponse",
  Type.Object(
    {
      // Comes from the status agent, which is only required to send a parseable date.
      checkedAt: Type.String(),
      durationMs: Type.Number(),
      secure: Type.Boolean(),
      provider: Type.String({
        description: 'Gluetun\'s provider id, e.g. "mullvad" or "private internet access".',
      }),
      protocol: Type.String({
        description: 'Gluetun\'s transport, e.g. "wireguard" or "openvpn".',
      }),
      exit: ref(VpnExit),
      checks: Type.Array(ref(VpnCheck)),
      coverage: Type.Array(ref(VpnCoverageEntry)),
      dnsNameservers: Type.Array(Type.String()),
      firewallException: Type.Optional(Type.String()),
    },
    { description: "Result of a live VPN leak test." },
  ),
);
export type VpnStatusResponse = Static<typeof VpnStatusResponse>;
