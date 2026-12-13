import { useState } from "react";
import { FilmIcon, Trash2Icon, TriangleAlertIcon, TvIcon } from "lucide-react";

import type { DeleteSuggestion, DiskShareSummary, ShowRelease } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import {
  exceedsWholeShare,
  shareShortfall,
  staleLabel,
} from "@/features/disk-share/share-fit";
import {
  useDeleteSuggestions,
  type SuggestionTarget,
} from "@/features/disk-share/use-disk-share";
import { DeleteTitleDialog } from "@/features/title/DeleteTitleDialog";
import { formatBytes } from "@/lib/format";

/** Enough to choose from; deleting one brings the next up. */
const INITIAL_ROWS = 3;

/**
 * Stands in for the download options while the wanted version does not fit in
 * the person's limit. The picker unmounts it once enough space is free.
 */
export function SuggestedDeletes({
  summary,
  release,
  target,
  onShowVersions,
}: {
  summary: DiskShareSummary;
  release: Pick<ShowRelease, "sizeBytes">;
  target: SuggestionTarget;
  onShowVersions: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  // Kept while the dialog animates out, so its title does not go blank.
  const [selected, setSelected] = useState<DeleteSuggestion | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const limitBytes = summary.limitBytes ?? 0;
  const tooBig = exceedsWholeShare(summary, release.sizeBytes);
  const { query, remove } = useDeleteSuggestions(target, !tooBig);
  const items = query.data?.items ?? [];
  const visible = showAll ? items : items.slice(0, INITIAL_ROWS);

  return (
    <section
      aria-label="Free up space"
      className="flex flex-col gap-4 rounded-lg border border-border bg-secondary/40 p-4.5 sm:p-5"
    >
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-1" role="status">
          <h3 className="flex items-start gap-2 text-base font-medium">
            <TriangleAlertIcon aria-hidden="true" className="mt-1 size-4 shrink-0 text-destructive" />
            {tooBig
              ? "This version is bigger than your storage limit"
              : `Free up ${formatBytes(shareShortfall(summary, release.sizeBytes))} to download this`}
          </h3>
          <p className="text-sm text-muted-foreground">
            This version is {formatBytes(release.sizeBytes)}.{" "}
            {tooBig
              ? `Your limit is ${formatBytes(limitBytes)}, so pick a smaller version.`
              : `You have ${formatBytes(summary.remainingBytes ?? 0)} of ${formatBytes(limitBytes)} free.`}
          </p>
        </div>
        <Progress
          value={Math.min(100, summary.usedPercent ?? 0)}
          aria-label="Storage used"
          className="[&_[data-slot=progress-indicator]]:bg-destructive"
        />
      </div>

      {tooBig ? null : query.isPending ? (
        <div className="flex flex-col gap-3" aria-hidden="true">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : query.error || query.data.state !== "ok" ? (
        <p className="text-sm text-muted-foreground">
          Couldn't work out what to suggest.{" "}
          <a href="#/library" className="text-foreground underline">
            Choose something to delete in the library
          </a>
          .
        </p>
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          None of the titles you added can be suggested right now. Pick a smaller
          version, or ask an admin for more space.
        </p>
      ) : (
        <ul className="flex flex-col">
          {visible.map((item) => (
            <SuggestionRow
              key={`${item.service}:${item.arrId}`}
              item={item}
              onDelete={() => {
                setSelected(item);
                setConfirmOpen(true);
              }}
            />
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {!tooBig && !showAll && items.length > INITIAL_ROWS ? (
          <Button
            variant="link"
            size="sm"
            className="h-auto px-0 underline"
            onClick={() => setShowAll(true)}
          >
            Show {items.length - INITIAL_ROWS} more
          </Button>
        ) : null}
        <Button
          variant="link"
          size="sm"
          className="h-auto px-0 underline sm:ml-auto"
          onClick={onShowVersions}
        >
          See all versions anyway
        </Button>
      </div>

      {selected ? (
        <DeleteTitleDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title={selected.title}
          arrService={selected.service}
          arrId={selected.arrId}
          onDeleted={() => remove(selected)}
        />
      ) : null}
    </section>
  );
}

function SuggestionRow({
  item,
  onDelete,
}: {
  item: DeleteSuggestion;
  onDelete: () => void;
}) {
  const Icon = item.kind === "movie" ? FilmIcon : TvIcon;
  const detail = [
    item.kind === "series" ? "Whole show" : undefined,
    staleLabel(item),
  ].filter(Boolean);
  return (
    <li className="flex items-center gap-3 border-t border-border py-3 first:border-t-0 first:pt-0 last:pb-0">
      <div className="flex aspect-[2/3] w-10 shrink-0 items-center justify-center overflow-hidden rounded bg-muted">
        {item.imageUrl ? (
          <img src={item.imageUrl} alt="" loading="lazy" className="size-full object-cover" />
        ) : (
          <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium" title={item.title}>
          {item.title}
          {item.year === undefined ? null : (
            <span className="font-normal text-muted-foreground"> ({item.year})</span>
          )}
        </span>
        <span className="text-xs text-muted-foreground">{detail.join(" · ")}</span>
      </div>
      <span className="shrink-0 text-sm tabular-nums">{formatBytes(item.sizeBytes)}</span>
      <Button
        variant="destructive"
        className="h-10 shrink-0"
        aria-label={`Delete ${item.title}`}
        onClick={onDelete}
      >
        <Trash2Icon data-icon="inline-start" />
        <span className="hidden sm:inline">Delete</span>
      </Button>
    </li>
  );
}
