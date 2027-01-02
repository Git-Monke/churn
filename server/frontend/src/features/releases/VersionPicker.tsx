import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  DownloadIcon,
  Loader2Icon,
  RefreshCwIcon,
  RotateCwIcon,
} from "lucide-react";

import type {
  ReleaseIndexerProgress,
  ReleaseSearchProgress,
  ShowRelease,
} from "@/api/types";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { TitlePrimaryAction, type TitleAction } from "@/features/title/TitlePrimaryAction";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { shareShortfall } from "@/features/disk-share/share-fit";
import { SuggestedDeletes } from "@/features/disk-share/SuggestedDeletes";
import { useDiskShareSummary } from "@/features/disk-share/use-disk-share";
import { releaseAvailability } from "@/features/releases/availability";
import { defaultTier, RELEASE_TIER_META } from "@/features/releases/release-tiers";
import {
  orderReleases,
  RELEASE_SORT_OPTIONS,
  type ReleaseSort,
} from "@/features/releases/release-sort";
import {
  useReleaseSearch,
  type ReleaseSearchTarget,
} from "@/features/releases/use-release-search";
import {
  formatBytes,
  formatRelativeAge,
  formatReleaseAge,
} from "@/lib/format";
import { isFireTvDisplay } from "@/lib/fire-tv";
import { cn } from "@/lib/utils";

const MOVIE_SUBTITLE =
  "We picked the most reliable one for each quality. It'll be ready to watch once it downloads.";

/** Alternatives are paginated; the first page renders without extra clicks. */
const ALTERNATIVE_PAGE_SIZE = 20;

export interface VersionPickerProps {
  /** Which search the picker runs: a movie, or a season. */
  scope: "movie" | "season";
  movieId?: number;
  seriesId?: number;
  seasonNumber?: number;
  /** Narrow a season search to one episode. */
  episodeNumber?: number;
  /** Episodes of the season that have aired, so a batch must cover them all. */
  episodeCount?: number;
  title?: ReactNode;
  subtitle?: ReactNode;
  /** `Download`, or `Download season` for a season pack. */
  primaryLabel?: string;
  /** Slot after the alternatives toggle (e.g. "Pick episodes one at a time"). */
  footerExtra?: ReactNode;
  /** Renders the "Close" button; used when the picker was opened on demand. */
  onClose?: () => void;
  onGrabbed?: () => void;
  /** Live download state; while set, the picker folds into a progress strip. */
  downloadStatus?: Extract<TitleAction, { kind: "downloading" }>;
  /** Opens the cancel confirmation for the in-flight download. */
  onCancelDownload?: () => void;
}

/**
 * The shared quality picker: tier buttons, the best release for the chosen
 * tier, collapsible alternatives and the indexer status popover.
 *
 * It is configured, not forked, so the season picker only changes copy and the
 * search target. Search and grab behaviour comes from `useReleaseSearch`, which
 * the movie, season and per-episode pickers share.
 */
export function VersionPicker(props: VersionPickerProps) {
  const { scope, movieId, seriesId, seasonNumber, episodeNumber, onClose } = props;
  const target = useMemo<ReleaseSearchTarget | undefined>(() => {
    if (scope === "movie") {
      return movieId === undefined ? undefined : { kind: "movie", movieId };
    }
    if (seriesId === undefined || seasonNumber === undefined) {
      return undefined;
    }
    return {
      kind: "series",
      seriesId,
      seasonNumber,
      ...(episodeNumber === undefined ? {} : { episodeNumber }),
    };
  }, [scope, movieId, seriesId, seasonNumber, episodeNumber]);

  if (!target) {
    return null;
  }

  return (
    <VersionPickerCard
      {...props}
      target={target}
      onClose={onClose}
    />
  );
}

