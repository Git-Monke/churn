import { DownloadIcon } from "lucide-react";

import type { PlaybackItem } from "@/api/types";
import { Button } from "@/components/ui/button";

/** Saves the original file, so it plays without stuttering and works offline. */
export function PlaybackDownloadButton({ item }: { item: PlaybackItem }) {
  return (
    <Button asChild variant="outline" size="icon" className="size-12">
      <a href={item.downloadUrl} download aria-label={`Download ${item.name}`}>
        <DownloadIcon className="size-5" />
      </a>
    </Button>
  );
}
