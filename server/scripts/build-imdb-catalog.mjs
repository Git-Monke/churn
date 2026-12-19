import { mkdir, writeFile } from "node:fs/promises";
import { createGunzip } from "node:zlib";
import { Readable } from "node:stream";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import path from "node:path";

const CATALOG_MIN_VOTES = 100;
const PRIOR_MIN_VOTES = 10_000;
const BASE_URL = "https://datasets.imdbws.com/";

async function* datasetLines(name) {
  const response = await fetch(new URL(name, BASE_URL));
  if (!response.ok || !response.body) {
    throw new Error(`failed to fetch ${name}: ${response.status} ${response.statusText}`);
  }
  const lines = createInterface({
    input: Readable.fromWeb(response.body).pipe(createGunzip()),
    crlfDelay: Infinity,
  });
  let first = true;
  for await (const line of lines) {
    if (first) {
      first = false;
      continue;
    }
    if (line.length > 0) {
      yield line;
    }
  }
}

async function loadRatings() {
  const ratings = new Map();
  for await (const line of datasetLines("title.ratings.tsv.gz")) {
    const [tconst, averageRating, numVotes] = line.split("\t");
    const votes = Number(numVotes);
    const rating = Number(averageRating);
    if (tconst && Number.isFinite(rating) && votes >= CATALOG_MIN_VOTES) {
      ratings.set(tconst, { rating, votes });
    }
  }
  return ratings;
}

async function loadCandidates() {
  const ratings = await loadRatings();
  const candidates = [];
  for await (const line of datasetLines("title.basics.tsv.gz")) {
    const [
      tconst,
      titleType,
      primaryTitle,
      _originalTitle,
      isAdult,
      startYear,
      _endYear,
      _runtimeMinutes,
      genresRaw,
    ] = line.split("\t");
    if (!tconst || titleType === undefined || isAdult !== "0") {
      continue;
    }
    const kind =
      titleType === "movie"
        ? "movie"
        : titleType === "tvSeries" || titleType === "tvMiniSeries"
          ? "series"
          : undefined;
    if (!kind) {
      continue;
    }
    const year = Number.parseInt(startYear ?? "", 10);
    if (!Number.isInteger(year)) {
      continue;
    }
    const rating = ratings.get(tconst);
    if (!rating) {
      continue;
    }
    const genres =
      genresRaw && genresRaw !== "\\N"
        ? genresRaw.split(",").filter(Boolean)
        : [];
    candidates.push({
      tconst,
      kind,
      title: primaryTitle ?? "",
      year,
      rating: rating.rating,
      votes: rating.votes,
      genres,
    });
  }
  return candidates;
}

const candidates = await loadCandidates();
const priorCandidates = candidates.filter((candidate) => candidate.votes > PRIOR_MIN_VOTES);
const priorMean =
  priorCandidates.reduce((sum, candidate) => sum + candidate.rating, 0) /
  priorCandidates.length;
const votesSorted = priorCandidates.map((candidate) => candidate.votes).sort((a, b) => a - b);
const middle = Math.floor(votesSorted.length / 2);
const priorVotes =
  votesSorted.length % 2 === 1
    ? votesSorted[middle]
    : (votesSorted[middle - 1] + votesSorted[middle]) / 2;

const catalog = candidates
  .map((candidate) => ({
    ...candidate,
    score:
      (candidate.votes * candidate.rating + priorVotes * priorMean) /
      (candidate.votes + priorVotes),
  }))
  .sort(
    (left, right) =>
      right.score - left.score ||
      right.votes - left.votes ||
      left.title.localeCompare(right.title),
  )
  .map(({ score, ...candidate }) => ({
    ...candidate,
    rating: Number(score.toFixed(3)),
  }));
console.log(
  `prior: mean rating ${priorMean.toFixed(3)}, m=${priorVotes} votes (median of ${priorCandidates.length} candidates)`,
);

const outputPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  ".churn-cache",
  "imdb",
  "top.json",
);
await mkdir(path.dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(catalog)}\n`, "utf8");
console.log(`wrote ${path.resolve(outputPath)} (${catalog.length} titles)`);
