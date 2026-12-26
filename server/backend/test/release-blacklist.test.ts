import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  blockedReleaseMessage,
  createReleaseBlacklistStore,
  RELEASE_BLACKLIST_FILENAME,
} from "../src/release-blacklist.js";

let root: string;

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("release blacklist", () => {
  it("persists rejected releases and matches them by hash or long title", async () => {
    root = await mkdtemp(path.join(tmpdir(), "churn-blacklist-"));
    const first = createReleaseBlacklistStore({ stateDir: root });
    const entry = await first.record({
      hash: "ABC123",
      name: "Dune.2021.2160p.WEB-DL.exe-release",
      executable: "Dune.2021.2160p.WEB-DL.exe-release/setup.exe",
    });

    expect(entry.infoHash).toBe("abc123");
    expect(entry.title).toBe("Dune.2021.2160p.WEB-DL.exe-release");
    expect(entry.executable).toBe(
      "Dune.2021.2160p.WEB-DL.exe-release/setup.exe",
    );
    expect(blockedReleaseMessage(entry)).toContain("setup.exe");
    expect(blockedReleaseMessage(entry)).toContain("malware");

    // Duplicate reports of the same torrent reuse the first entry.
    const duplicate = await first.record({
      hash: "abc123",
      name: "Dune.2021.2160p.WEB-DL.exe-release",
      executable: "other.exe",
    });
    expect(duplicate.executable).toBe(entry.executable);
    expect(first.list()).toHaveLength(1);

    const file = path.join(root, RELEASE_BLACKLIST_FILENAME);
    const mode = (await stat(file)).mode & 0o777;
    expect(mode).toBe(0o600);
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
      version: 1,
      entries: [entry],
    });

    const reloaded = createReleaseBlacklistStore({ stateDir: root });
    expect(reloaded.find({ infoHash: "urn:btih:abc123" })?.title).toBe(entry.title);
    expect(reloaded.find({ title: "dune 2021 2160p web dl exe release" })?.infoHash).toBe(
      "abc123",
    );
    // Short titles are too ambiguous to match by name alone.
    expect(reloaded.find({ title: "dune" })).toBeUndefined();
  });
});