function VersionPickerCard({
  target,
  title,
  subtitle,
  primaryLabel = "Download",
  footerExtra,
  onClose,
  onGrabbed,
  episodeCount,
  downloadStatus,
  onCancelDownload,
}: VersionPickerProps & { target: ReleaseSearchTarget }) {
  // A download already running means the body is folded and inert; do not
  // spend an indexer search loading options nobody can see.
  const fireTv = isFireTvDisplay();
  const search = useReleaseSearch(target, { onGrabbed, enabled: downloadStatus === undefined });
  const rawGroups = search.groups;
  // A season search also returns individual episodes for the per-episode
  // pickers; the whole-season picker only offers season packs (often parsed
  // with zero episode numbers) and batches covering every episode that has aired.
  const groups = useMemo(() => {
    if (target.kind !== "series" || target.episodeNumber !== undefined) {
      return rawGroups;
    }
    return rawGroups
      .map((group) => ({
        ...group,
        releases: group.releases.filter(
          (release) =>
            release.mappedEpisodeCount === 0 ||
            (episodeCount !== undefined &&
              episodeCount > 0 &&
              release.mappedEpisodeCount >= episodeCount),
        ),
      }))
      .filter((group) => group.releases.length > 0);
  }, [rawGroups, target, episodeCount]);
  const data = search.data;
  const [selectedTier, setSelectedTier] = useState<number | null>(null);
  const [tierPinned, setTierPinned] = useState(false);
  const [sort, setSort] = useState<ReleaseSort>("direct");
  const [alternativesOpen, setAlternativesOpen] = useState(false);
  const [showAllAlternatives, setShowAllAlternatives] = useState(false);
  const [attemptedReleaseId, setAttemptedReleaseId] = useState<string | null>(null);
  /** Show the versions even though the wanted one does not fit. */
  const [versionsRevealed, setVersionsRevealed] = useState(false);
  const shareSummary = useDiskShareSummary().data;
  const clearGrabErrorRef = useRef<(() => void) | undefined>(undefined);
  clearGrabErrorRef.current = search.clearGrabError;

  useEffect(() => {
    if (downloadStatus) return;
    if (groups.length === 0) {
      setSelectedTier(null);
      setTierPinned(false);
      return;
    }
    setSelectedTier((current) =>
      tierPinned && current !== null && groups.some((group) => group.tier === current)
        ? current
        : defaultTier(groups),
    );
  }, [downloadStatus, groups, tierPinned]);

  // A different tier is a different set of releases, so drop the previous
  // inline failure and collapse the alternatives again.
  useEffect(() => {
    setAlternativesOpen(false);
    setShowAllAlternatives(false);
    setAttemptedReleaseId(null);
    setVersionsRevealed(false);
    clearGrabErrorRef.current?.();
  }, [selectedTier]);

  const selectedGroup = groups.find((group) => group.tier === selectedTier) ?? groups[0];
  const ordered = orderReleases(selectedGroup?.releases ?? [], sort);
  const alternatives = ordered.slice(1);
  const bestRelease = ordered[0];
  // Direct play is rank 0–2; only rank 3 (video) needs the server to transcode.
  const tierCanPlayDirect = (selectedGroup?.releases ?? []).some(
    (release) => (release.playback?.rank ?? 2) < 3,
  );
  const visibleAlternatives = showAllAlternatives
    ? alternatives
    : alternatives.slice(0, ALTERNATIVE_PAGE_SIZE);

  const searching = data?.state === "searching" || data?.refreshing === true;
  const hasResults = groups.length > 0;
  const noResults = !searching && data?.state === "ready" && !hasResults;
  const allFailed = !searching && data?.state === "error" && !hasResults;
  const showSkeleton = (!data || (searching && !hasResults)) && !search.queryError;

  // The version the person last asked for, or the one Download would send.
  const wantedRelease =
    ordered.find((release) => release.id === attemptedReleaseId) ?? bestRelease;
  const collapsed = downloadStatus !== undefined;
  // Derived from the storage reading, so deleting enough closes it by itself.
  const needsSpace =
    !collapsed &&
    !search.grabbing &&
    !versionsRevealed &&
    wantedRelease !== undefined &&
    shareShortfall(shareSummary, wantedRelease.sizeBytes) > 0;

  // A refusal quotes the free space at that moment; deleting makes it wrong.
  useEffect(() => {
    if (needsSpace) {
      clearGrabErrorRef.current?.();
    }
  }, [needsSpace]);

  const download = (release: ShowRelease) => {
    setAttemptedReleaseId(release.id);
    setVersionsRevealed(false);
    // The server would refuse it; asking for it opens the suggested deletes.
    if (shareShortfall(shareSummary, release.sizeBytes) === 0) {
      search.grab(release);
    }
  };
  const grabError = search.grabError;

  return (
    <Card className="min-w-0 gap-0 p-6" data-dpad-version-picker="">
      <div
        className="motion-picker-fold"
        data-collapsed={collapsed ? "true" : "false"}
        aria-hidden={collapsed || undefined}
        inert={collapsed}
      >
        <div className="flex min-h-0 flex-col gap-5.5 overflow-hidden">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              <h2 className="font-heading text-xl font-semibold">
                {title ?? "Pick a version"}
              </h2>
              <p className="max-w-prose text-sm text-muted-foreground">
                {subtitle ?? MOVIE_SUBTITLE}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {onClose ? (
                <Button variant="link" size="sm" onClick={onClose}>
                  Close
                </Button>
              ) : null}
              {!fireTv ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-10 px-3"
                  onClick={search.refresh}
                  disabled={search.refreshing || search.grabbing}
                >
                  <RefreshCwIcon
                    data-icon="inline-start"
                    className={search.refreshing ? "animate-spin" : undefined}
                  />
                  {search.refreshing ? "Searching…" : "Search again"}
                </Button>
              ) : null}
            </div>
          </div>

          {search.queryError ? (
            <PickerMessage
              title="Couldn't load the cached releases."
              detail={search.queryError.message}
              tone="destructive"
            />
          ) : null}

          {showSkeleton ? <BestMatchSkeleton /> : null}

          {noResults ? (
            <PickerMessage
              title={rawGroups.length > 0 ? "No whole-season versions found." : "No versions found."}
              detail={
                rawGroups.length > 0
                  ? "There are versions of single episodes. Pick episodes one at a time instead."
                  : "Sources sometimes miss older or less common titles. Try again later."
              }
            />
          ) : null}

          {allFailed ? (
            <PickerMessage
              title="Couldn't reach any sources."
              detail="Check that the torrent stack and VPN are running."
              tone="destructive"
            />
          ) : null}

          {hasResults ? (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                  <span className="text-xs text-muted-foreground">Quality</span>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">Sort</span>
                    <Select
                      value={sort}
                      onValueChange={(value) => {
                        setSort(value as ReleaseSort);
                        setAttemptedReleaseId(null);
                      }}
                      disabled={search.grabbing}
                    >
                      <SelectTrigger
                        size="sm"
                        className="w-44"
                        aria-label="Sort releases"
                        data-dpad-picker-sort=""
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {RELEASE_SORT_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <ToggleGroup
                  type="single"
                  spacing={2}
                  aria-label="Quality"
                  data-dpad-picker-quality=""
                  disabled={search.grabbing}
                  value={selectedTier === null ? "" : String(selectedTier)}
                  onValueChange={(value) => {
                    if (!value) {
                      return;
                    }
                    setSelectedTier(Number(value));
                    setTierPinned(true);
                  }}
                  className="flex-wrap justify-start gap-2"
                >
                  {groups.map((group) => {
                    const meta = RELEASE_TIER_META.find((entry) => entry.tier === group.tier);
                    const selected = group.tier === selectedTier;
                    return (
                      <ToggleGroupItem
                        key={group.tier}
                        value={String(group.tier)}
                        className={cn(
                          "h-14 min-w-30 flex-col items-start justify-center gap-0 rounded-lg border px-4 text-left whitespace-normal",
                          selected
                            ? "border-primary bg-secondary text-foreground"
                            : "border-secondary bg-transparent text-muted-foreground hover:bg-secondary/60",
                        )}
                      >
                        <span className="text-sm font-medium">{meta?.name ?? "Other"}</span>
                        <span className="text-xs text-muted-foreground">
                          {meta?.hint ?? "Unknown quality"}
                        </span>
                      </ToggleGroupItem>
                    );
                  })}
                </ToggleGroup>
              </div>

              {needsSpace && shareSummary && wantedRelease ? (
                <SuggestedDeletes
                  summary={shareSummary}
                  release={wantedRelease}
                  target={
                    target.kind === "movie"
                      ? { service: "radarr", arrId: target.movieId }
                      : { service: "sonarr", arrId: target.seriesId }
                  }
                  onShowVersions={() => setVersionsRevealed(true)}
                />
              ) : null}

              {bestRelease && !needsSpace ? (
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/45 bg-secondary/60 p-4.5 sm:p-5">
                    <div key={`${selectedGroup?.tier}-${sort}`} className="motion-release-match flex min-w-0 flex-[999_1_360px] flex-col gap-2">
                      <span className="text-xs font-semibold tracking-wide text-primary uppercase">
                        {sort === "seeders" ? "Most seeders" : "Best match"}
                      </span>
                      <ReleaseName release={bestRelease} className="text-base font-medium" />
                      <ReleaseMeta release={bestRelease} />
                      <PlaybackNote
                        release={bestRelease}
                        onSortDirect={
                          sort === "seeders" && tierCanPlayDirect
                            ? () => setSort("direct")
                            : undefined
                        }
                      />
                      {!bestRelease.canGrab && bestRelease.downloadDetail ? (
                        <p className="text-sm text-destructive" role="alert">
                          {bestRelease.downloadDetail}
                        </p>
                      ) : null}
                    </div>
                    <Button
                      className="h-12 w-full px-5 sm:w-52"
                      data-dpad-picker-download=""
                      aria-disabled={!bestRelease.canGrab || search.grabbing}
                      onClick={() => {
                        if (bestRelease.canGrab && !search.grabbing) download(bestRelease);
                      }}
                    >
                      {search.grabbingId === bestRelease.id ? (
                        <Loader2Icon data-icon="inline-start" className="animate-spin" />
                      ) : (
                        <DownloadIcon data-icon="inline-start" />
                      )}
                      {search.grabbingId === bestRelease.id ? "Starting…" : grabError && attemptedReleaseId === bestRelease.id ? "Retry download" : primaryLabel}
                    </Button>
                  </div>
                  {grabError && attemptedReleaseId === bestRelease.id ? (
                    <InlineGrabError message={grabError?.message} />
                  ) : null}
                </div>
              ) : null}

              {needsSpace ? null : (
                <div className="flex items-center gap-4">
                  {alternatives.length === 0 ? (
                    <span className="text-sm text-muted-foreground">
                      No other versions at this quality
                    </span>
                  ) : (
                    <Button
                      variant="link"
                      size="sm"
                      className="h-auto px-0 text-sm underline"
                      data-dpad-picker-alternatives=""
                      aria-expanded={alternativesOpen}
                      aria-controls={alternativesOpen ? "version-picker-alternatives" : undefined}
                      onClick={() => setAlternativesOpen((open) => !open)}
                    >
                      {alternativesOpen
                        ? "Show fewer"
                        : `Show ${alternatives.length} more version${alternatives.length === 1 ? "" : "s"}`}
                    </Button>
                  )}
                </div>
              )}

              {alternativesOpen && !needsSpace && alternatives.length > 0 ? (
                <ul id="version-picker-alternatives" className="motion-alternatives flex flex-col">
                  {visibleAlternatives.map((release) => (
                    <li key={release.id}>
                      <div className="flex flex-col gap-2 border-t border-border py-3.5 sm:flex-row sm:items-center sm:gap-4">
                        <div className="flex min-w-0 flex-col sm:flex-[999_1_320px]">
                          <ReleaseName release={release} className="text-sm font-medium" />
                          <PlaybackNote release={release} warningsOnly className="mt-1" />
                          {!release.canGrab && release.downloadDetail ? (
                            <p className="mt-1 text-sm text-destructive" role="alert">
                              {release.downloadDetail}
                            </p>
                          ) : null}
                        </div>
                        <span className="text-sm text-muted-foreground sm:w-18">
                          {formatBytes(release.sizeBytes)}
                        </span>
                        <AvailabilityLabel
                          release={release}
                          className="text-sm sm:w-56"
                        />
                        <Button
                          variant="outline"
                          className="h-10 shrink-0 sm:ml-auto sm:w-44"
                          data-dpad-picker-alternative=""
                          aria-disabled={!release.canGrab || search.grabbing}
                          onClick={() => {
                            if (release.canGrab && !search.grabbing) download(release);
                          }}
                        >
                          {search.grabbingId === release.id ? (
                            <Loader2Icon data-icon="inline-start" className="animate-spin" />
                          ) : (
                            <DownloadIcon data-icon="inline-start" />
                          )}
                          {search.grabbingId === release.id ? "Starting…" : grabError && attemptedReleaseId === release.id ? "Retry download" : primaryLabel}
                        </Button>
                      </div>
                      {grabError && attemptedReleaseId === release.id ? (
                        <InlineGrabError message={grabError?.message} />
                      ) : null}
                    </li>
                  ))}
                  {!showAllAlternatives && alternatives.length > ALTERNATIVE_PAGE_SIZE ? (
                    <li>
                      <Button
                        variant="link"
                        size="sm"
                        className="w-fit px-0 underline"
                        onClick={() => setShowAllAlternatives(true)}
                      >
                        Show all {alternatives.length}
                      </Button>
                    </li>
                  ) : null}
                </ul>
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4">
              {footerExtra}
            </div>
            <SearchStatus
              progress={data?.progress}
              fetchedAt={data?.fetchedAt}
              searching={searching}
              loaded={data !== undefined}
            />
          </div>
        </div>
      </div>
      {downloadStatus ? (
        <div className="motion-action-swap flex flex-wrap items-center gap-4">
          <div className="min-w-0 flex-[999_1_320px]">
            <TitlePrimaryAction action={downloadStatus} />
          </div>
          {onCancelDownload ? (
            <Button
              variant="outline"
              className="h-10 shrink-0 px-4"
              data-dpad-picker-cancel=""
              onClick={onCancelDownload}
            >
              Cancel download
            </Button>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

function ReleaseName({
  release,
  className,
}: {
  release: ShowRelease;
  className?: string;
}) {
  return (
    <span
      className={cn("block min-w-0 truncate", className)}
      title={release.title}
    >
      {release.title}
    </span>
  );
}

function ReleaseMeta({ release }: { release: ShowRelease }) {
  const source = [release.indexer, release.ageHours !== undefined
    ? formatReleaseAge(release.ageHours)
    : undefined]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
  return (
    <div className="flex flex-wrap items-center gap-x-4.5 gap-y-1 text-sm">
      <span className="text-foreground">{formatBytes(release.sizeBytes)}</span>
      <AvailabilityLabel release={release} />
      {source ? <span className="text-muted-foreground">{source}</span> : null}
    </div>
  );
}

/**
 * What the release name says about playback: the one thing a person choosing
 * between options needs to know but cannot see in the title. The best match
 * shows every state; alternative rows only flag problems, so the list stays
 * scannable.
 */
function PlaybackNote({
  release,
  onSortDirect,
  warningsOnly,
  className,
}: {
  release: ShowRelease;
  /** Switches the picker to direct-play order; omitted when that changes nothing. */
  onSortDirect?: () => void;
  /** Alternative row: skip "plays directly" and "codec unknown". */
  warningsOnly?: boolean;
  className?: string;
}) {
  const { rank = 2, codec, audio } = release.playback ?? {};
  const note =
    codec && rank === 3
      ? {
          Icon: CircleAlertIcon,
          iconClassName: "text-primary",
          textClassName: "text-foreground",
          text: `${codec} video usually needs transcoding`,
        }
      : audio
        ? {
            Icon: CircleAlertIcon,
            iconClassName: "text-muted-foreground",
            textClassName: "text-muted-foreground",
            text: `${audio} audio usually needs converting`,
          }
        : warningsOnly
          ? undefined
          : codec && rank === 0
            ? {
                Icon: CircleCheckIcon,
                iconClassName: "text-emerald-500",
                textClassName: "text-muted-foreground",
                text: `${codec} video plays directly`,
              }
            : rank === 2
              ? {
                  Icon: CircleHelpIcon,
                  iconClassName: "text-muted-foreground",
                  textClassName: "text-muted-foreground",
                  text: "Codec couldn't be determined, transcoding might be necessary",
                }
              : undefined;
  if (!note) {
    return null;
  }
  return (
    <p className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 text-xs", className)}>
      <note.Icon
        aria-hidden="true"
        className={cn("size-3.5 shrink-0", note.iconClassName)}
      />
      <span className={note.textClassName}>{note.text}</span>
      {onSortDirect && rank > 0 ? (
        <Button
          variant="link"
          size="sm"
          className="h-auto px-0 text-xs underline"
          onClick={onSortDirect}
        >
          Sort for direct play
        </Button>
      ) : null}
    </p>
  );
}

function AvailabilityLabel({
  release,
  className,
}: {
  release: ShowRelease;
  className?: string;
}) {
  const availability = releaseAvailability(release.seeders);
  return (
    <span
      className={cn("inline-flex min-w-0 items-center gap-2", className)}
      title={availability.label}
    >
      <span
        aria-hidden="true"
        className={cn("size-2 shrink-0 rounded-full", availability.dotClassName)}
      />
      <span className={cn("min-w-0 truncate", availability.textClassName)}>
        {availability.label}
      </span>
    </span>
  );
}

function PickerMessage({
  title,
  detail,
  tone = "default",
}: {
  title: string;
  detail?: string;
  tone?: "default" | "destructive";
}) {
  return (
    <div className="flex flex-col gap-1 py-2">
      <p
        className={cn(
          "text-base font-medium",
          tone === "destructive" ? "text-destructive" : "text-foreground",
        )}
      >
        {title}
      </p>
      {detail ? (
        <p className="text-sm text-muted-foreground">{detail}</p>
      ) : null}
    </div>
  );
}

function InlineGrabError({ message }: { message: string | undefined }) {
  return (
    <p className="text-sm text-destructive" role="alert">
      {message?.trim() ||
        "Couldn't start that download. Retry here or choose another version."}
    </p>
  );
}

function BestMatchSkeleton() {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-secondary/40 p-4.5 sm:p-5">
      <div className="flex min-w-0 flex-[999_1_360px] flex-col gap-2">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-5 w-3/4 max-w-md" />
        <Skeleton className="h-4 w-2/3 max-w-sm" />
      </div>
      <Skeleton className="h-12 w-full sm:w-52" />
    </div>
  );
}

function SearchStatus({
  progress,
  fetchedAt,
  searching,
  loaded,
}: {
  progress: ReleaseSearchProgress | undefined;
  fetchedAt: string | undefined;
  searching: boolean;
  loaded: boolean;
}) {
  const finished = progress?.finished ?? 0;
  const sourceCount = progress?.total ?? 0;
  const text = !loaded
    ? "Searching…"
    : searching
      ? `Searching… ${finished} of ${sourceCount} sources`
      : `Searched ${finished} of ${sourceCount} sources${
          fetchedAt ? ` · ${formatRelativeAge(fetchedAt)}` : ""
        }`;
  const fireTv = isFireTvDisplay();

  return (
    <div
      className="flex min-w-0 flex-col items-end gap-1.5"
      aria-live="polite"
      aria-atomic="true"
    >
      {fireTv ? (
        <span className="px-0 text-xs text-muted-foreground">{text}</span>
      ) : (
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="link" size="sm" className="h-auto px-0 text-xs text-muted-foreground">
              {text}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-72">
          <PopoverHeader>
            <PopoverTitle>Sources</PopoverTitle>
            <PopoverDescription>
              {searching
                ? "Results stream in as each indexer finishes."
                : "Each indexer and how many releases it returned."}
            </PopoverDescription>
          </PopoverHeader>
          <ul className="flex flex-col gap-1.5">
            {(progress?.indexers ?? []).map((indexer) => (
              <li
                key={indexer.id}
                className="flex items-center justify-between gap-3 text-sm"
              >
                <span className="min-w-0 truncate text-muted-foreground">
                  {indexer.name}
                </span>
                <IndexerState indexer={indexer} />
              </li>
            ))}
            {(progress?.indexers ?? []).length === 0 ? (
              <li className="text-sm text-muted-foreground">No sources reported yet.</li>
            ) : null}
            </ul>
          </PopoverContent>
        </Popover>
      )}
      {searching ? (
        <Progress
          value={sourceCount === 0 ? 0 : Math.round((finished / sourceCount) * 100)}
          className="h-1 w-40"
          aria-label="Search progress"
        />
      ) : null}
    </div>
  );
}

function IndexerState({ indexer }: { indexer: ReleaseIndexerProgress }) {
  if (indexer.state === "finished") {
    return (
      <span className="shrink-0 tabular-nums text-foreground">
        {indexer.count} {indexer.count === 1 ? "release" : "releases"}
      </span>
    );
  }
  if (indexer.state === "error") {
    return (
      <span className="shrink-0 text-destructive">
        {blockedDetail(indexer.detail)}
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-muted-foreground">
      <RotateCwIcon className="size-3 animate-spin" aria-hidden="true" />
      {indexer.state === "pending" ? "waiting" : "searching"}
    </span>
  );
}

/** Prowlarr reports a Cloudflare/legal block as HTTP 451; surface that. */
function blockedDetail(detail: string | undefined): string {
  if (detail && /\b451\b/.test(detail)) {
    return "blocked (451)";
  }
  return "failed";
}
