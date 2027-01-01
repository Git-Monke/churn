import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";
import { Type, type Static } from "typebox";

import { expireSession, requireAuth } from "../auth.js";
import type { AppConfig } from "../config.js";
import { ApiError, isUnauthorized, UpstreamError } from "../errors.js";
import { refreshJellyfinLibrary } from "../library-scan.js";
import type { MediaAttributionStore } from "../media-attribution.js";
import type { ReleaseSearchService } from "../release-search.js";
import {
  buildContinueWatching,
  continueWatchingResponse,
  NEXT_UP_FETCH_LIMIT,
  PLAYED_FETCH_LIMIT,
  RESUME_FETCH_LIMIT,
} from "../resume.js";
import { ImageQuery, loadLibraryImage, sendImage } from "../image-loader.js";
import type { ImageCache } from "../image-cache.js";
import {
  ErrorResponse,
  fileContent,
  JellyfinIdParam,
  ref,
} from "../schemas/common.js";
import {
  CancelJellyfinItemResponse,
  CancelLibraryItemResponse,
  ContinueWatchingResponse,
  LibraryResponse,
  type LibraryItem,
  type LibraryState,
} from "../schemas/library.js";
import {
  createJellyfinClient,
  mapJellyfinItem,
  type JellyfinItem,
} from "../upstream/jellyfin.js";
import {
  cancelRequestedTitle,
  deleteJellyfinTitle,
  findArrTitleMatch,
  removeQbittorrentForTitle,
} from "./requested.js";

const ItemParams = Type.Object({ itemId: JellyfinIdParam });

