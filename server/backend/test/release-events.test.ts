import { describe, expect, it } from "vitest";

import { createReleaseEventStore } from "../src/release-events.js";

describe("release event store", () => {
  it("returns blocked downloads only for the matching owner tag", () => {
    const store = createReleaseEventStore();
    store.recordBlocked({
      name: "Alice.Movie.2021.1080p",
      executable: "setup.exe",
      ownerTag: "churn-user-aaaaaaaaaaaaaaaa",
    });
    store.recordBlocked({
      name: "Bob.Movie.2021.1080p",
      executable: "install.exe",
      ownerTag: "churn-user-bbbbbbbbbbbbbbbb",
    });

    const alice = store.listBlocked(5, "churn-user-aaaaaaaaaaaaaaaa");
    expect(alice.map((event) => event.name)).toEqual(["Alice.Movie.2021.1080p"]);
    expect(alice[0]).not.toHaveProperty("ownerTag");
  });
});
