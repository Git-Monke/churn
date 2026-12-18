import type { PlaybackItem } from "@/api/types";

export type TrickplayMetadata = NonNullable<PlaybackItem["trickplay"]>;

export function locateTrickplayThumbnail(
  trickplay: TrickplayMetadata,
  seconds: number,
): { tileIndex: number; column: number; row: number } {
  const safeSeconds = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const thumbnailIndex = Math.min(
    trickplay.thumbnailCount - 1,
    Math.max(0, Math.floor((safeSeconds * 1000) / trickplay.intervalMs)),
  );
  const perSheet = trickplay.tileWidth * trickplay.tileHeight;
  const tileIndex = Math.floor(thumbnailIndex / perSheet);
  const inSheet = thumbnailIndex % perSheet;
  return {
    tileIndex,
    column: inSheet % trickplay.tileWidth,
    row: Math.floor(inSheet / trickplay.tileWidth),
  };
}

export function trickplayTileUrl(
  itemId: string,
  mediaSourceId: string | undefined,
  width: number,
  tileIndex: number,
): string {
  const path = `/api/playback/items/${encodeURIComponent(itemId)}/trickplay/${width}/${tileIndex}`;
  return mediaSourceId
    ? `${path}?mediaSourceId=${encodeURIComponent(mediaSourceId)}`
    : path;
}
