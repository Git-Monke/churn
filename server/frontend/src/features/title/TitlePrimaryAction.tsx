import { useEffect, useRef, useState } from "react";
import { PlayIcon } from "lucide-react";

import type { ActivityStatus } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import {
  DownloadStats,
  type DownloadStatsSource,
} from "@/features/download/DownloadStats";

/**
 * The one primary affordance a title page has. Pages decide which variant
 * applies; this only renders it.
 */
export type TitleAction =
  /** Play, resume or rewatch: a link into the player. */
  | { kind: "play"; href: string; label: string; detail?: string }
  /** Nothing playable and nothing downloading. */
  | { kind: "not-downloaded" }
  /** Downloaded and on disk, but Jellyfin has not indexed it yet. */
  | { kind: "importing" }
  /** A download is in flight or has just been grabbed. */
  | {
      kind: "downloading";
      /** Defaults to "Downloading"; pass "Importing" for a finished torrent. */
      label?: string;
      eta?: string;
      progress: number;
      starting?: boolean;
      ready?: boolean;
      status?: ActivityStatus;
      /** Live qBittorrent figures; absent for the first seconds after a grab. */
      download?: DownloadStatsSource;
    };

export function TitlePrimaryAction({ action }: { action: TitleAction }) {
  const previous = useRef(action.kind);
  const [justPlayable, setJustPlayable] = useState(false);
  useEffect(() => {
    const completed = previous.current === "downloading" && action.kind === "play";
    previous.current = action.kind;
    if (!completed) return;
    setJustPlayable(true);
    const timeout = window.setTimeout(() => setJustPlayable(false), 5_000);
    return () => window.clearTimeout(timeout);
  }, [action.kind]);

  if (action.kind === "play") {
    return (
      <Button asChild className={`h-12 gap-3 px-5 text-base${justPlayable ? " motion-ready" : ""}`}>
        <a href={action.href} data-dpad-autofocus="">
          <PlayIcon data-icon="inline-start" className="size-4 fire:size-5" fill="currentColor" />
          {action.label}
          {action.detail ? (
            <span className="text-sm opacity-75">{action.detail}</span>
          ) : null}
        </a>
      </Button>
    );
  }

  if (action.kind === "downloading" && action.ready) {
    return <span role="status" className="motion-ready text-sm font-medium text-primary">Ready to play</span>;
  }

  if (action.kind === "downloading") {
    const label = action.starting ? "Starting download…" : action.label ?? {
      queued: "Queued",
      downloading: "Downloading",
      importing: "Importing",
      warning: "Download needs attention",
    }[action.status ?? "downloading"];
    return (
      <Card className="motion-action-swap w-full max-w-md min-w-44 gap-2 px-4 py-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <span role="status" className="text-sm font-medium text-foreground">{label}</span>
          {action.eta ? (
            <span className="text-xs text-muted-foreground tabular-nums">
              {action.eta}
            </span>
          ) : null}
        </div>
        <Progress
          value={action.progress} smooth={action.status === "downloading"}
          className="h-1.5 w-full"
          aria-label="Download progress"
        />
        {action.download ? (
          <DownloadStats
            download={action.download}
            percent={action.progress}
            showEta={false}
            compact
          />
        ) : null}
      </Card>
    );
  }

  if (action.kind === "importing") {
    return (
      <span role="status" className="inline-flex min-h-12 items-center gap-2.5 rounded-lg border border-primary/45 bg-control px-4 text-sm font-medium text-foreground">
        <span
          aria-hidden="true"
          className="size-2 animate-pulse rounded-full bg-primary"
        />
        Waiting for Jellyfin
      </span>
    );
  }

  return (
    <span role="status" className="inline-flex min-h-12 items-center gap-2.5 rounded-lg border border-primary/45 bg-control px-4 text-sm font-medium text-foreground">
      <span aria-hidden="true" className="size-2 rounded-full bg-primary" />
      Not downloaded yet
    </span>
  );
}
