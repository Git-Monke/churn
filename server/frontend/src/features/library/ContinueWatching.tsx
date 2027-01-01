import { PlayIcon } from "lucide-react";

import { MotionImage } from "@/components/MotionImage";
import { Progress } from "@/components/ui/progress";
import {
  toContinueWatchingCards,
  type ContinueWatchingCard,
} from "@/features/library/continue-watching-items";
import { useContinueWatching } from "@/features/library/use-continue-watching";
import { posterImageProps } from "@/lib/poster-image";
import { trackTitleCardGlow } from "@/lib/title-card-glow";

/**
 * Jellyfin's per-user resume list: the last episode in progress per show, plus
 * partly watched movies, plus the episode after the last completed one for shows
 * with nothing in progress. The row is hidden entirely when there is nothing to
 * resume (or when Jellyfin is unreachable).
 */
export function ContinueWatching() {
  const items = toContinueWatchingCards(useContinueWatching());

  if (items.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby="continue-watching-heading" className="flex flex-col gap-4">
      <h2
        id="continue-watching-heading"
        className="font-heading text-xl font-semibold tracking-tight"
      >
        Continue watching
      </h2>
      <ul className="continue-watching-row -mx-2 -mt-2 -mb-3 flex gap-5 overflow-x-auto px-2 pt-2 pb-4 fire:gap-4">
        {items.map((item, index) => (
          <li key={item.id} className="continue-watching-card w-85 shrink-0 fire:w-[22rem]">
            <ResumeCard item={item} autofocus={index === 0} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function ResumeCard({ item, autofocus }: { item: ContinueWatchingCard; autofocus: boolean }) {
  return (
    <a
      href={item.href}
      data-dpad-autofocus={autofocus ? "" : undefined}
      className="group flex h-full flex-col gap-3 rounded-lg motion-poster-card focus-visible:outline-none"
    >
      <div
        className="title-card-shine relative aspect-video overflow-hidden rounded-lg bg-secondary group-focus-visible:ring-2 group-focus-visible:ring-ring/60"
        onPointerMove={trackTitleCardGlow}
      >
        {item.imageUrl ? (
          <MotionImage
            src={item.imageUrl}
            {...posterImageProps(item.imageUrl, "(max-width: 1199px) 280px, 352px")}
            alt=""
            loading="lazy"
            className="size-full object-cover"
          />
        ) : (
          <div className="size-full bg-gradient-to-br from-secondary via-secondary/60 to-background" />
        )}
        <span className="absolute inset-0 flex items-center justify-center">
          <span className="flex size-13 items-center justify-center rounded-full bg-background/70 text-foreground shadow-lg fire:size-12">
            <PlayIcon className="size-5 translate-x-px fire:size-5" fill="currentColor" />
          </span>
        </span>
        {item.upNext ? null : (
          <Progress
            value={item.progress} smooth
            aria-label={`${item.title} playback progress`}
            className="absolute inset-x-0 bottom-0 h-1 rounded-none bg-foreground/20 fire:h-1.5"
          />
        )}
      </div>
      <div className="flex flex-col gap-0.5">
        <span className="truncate font-medium">{item.title}</span>
        <span className="text-sm text-muted-foreground">{item.resumeLabel}</span>
      </div>
    </a>
  );
}
