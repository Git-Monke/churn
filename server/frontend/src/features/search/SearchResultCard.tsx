import type { ReactNode } from "react";
import {
  CheckIcon,
  ClockIcon,
  FilmIcon,
  Loader2Icon,
  TvIcon,
} from "lucide-react";

import { MotionImage } from "@/components/MotionImage";
import type { SearchResult } from "@/api/types";
import { Card, CardTitle } from "@/components/ui/card";
import { posterImageProps } from "@/lib/poster-image";
import { trackTitleCardGlow } from "@/lib/title-card-glow";
import { cn } from "@/lib/utils";

interface SearchResultCardProps {
  result: SearchResult;
  onRequest: (result: SearchResult) => void;
  requesting: boolean;
  requestHref?: string;
  requestDisabled: boolean;
}

export function SearchResultCard({
  result,
  onRequest,
  requesting,
  requestHref,
  requestDisabled,
}: SearchResultCardProps) {
  const available = result.available === true;
  const requested = !available && result.inLibrary === true;
  const actionable = !available;
  const linkTo = requested && requestHref ? requestHref : undefined;
  const requestLabel = result.kind === "movie" ? "Request Film" : "Request Series";

  const facts = [
    result.kind === "movie" ? "Movie" : "Series",
    result.year ? String(result.year) : null,
    result.rating === undefined ? null : `${result.rating.toFixed(1)}/10`,
  ].filter((fact): fact is string => fact !== null);

  const overlayClassName = cn(
    "absolute inset-0 z-10 flex items-center justify-center px-3 text-center outline-none",
    "bg-background/80 font-heading text-lg font-medium tracking-tight text-foreground",
    "opacity-0 transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
    "group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset",
  );

  const overlayLabel = requesting ? (
    <>
      <Loader2Icon className="animate-spin" data-icon="inline-start" />
      Requesting…
    </>
  ) : requested ? (
    "Pick a version"
  ) : (
    requestLabel
  );

  return (
    <Card
      className={cn(
        "title-card-shine group relative gap-0 py-0",
        actionable && "motion-poster-card",
      )}
      onPointerMove={trackTitleCardGlow}
    >
      {actionable ? (
        linkTo ? (
          <a
            href={linkTo}
            aria-label={`Pick a version for ${result.title}`}
            className={overlayClassName}
          >
            <span className="inline-flex items-center gap-2">{overlayLabel}</span>
          </a>
        ) : (
          <button
            type="button"
            aria-label={
              requested
                ? `Pick a version for ${result.title}`
                : `${requestLabel} ${result.title}`
            }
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
              {overlayLabel}
            </span>
          </button>
        )
      ) : null}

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
        <div className="flex flex-col gap-1">
          <CardTitle className="truncate text-base" title={result.title}>
            {result.title}
          </CardTitle>
          <p className="truncate text-xs text-muted-foreground tabular-nums">
            {facts.join(" · ")}
          </p>
        </div>

        {result.overview ? (
          <p className="line-clamp-2 text-sm text-muted-foreground">{result.overview}</p>
        ) : null}

        {available || requested || result.inLibrary === null ? (
          <div className="mt-auto flex flex-col gap-1.5">
            {available ? (
              <StatusState icon={<CheckIcon />} label="Available" />
            ) : requested ? (
              <StatusState icon={<ClockIcon />} label="Requested" />
            ) : result.inLibrary === null ? (
              <p className="text-xs text-muted-foreground">Status unknown</p>
            ) : null}
          </div>
        ) : null}
      </div>
    </Card>
  );
}

function StatusState({ icon, label }: { icon: ReactNode; label: string }) {
  return (
    <div className="flex h-7 items-center gap-1.5 text-xs text-muted-foreground">
      <span aria-hidden className="[&>svg]:size-3.5">
        {icon}
      </span>
      {label}
    </div>
  );
}
