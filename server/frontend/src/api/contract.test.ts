import { readFileSync } from "node:fs";

import openapiTS, { astToString } from "openapi-typescript";
import { describe, expect, it } from "vitest";

describe("generated API types", () => {
  it("are up to date; run `npm run openapi` in server/ if this fails", async () => {
    const expected = astToString(await openapiTS(new URL("../../../openapi.json", import.meta.url)));
    const committed = readFileSync(new URL("./generated/openapi.ts", import.meta.url), "utf8");
    // The CLI adds a banner; compare the generated declarations only.
    expect(committed.endsWith(expected)).toBe(true);
  }, 30_000);
});
