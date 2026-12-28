import { useState } from "react";
import { EllipsisVerticalIcon } from "lucide-react";

import { MotionImage } from "@/components/MotionImage";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { DownloadProgressRing } from "@/features/download/DownloadProgressRing";
import type { LibraryEntry } from "@/features/library/library-entries";
import { entryHref, entryTitle } from "@/features/library/library-entries";
import { DeleteTitleDialog } from "@/features/title/DeleteTitleDialog";
import { useTitlePlayback } from "@/features/title/use-title-playback";
import { posterImageProps } from "@/lib/poster-image";
import { trackTitleCardGlow } from "@/lib/title-card-glow";

export function LibraryGrid({ entries, newlyReady }: { entries: LibraryEntry[]; newlyReady: ReadonlySet<string> }) {
  return (
    <ul className="poster-grid grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-x-5 gap-y-6">
      {entries.map((entry, index) => (
        <li key={entry.key}>
          <LibraryCard entry={entry} ready={newlyReady.has(entry.key)} autofocus={index === 0} />
        </li>
      ))}
    </ul>
  );
}

export function LibraryGridSkeleton() {
  return (
    <div className="poster-grid grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-x-5 gap-y-6">
      {Array.from({ length: 12 }).map((_, index) => (
        <Skeleton key={index} className="aspect-[2/3] w-full rounded-lg" />
      ))}
    </div>
  );
}

function LibraryCard({
  entry,
  ready,
  autofocus,
}: {
  entry: LibraryEntry;
  ready: boolean;
  autofocus: boolean;
}) {
  const title = entryTitle(entry) || "Untitled";
  const imageUrl =
    entry.library?.imageUrl ?? entry.requested?.imageUrl ?? entry.activity?.imageUrl;
  const href = entryHref(entry);
  const [failedPosterUrl, setFailedPosterUrl] = useState<string | null>(null);
  const [menuLocked, setMenuLocked] = useState(false);
  const [dotsSuppressed, setDotsSuppressed] = useState(false);
  const showPoster = Boolean(imageUrl) && failedPosterUrl !== imageUrl;
  const activity = entry.activity;

  const poster = (
    <div className="relative aspect-[2/3] overflow-hidden rounded-2xl bg-muted ring-1 ring-border shadow-md">
      {showPoster ? (
        <MotionImage
          src={imageUrl}
          {...posterImageProps(imageUrl, "(max-width: 1199px) 17vw, 240px")}
          alt={`${title} poster`}
          loading="lazy"
          className="size-full object-cover"
          onError={() => setFailedPosterUrl(imageUrl ?? null)}
        />
      ) : (
        <div className="flex size-full items-center justify-center px-3">
          <span className="line-clamp-4 text-center text-sm font-medium text-balance">
            {title}
          </span>
        </div>
      )}
      {activity ? (
        <>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-black/40"
          />
          <DownloadProgressRing
            progress={activity.progress}
            label={`${title} download progress`}
            className="pointer-events-none absolute top-1/2 left-1/2 size-24 -translate-x-1/2 -translate-y-1/2"
          />
        </>
      ) : null}
      {ready ? (
        <span
          role="status"
          className="motion-ready absolute top-2 left-2 rounded bg-background px-2 py-1 text-xs font-medium text-primary"
        >
          Ready to play
        </span>
      ) : null}
    </div>
  );

  const className = "motion-library-card group relative block rounded-2xl";
  const linkClassName =
    "title-card-shine motion-library-poster block rounded-2xl focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

  if (!href) {
    return (
      <div
        className={className}
        data-card-menu-locked={menuLocked ? "" : undefined}
        onPointerEnter={() => setDotsSuppressed(false)}
        onPointerMove={trackTitleCardGlow}
      >
        <div className={linkClassName}>{poster}</div>
        <LibraryCardMenu
          entry={entry}
          title={title}
          onLockChange={setMenuLocked}
          suppressTrigger={dotsSuppressed}
          onSuppressTrigger={() => setDotsSuppressed(true)}
        />
      </div>
    );
  }

  return (
    <div
      className={className}
      data-card-menu-locked={menuLocked ? "" : undefined}
      onPointerEnter={() => setDotsSuppressed(false)}
      onPointerMove={trackTitleCardGlow}
    >
      <a
        href={href}
        data-library-title
        data-dpad-autofocus={autofocus ? "" : undefined}
        className={linkClassName}
      >
        {poster}
      </a>
      <LibraryCardMenu
        entry={entry}
        title={title}
        onLockChange={setMenuLocked}
        suppressTrigger={dotsSuppressed}
        onSuppressTrigger={() => setDotsSuppressed(true)}
      />
    </div>
  );
}

function LibraryCardMenu({
  entry,
  title,
  onLockChange,
  suppressTrigger,
  onSuppressTrigger,
}: {
  entry: LibraryEntry;
  title: string;
  onLockChange: (locked: boolean) => void;
  suppressTrigger: boolean;
  onSuppressTrigger: () => void;
}) {
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const libraryId = entry.library?.id;
  const arrService = entry.requested?.service ?? entry.activity?.service;
  const arrId =
    entry.requested?.arrId ??
    (entry.activity?.kind === "movie" ? entry.activity.movieId : entry.activity?.seriesId);
  const canDelete = libraryId !== undefined || (arrService !== undefined && arrId !== undefined);

  return (
    <>
      <div className="absolute top-2 right-2 z-30">
        <DropdownMenu
          open={menuOpen}
          onOpenChange={(open) => {
            setMenuOpen(open);
            onLockChange(open);
          }}
        >
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-card-menu-trigger
              style={suppressTrigger ? { opacity: 0, pointerEvents: "none" } : undefined}
              className="pointer-events-none flex size-8 items-center justify-center border-0 bg-transparent p-0 text-white opacity-0 drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)] transition-opacity outline-none hover:bg-transparent group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              aria-label={`Actions for ${title}`}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
            >
              <EllipsisVerticalIcon className="size-5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="right"
            align="start"
            sideOffset={8}
            className="w-48"
            onMouseEnter={() => onLockChange(true)}
            onMouseLeave={() => {
              setMenuOpen(false);
              onLockChange(false);
              onSuppressTrigger();
            }}
          >
            <LibraryCardMenuActions
              movieId={entry.type === "Movie" ? libraryId : undefined}
              canDelete={canDelete}
              onDelete={() => setDeleteOpen(true)}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {canDelete ? (
        <DeleteTitleDialog
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          title={title}
          jellyfinId={libraryId}
          arrService={arrService}
          arrId={arrId}
        />
      ) : null}
    </>
  );
}

function LibraryCardMenuActions({
  movieId,
  canDelete,
  onDelete,
}: {
  movieId?: string;
  canDelete: boolean;
  onDelete: () => void;
}) {
  const playback = useTitlePlayback(movieId);
  return (
    <>
      {playback.downloadUrl ? (
        <DropdownMenuItem asChild className="min-h-10 px-2.5">
          <a href={playback.downloadUrl} download>
            Save to device
          </a>
        </DropdownMenuItem>
      ) : null}
      {canDelete ? (
        <DropdownMenuItem
          variant="destructive"
          className="min-h-10 px-2.5"
          onSelect={onDelete}
        >
          Delete from library
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

