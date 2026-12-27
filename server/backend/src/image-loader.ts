import { createHash } from "node:crypto";

import type { FastifyReply, FastifyRequest } from "fastify";
import { Type, type Static } from "typebox";

import { expireSession, requireAuth } from "./auth.js";
import type { AppConfig } from "./config.js";
import { ApiError, isUnauthorized, UpstreamError } from "./errors.js";
import type { CachedImage, ImageCache } from "./image-cache.js";
import { stringEnum } from "./schemas/common.js";
import { isAllowedArtworkUrl } from "./search.js";
import { createJellyfinClient, type JellyfinImageQuery } from "./upstream/jellyfin.js";
import { createArrClient, type ArrServiceId } from "./upstream/servarr.js";

export const ImageSize = Type.String({ pattern: "^[0-9]{1,4}$", description: "Pixels, 1–2000." });

export const ImageQuery = Type.Object({
  type: Type.Optional(stringEnum(["Primary", "Backdrop"])),
  tag: Type.Optional(
    Type.String({ pattern: "^[A-Za-z0-9._~-]{1,128}$", description: "Jellyfin image tag." }),
  ),
  maxWidth: Type.Optional(ImageSize),
  maxHeight: Type.Optional(ImageSize),
});

export const SearchImageQuery = Type.Object({
  url: Type.String({ description: "Artwork address on a host churn allows." }),
  maxWidth: Type.Optional(ImageSize),
});

export type ImageQueryInput = Static<typeof ImageQuery>;

export function parseImageQuery(query: ImageQueryInput): JellyfinImageQuery {
  return {
    type: query.type,
    tag: query.tag,
    maxWidth: parseImageSize(query.maxWidth, "maxWidth"),
    maxHeight: parseImageSize(query.maxHeight, "maxHeight"),
  };
}

export function parseImageSize(value: string | undefined, name: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const size = Number(value);
  if (!Number.isInteger(size) || size < 1 || size > 2000) {
    throw new ApiError(400, "invalid_request", `${name} must be between 1 and 2000`);
  }
  return size;
}

export function parseImageService(value: string): ArrServiceId {
  if (value !== "sonarr" && value !== "radarr") {
    throw new ApiError(404, "unknown_service", "Image service must be sonarr or radarr");
  }
  return value;
}

export function parseImageUrl(value: string): string {
  if (!isAllowedArtworkUrl(value)) {
    throw new ApiError(400, "invalid_url", "Invalid image URL");
  }
  return value;
}

/** TMDB serves sized posters natively; other CDNs are fetched as published. */
export function sizedArtworkUrl(value: string, maxWidth: number | undefined): string {
  if (maxWidth === undefined) {
    return value;
  }
  const parsed = new URL(value);
  if (parsed.hostname !== "image.tmdb.org") {
    return value;
  }
  const match = /^\/t\/p\/(?:w\d+|original)\/(.+)$/.exec(parsed.pathname);
  if (!match) {
    return value;
  }
  const sizes = [185, 342, 500, 780];
  const size = sizes.find((candidate) => candidate >= maxWidth);
  parsed.pathname = `/t/p/${size ? `w${size}` : "original"}/${match[1]}`;
  return parsed.toString();
}

export async function loadLibraryImage(
  config: AppConfig,
  imageCache: ImageCache,
  itemId: string,
  rawQuery: ImageQueryInput,
  request: FastifyRequest,
): Promise<CachedImage> {
  const auth = requireAuth(request);
  const query = parseImageQuery(rawQuery);
  const service = config.services.jellyfin;
  if (!service.apiKey) {
    throw new ApiError(503, "jellyfin_unconfigured", "Set JELLYFIN_API_KEY in server/.env");
  }

  const key = [
    "jellyfin",
    itemId,
    query.type ?? "Primary",
    query.tag ?? "",
    query.maxWidth ?? "",
    query.maxHeight ?? "",
  ].join("|");

  try {
    const image = await imageCache.getOrLoad(key, () => {
      const client = createJellyfinClient(service, config.requestTimeoutMs, auth.accessToken, {
        deviceId: auth.deviceId,
      });
      return client.getItemImage(itemId, query);
    });
    if (!image) {
      throw new ApiError(404, "image_not_found", "Image not found");
    }
    return image;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    if (isUnauthorized(error)) {
      expireSession(request);
      throw new ApiError(
        401,
        "session_expired",
        "Your Jellyfin session expired. Sign in again.",
      );
    }
    if (error instanceof UpstreamError) {
      if (error.status === 404) {
        throw new ApiError(404, "image_not_found", "Image not found");
      }
      throw new ApiError(502, "jellyfin_image_failed", error.message);
    }
    throw error;
  }
}

export async function loadSearchImage(
  config: AppConfig,
  imageCache: ImageCache,
  serviceName: string,
  rawUrl: string,
  rawMaxWidth?: string,
): Promise<CachedImage> {
  const service = parseImageService(serviceName);
  const url = parseImageUrl(rawUrl);
  const maxWidth = parseImageSize(rawMaxWidth, "maxWidth");
  const effectiveUrl = sizedArtworkUrl(url, maxWidth);

  try {
    const image = await imageCache.getOrLoad(`remote|${effectiveUrl}`, () =>
      createArrClient(service, config.services[service], config.requestTimeoutMs)
        .getRemoteImage(effectiveUrl),
    );
    if (!image) {
      throw new ApiError(404, "image_not_found", "Image not found");
    }
    return image;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    if (error instanceof UpstreamError) {
      if (error.status === 404) {
        throw new ApiError(404, "image_not_found", "Image not found");
      }
      throw new ApiError(502, `${service}_image_failed`, error.message);
    }
    throw error;
  }
}

export function sendImage(
  request: FastifyRequest,
  reply: FastifyReply,
  image: CachedImage,
): FastifyReply {
  const etag = `"${createHash("sha256").update(image.body).digest("hex").slice(0, 32)}"`;
  reply.header("cache-control", "public, max-age=86400").header("etag", etag);
  const ifNoneMatch = request.headers["if-none-match"];
  if (
    typeof ifNoneMatch === "string" &&
    ifNoneMatch
      .split(",")
      .map((part) => part.trim().replace(/^W\//, ""))
      .includes(etag)
  ) {
    return reply.code(304).send();
  }
  return reply.type(image.contentType).send(image.body);
}
