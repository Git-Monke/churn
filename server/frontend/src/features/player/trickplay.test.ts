import { describe, expect, it } from "vitest";

import {
  locateTrickplayThumbnail,
  trickplayTileUrl,
} from "@/features/player/trickplay";

const trickplay = {
  width: 320,
  height: 180,
  tileWidth: 5,
  tileHeight: 4,
  intervalMs: 10_000,
  thumbnailCount: 100,
};

describe("locateTrickplayThumbnail", () => {
  it("maps seconds to the sprite sheet tile", () => {
    expect(locateTrickplayThumbnail(trickplay, 0)).toEqual({
      tileIndex: 0,
      column: 0,
      row: 0,
    });
    expect(locateTrickplayThumbnail(trickplay, 9.9)).toEqual({
      tileIndex: 0,
      column: 0,
      row: 0,
    });
    expect(locateTrickplayThumbnail(trickplay, 10)).toEqual({
      tileIndex: 0,
      column: 1,
      row: 0,
    });
    expect(locateTrickplayThumbnail(trickplay, 50)).toEqual({
      tileIndex: 0,
      column: 0,
      row: 1,
    });
    expect(locateTrickplayThumbnail(trickplay, 190)).toEqual({
      tileIndex: 0,
      column: 4,
      row: 3,
    });
    expect(locateTrickplayThumbnail(trickplay, 200)).toEqual({
      tileIndex: 1,
      column: 0,
      row: 0,
    });
    expect(locateTrickplayThumbnail(trickplay, 100_000)).toEqual({
      tileIndex: 4,
      column: 4,
      row: 3,
    });
  });

  it("treats negative and non-finite seconds as zero", () => {
    expect(locateTrickplayThumbnail(trickplay, -5)).toEqual({
      tileIndex: 0,
      column: 0,
      row: 0,
    });
    expect(locateTrickplayThumbnail(trickplay, Number.NaN)).toEqual({
      tileIndex: 0,
      column: 0,
      row: 0,
    });
  });
});

describe("trickplayTileUrl", () => {
  it("encodes the item and media source ids", () => {
    expect(trickplayTileUrl("item 1", "source/1", 320, 2)).toBe(
      "/api/playback/items/item%201/trickplay/320/2?mediaSourceId=source%2F1",
    );
  });

  it("omits the query when there is no media source id", () => {
    expect(trickplayTileUrl("item-1", undefined, 320, 2)).toBe(
      "/api/playback/items/item-1/trickplay/320/2",
    );
  });
});