export function registerLibraryRoutes(
  app: FastifyInstance,
  config: AppConfig,
  releaseSearch: ReleaseSearchService,
  mediaAttribution: MediaAttributionStore,
  imageCache: ImageCache,
): void {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get("/api/library", {
    schema: {
      operationId: "getLibrary",
      tags: ["library"],
      summary: "List the library",
      response: {
        200: ref(LibraryResponse),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const auth = requireAuth(request);
    const service = config.services.jellyfin;
    const client = createJellyfinClient(service, config.requestTimeoutMs, auth.accessToken, {
      deviceId: auth.deviceId,
    });

    let publicInfo;
    try {
      publicInfo = await client.getPublicInfo();
    } catch (error) {
      return emptyLibrary(libraryStateForError(error), errorMessage(error));
    }

    if (publicInfo.StartupWizardCompleted === false) {
      return emptyLibrary("setup_required", "Finish Jellyfin first-run setup to build the library");
    }

    if (!service.apiKey) {
      return emptyLibrary("unconfigured", "Set JELLYFIN_API_KEY in server/.env to load the library");
    }

    try {
      const upstreamItems = await client.listLibrary(auth.user.id);
      const items = upstreamItems
        .map(mapJellyfinItem)
        .filter((item): item is LibraryItem => item !== null)
        .map((item) => attachMediaAttribution(item, mediaAttribution));
      const response: LibraryResponse = {
        source: "jellyfin",
        state: "ok",
        items,
        total: items.length,
      };
      return response;
    } catch (error) {
      if (isUnauthorized(error)) {
        expireSession(request);
        throw new ApiError(
          401,
          "session_expired",
          "Your Jellyfin session expired. Sign in again.",
        );
      }
      if (error instanceof UpstreamError) {
        return emptyLibrary(libraryStateForError(error), error.message);
      }
      throw error;
    }
  });

  /**
   * Continue watching: Jellyfin's own per-user resume list merged with its Next
   * Up list, so finishing an episode offers the next one. The user's token is
   * forwarded, so each profile sees its own progress and nothing is persisted
   * in Churn.
   */
  api.get("/api/library/resume", {
    schema: {
      operationId: "getContinueWatching",
      tags: ["library"],
      summary: "List what to continue watching",
      response: {
        200: ref(ContinueWatchingResponse),
        default: ref(ErrorResponse),
      },
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const auth = requireAuth(request);
    const service = config.services.jellyfin;
    if (!service.apiKey) {
      return continueWatchingResponse(
        "unconfigured",
        [],
        "Set JELLYFIN_API_KEY in server/.env to load continue watching",
      );
    }
    const client = createJellyfinClient(service, config.requestTimeoutMs, auth.accessToken, {
      deviceId: auth.deviceId,
    });

    try {
      // The resume list is the row's backbone; the two lookups that add a
      // next-up card are best effort, so a slow or failing Next Up never hides
      // the cards that already work today.
      const resume = client.listResumeItems(auth.user.id, RESUME_FETCH_LIMIT);
      const nextUp = client.listNextUpItems(auth.user.id, NEXT_UP_FETCH_LIMIT).catch(() => []);
      const played = client.listPlayedEpisodes(auth.user.id, PLAYED_FETCH_LIMIT).catch(() => []);
      const [resumeItems, nextUpItems, playedItems] = await Promise.all([resume, nextUp, played]);
      return continueWatchingResponse(
        "ok",
        buildContinueWatching({ resume: resumeItems, nextUp: nextUpItems, played: playedItems }),
      );
    } catch (error) {
      if (isUnauthorized(error)) {
        expireSession(request);
        throw new ApiError(
          401,
          "session_expired",
          "Your Jellyfin session expired. Sign in again.",
        );
      }
      if (error instanceof UpstreamError) {
        return continueWatchingResponse(libraryStateForError(error), [], error.message);
      }
      throw error;
    }
  });

  api.delete(
    "/api/library/jellyfin/:itemId",
    {
      schema: {
        operationId: "deleteLibraryItem",
        tags: ["library"],
        summary: "Delete a movie or show and its files",
        params: ItemParams,
        response: {
          200: Type.Union([ref(CancelLibraryItemResponse), ref(CancelJellyfinItemResponse)], {
            description: "Removed from Sonarr or Radarr when one of them tracks it, else from Jellyfin.",
          }),
          default: ref(ErrorResponse),
        },
      },
    },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const auth = requireAuth(request);
      const itemId = request.params.itemId;
      const service = config.services.jellyfin;
      if (!service.apiKey) {
        throw new ApiError(503, "jellyfin_unconfigured", "Set JELLYFIN_API_KEY in server/.env");
      }

      const client = createJellyfinClient(service, config.requestTimeoutMs);
      let item: JellyfinItem;
      try {
        // Jellyfin 10.11 rejects an API-key-only item lookup with HTTP 400.
        item = await client.getItem(itemId, auth.user.id);
      } catch (error) {
        if (error instanceof UpstreamError && error.status === 404) {
          throw new ApiError(404, "not_found", "Title was not found in Jellyfin");
        }
        throw error;
      }
      if (item.Type !== "Movie" && item.Type !== "Series") {
        throw new ApiError(400, "invalid_item_type", "Only movies and series can be removed");
      }
      const title = item.Name?.trim();
      if (!title) {
        throw new ApiError(400, "invalid_item", "Jellyfin item has no title");
      }
      const kind = item.Type === "Movie" ? "movie" : "series";
      const providerIds = {
        tmdbId: parseProviderId(item.ProviderIds?.Tmdb),
        tvdbId: parseProviderId(item.ProviderIds?.Tvdb),
      };

      // Preserve Sonarr/Radarr ownership when the local catalog key differed.
      const arrMatch = await findArrTitleMatch(
        config,
        kind,
        title,
        item.ProductionYear,
        providerIds,
      );
      if (arrMatch) {
        return cancelRequestedTitle(
          config,
          arrMatch.service,
          arrMatch.arrId,
          releaseSearch,
          mediaAttribution,
        );
      }

      // Remove torrents before deleting Jellyfin files so qBittorrent releases
      // its open handles first (unlinked open files on FUSE/NTFS become
      // .fuse_hidden entries and make folder deletion fail).
      await removeQbittorrentForTitle(config, kind, title, item.ProductionYear);
      let failure: unknown;
      try {
        await deleteJellyfinTitle(
          config,
          kind,
          title,
          item.ProductionYear,
          providerIds,
          itemId,
        );
      } catch (error) {
        // Already gone is what was asked for.
        if (!(error instanceof UpstreamError && error.status === 404)) failure = error;
      }
      try {
        await refreshJellyfinLibrary(config);
      } catch {
        // Jellyfin will notice missing files on its next scheduled scan.
      }
      // Jellyfin is all that holds this title, so if it refused, the title may
      // still be there: say so, and keep who added it for the next try.
      if (failure !== undefined) throw failure;
      await mediaAttribution.remove({
        kind,
        tmdbId: providerIds.tmdbId,
        tvdbId: providerIds.tvdbId,
      });

      const response: CancelJellyfinItemResponse = {
        status: "cancelled",
        service: "jellyfin",
        kind,
        id: itemId,
      };
      return response;
    },
  );

  app.get<{ Params: Static<typeof ItemParams>; Querystring: Static<typeof ImageQuery> }>(
    "/api/library/images/:itemId",
    {
      schema: {
        operationId: "getLibraryImage",
        tags: ["library"],
        summary: "Get a poster, still or backdrop",
        params: ItemParams,
        querystring: ImageQuery,
        response: {
          200: fileContent("image/*", "The image."),
          304: { description: "Not modified." },
          default: ref(ErrorResponse),
        },
      },
    },
    async (request, reply) => {
      const image = await loadLibraryImage(
        config,
        imageCache,
        request.params.itemId,
        request.query,
        request,
      );
      return sendImage(request, reply, image);
    },
  );
}

function attachMediaAttribution(
  item: LibraryItem,
  mediaAttribution: MediaAttributionStore,
): LibraryItem {
  const addedBy = mediaAttribution.get({
    kind: item.type === "Movie" ? "movie" : "series",
    tmdbId: item.tmdbId,
    tvdbId: item.tvdbId,
  });
  return addedBy ? { ...item, addedBy } : item;
}

function parseProviderId(value: string | undefined): number | undefined {
  if (!value || !/^\d{1,12}$/.test(value)) {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function emptyLibrary(state: LibraryState, detail: string): LibraryResponse {
  return {
    source: "jellyfin",
    state,
    items: [],
    total: 0,
    detail,
  };
}

function libraryStateForError(error: unknown): LibraryState {
  if (isUnauthorized(error)) {
    return "unauthorized";
  }
  return "unreachable";
}

function errorMessage(error: unknown): string {
  return error instanceof UpstreamError ? error.message : "Jellyfin is unreachable";
}
