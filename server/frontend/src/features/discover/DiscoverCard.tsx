import { FilmIcon, Loader2Icon, TvIcon } from "lucide-react";

import type { DiscoverResult } from "@/api/types";
import { MotionImage } from "@/components/MotionImage";
import { Card, CardTitle } from "@/components/ui/card";
import { posterImageProps } from "@/lib/poster-image";
import { trackTitleCardGlow } from "@/lib/title-card-glow";
import { cn } from "@/lib/utils";

interface DiscoverCardProps {
  result: DiscoverResult;
  onRequest: (result: DiscoverResult) => void;
  requesting: boolean;
  requestDisabled: boolean;
}

const overlaySurfaceClassName =
  "absolute inset-0 z-10 flex items-center justify-center px-3 text-center outline-none bg-background/80 font-heading text-lg font-medium tracking-tight text-foreground";

export function DiscoverCard({
  result,
  onRequest,
  requesting,
  requestDisabled,
}: DiscoverCardProps) {
  const requested = result.inLibrary === true;
  const requestLabel = result.kind === "movie" ? "Request Film" : "Request Series";
  const facts = [
    result.kind === "movie" ? "Movie" : "Series",
    result.year ? String(result.year) : null,
    `${result.rating.toFixed(1)}/10`,
  ].filter((fact): fact is string => fact !== null);

  const overlayClassName = cn(
    overlaySurfaceClassName,
    "opacity-0 transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
    "group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
  );

  return (
    <Card
      className={cn(
        "title-card-shine group relative gap-0 py-0",
        !requested && "motion-poster-card",
      )}
      onPointerMove={trackTitleCardGlow}
    >
      {requested ? (
        result.libraryHref ? (
          <a
            href={result.libraryHref}
            aria-label={`Open ${result.title}`}
            className={cn(
              overlaySurfaceClassName,
              "focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
            )}
          >
            <span>Already requested / in library</span>
          </a>
        ) : (
          <div className={overlaySurfaceClassName}>
            <span>Already requested / in library</span>
          </div>
        )
      ) : (
        <button
          type="button"
          aria-label={`${requestLabel} ${result.title}`}
          aria-disabled={requestDisabled || requesting}
          aria-busy={requesting}
          className={cn(overlayClassName, requesting && "opacity-100")}
          onClick={() => {
            if (!requestDisabled && !requesting) onRequest(result);
          }}
        >
          <span
            className={cn(
              "inline-flex items-center gap-2",
              requestDisabled && !requesting && "opacity-50",
            )}
          >
            {requesting ? (
              <>
                <Loader2Icon className="animate-spin" data-icon="inline-start" />
                Requesting…
              </>
            ) : (
              requestLabel
            )}
          </span>
        </button>
      )}

      <div className="aspect-[2/3] bg-muted">
        {result.imageUrl ? (
          <MotionImage
            src={result.imageUrl}
            {...posterImageProps(
              result.imageUrl,
              "(max-width: 639px) 45vw, (max-width: 1023px) 28vw, (max-width: 1279px) 18vw, 14vw",
            )}
            alt={`${result.title} poster`}
            loading="lazy"
            className="size-full object-cover"
          />
        ) : (
          <div className="flex size-full items-center justify-center">
            {result.kind === "movie" ? (
              <FilmIcon className="size-8 text-muted-foreground" />
            ) : (
              <TvIcon className="size-8 text-muted-foreground" />
            )}
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-3 p-3">
        <CardTitle className="truncate text-base" title={result.title}>
          {result.title}
        </CardTitle>
        <p className="truncate text-xs text-muted-foreground tabular-nums">
          {facts.join(" · ")}
        </p>
      </div>
    </Card>
  );
}
