import { useEffect, useState } from "react";
import type { ShowDownload } from "@/api/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { VersionPicker } from "@/features/releases/VersionPicker";
import { formatCompletionAbout, formatTimeLeftAbout } from "@/lib/format";

interface ReleasePickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  seriesId?: number;
  seasonNumber?: number;
  episodeNumber?: number;
  showTitle?: string;
  download?: ShowDownload;
  ready?: boolean;
  onGrabbed?: () => void;
  onCancelDownload?: () => void;
}

/**
 * Per-episode variant of the release picker, used when picking episodes one at
 * a time instead of grabbing the whole season at once.
 */
export function ReleasePickerDialog({
  open,
  onOpenChange,
  seriesId,
  seasonNumber,
  episodeNumber,
  showTitle,
  download,
  ready,
  onGrabbed,
  onCancelDownload,
}: ReleasePickerDialogProps) {
  const [requested, setRequested] = useState(false);
  // A grab or a download already running for this episode collapses the options
  // into the live progress strip, exactly as on the movie and season pages.
  const active = requested || download !== undefined;
  // A reopened dialog starts from the picker, not a stale download strip.
  useEffect(() => {
    setRequested(false);
  }, [open, seasonNumber, episodeNumber]);
  if (seriesId === undefined || seasonNumber === undefined || episodeNumber === undefined) {
    return null;
  }

  const episodeLabel = `S${String(seasonNumber).padStart(2, "0")}E${String(episodeNumber).padStart(2, "0")}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Download one episode</DialogTitle>
          <DialogDescription>
            {active ? (
              "The download is running. Closing this dialog does not stop it."
            ) : (
              <>
                {showTitle ? `${showTitle} · ` : ""}
                {episodeLabel} only. Every indexer is searched for this episode.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <VersionPicker
          scope="season"
          seriesId={seriesId}
          seasonNumber={seasonNumber}
          episodeNumber={episodeNumber}
          primaryLabel="Download episode"
          downloadStatus={active ? {
            kind: "downloading",
            progress: download?.progress ?? 0,
            starting: download === undefined,
            ready,
            status: download?.status ?? "queued",
            ...(download
              ? {
                  download,
                  eta:
                    formatTimeLeftAbout(download.timeLeft) ??
                    formatCompletionAbout(download.estimatedCompletionTime),
                }
              : {}),
          } : undefined}
          onCancelDownload={onCancelDownload}
          onGrabbed={() => {
            setRequested(true);
            onGrabbed?.();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
