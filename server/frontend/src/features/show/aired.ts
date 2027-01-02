import type { ShowEpisode } from "@/api/types";

/** How many have aired. One without a date counts, as old shows often lack them. */
export function airedCount(episodes: Pick<ShowEpisode, "airDate">[], now = Date.now()): number {
  return episodes.filter((episode) => !(Date.parse(episode.airDate ?? "") > now)).length;
}
