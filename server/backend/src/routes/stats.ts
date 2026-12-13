import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";

import type { AppConfig } from "../config.js";
import { UpstreamError } from "../errors.js";
import { ErrorResponse, ref } from "../schemas/common.js";
import { StatsResponse, type StatsSource, type StatsSourceError } from "../schemas/system.js";
import { aggregateStats, loadDiskSource, rankStorage, rankTorrents } from "../stats.js";
import { createQbittorrentClient } from "../upstream/qbittorrent.js";
import { createArrClient } from "../upstream/servarr.js";

export function registerStatsRoutes(app: FastifyInstance, config: AppConfig): void {
  app.withTypeProvider<TypeBoxTypeProvider>().get("/api/stats", {
    schema: {
      operationId: "getStats",
      tags: ["system"],
      summary: "Get transfer, disk and storage statistics",
      response: { 200: ref(StatsResponse), default: ref(ErrorResponse) },
    },
  }, async (_request, reply) => {
    reply.header("cache-control", "no-store");
    const checkedAt = new Date().toISOString();

    // qBittorrent supplies the all-time totals and per-torrent transfer;
    // Sonarr/Radarr supply capacity, free space and per-title storage. Let any
    // source fail without blanking the whole stats page.
    const qbittorrent = createQbittorrentClient(
      config.qbittorrent,
      config.requestTimeoutMs,
    );
    const sonarr = createArrClient(
      "sonarr",
      config.services.sonarr,
      config.requestTimeoutMs,
    );
    const radarr = createArrClient(
      "radarr",
      config.services.radarr,
      config.requestTimeoutMs,
    );
    const [qbittorrentResult, torrentsResult, diskResult, seriesResult, moviesResult] =
      await Promise.allSettled([
        qbittorrent.getMainData(),
        qbittorrent.getTorrents(),
        loadDiskSource(config),
        sonarr.listSeries(),
        radarr.listMovies(),
      ]);

    const errors: StatsSourceError[] = [];
    const mainData =
      qbittorrentResult.status === "fulfilled" ? qbittorrentResult.value : undefined;
    if (qbittorrentResult.status === "rejected") {
      errors.push({
        source: "qbittorrent",
        message: sourceErrorMessage("qbittorrent", qbittorrentResult.reason),
      });
    }

    const torrents =
      torrentsResult.status === "fulfilled" ? torrentsResult.value : undefined;
    if (torrentsResult.status === "rejected") {
      errors.push({
        source: "qbittorrent",
        message: sourceErrorMessage("qbittorrent", torrentsResult.reason),
      });
    }

    const diskData = diskResult.status === "fulfilled" ? diskResult.value : undefined;
    if (diskResult.status === "rejected") {
      errors.push({
        source: "disk",
        message: sourceErrorMessage("disk", diskResult.reason),
      });
    }

    const series = seriesResult.status === "fulfilled" ? seriesResult.value : undefined;
    if (seriesResult.status === "rejected") {
      errors.push({
        source: "library",
        message: sourceErrorMessage("library", seriesResult.reason),
      });
    }

    const movies = moviesResult.status === "fulfilled" ? moviesResult.value : undefined;
    if (moviesResult.status === "rejected") {
      errors.push({
        source: "library",
        message: sourceErrorMessage("library", moviesResult.reason),
      });
    }

    const aggregate = aggregateStats({
      mainData,
      diskSpace: diskData?.diskSpace,
      rootFolders: diskData?.rootFolders,
    });
    if (mainData !== undefined && aggregate.qbittorrent === undefined) {
      errors.push({
        source: "qbittorrent",
        message: "qBittorrent did not report all-time transfer totals",
      });
    }
    if (diskData !== undefined && aggregate.disk === undefined) {
      errors.push({ source: "disk", message: "No disk capacity was reported" });
    }

    const library = { series, movies };
    const uniqueErrors = [
      ...new Map(errors.map((error) => [`${error.source}:${error.message}`, error])).values(),
    ];
    const response: StatsResponse = {
      checkedAt,
      ...aggregate,
      ...(torrents !== undefined
        ? {
            topDownloads: rankTorrents(torrents, "downloaded", library),
            topUploads: rankTorrents(torrents, "uploaded", library),
          }
        : {}),
      ...(series !== undefined || movies !== undefined
        ? { topStorage: rankStorage(library) }
        : {}),
      errors: uniqueErrors,
    };
    return response;
  });
}

function sourceErrorMessage(source: StatsSource, error: unknown): string {
  if (error instanceof UpstreamError) {
    return error.message;
  }
  if (source === "qbittorrent") {
    return "Could not read qBittorrent stats";
  }
  if (source === "library") {
    return "Could not read media sizes from Sonarr or Radarr";
  }
  return "Could not read disk space from Sonarr or Radarr";
}
