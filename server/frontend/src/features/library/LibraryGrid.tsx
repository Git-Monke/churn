import { useState } from "react";

import { MotionImage } from "@/components/MotionImage";
import { Skeleton } from "@/components/ui/skeleton";
import type { LibraryEntry } from "@/features/library/library-entries";
import { entryHref, entryTitle } from "@/features/library/library-entries";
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
  const showPoster = Boolean(imageUrl) && failedPosterUrl !== imageUrl;

  const poster = (
    <div className="relative aspect-[2/3] overflow-hidden rounded-2xl bg-muted ring-1 ring-[color:var(--glass-border)] shadow-[0_18px_40px_-24px_color-mix(in_oklch,var(--foreground)_35%,transparent)]">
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

  const className =
    "title-card-shine group block rounded-2xl focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

  if (!href) {
    return (
      <div className={className} onPointerMove={trackTitleCardGlow}>
        {poster}
      </div>
    );
  }

  return (
    <a
      href={href}
      data-library-title
      data-dpad-autofocus={autofocus ? "" : undefined}
      className={`${className} motion-poster-card`}
      onPointerMove={trackTitleCardGlow}
    >
      {poster}
    </a>
  );
}
