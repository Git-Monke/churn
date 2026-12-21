/** The API's types. Each is derived from the schema of the same name. */
export type * from "./schemas/activity.js";
export type * from "./schemas/auth.js";
export type * from "./schemas/common.js";
export type * from "./schemas/disk-share.js";
export type * from "./schemas/indexers.js";
export type * from "./schemas/library.js";
export type * from "./schemas/movies.js";
export type * from "./schemas/passkeys.js";
export type * from "./schemas/playback.js";
export type * from "./schemas/releases.js";
export type * from "./schemas/requests.js";
export type * from "./schemas/search.js";
export type * from "./schemas/shows.js";
export type * from "./schemas/system.js";

export type RequestMonitor = "all" | "firstSeason" | "future" | "none";

export type * from "./schemas/pairing.js";
