import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlertIcon } from "lucide-react";

import { fetchActivity } from "@/api/client";
import type { BlockedDownloadEvent } from "@/api/types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

/**
 * Shown above every page: the library watcher cancels an executable release
 * after the grab already succeeded, so the page that started it is still open
 * and must explain why the download disappeared. Shared `activity` query, so
 * the movie/show pickers also refresh once the release enters the blacklist.
 */
export function BlockedDownloadNotice() {
  const queryClient = useQueryClient();
  const [dismissed, setDismissed] = useState<number[]>([]);
  const activityQuery = useQuery({
    queryKey: ["activity"],
    queryFn: fetchActivity,
    refetchInterval: 2_000,
  });
  const events = activityQuery.data?.blocked ?? [];
  const blocked = events.filter((event) => !dismissed.includes(event.id));
  const eventKey = events.map((event) => event.id).join(",");

  useEffect(() => {
    if (eventKey === "") return;
    void queryClient.invalidateQueries({ queryKey: ["movie-releases"] });
    void queryClient.invalidateQueries({ queryKey: ["season-releases"] });
  }, [eventKey, queryClient]);

  if (blocked.length === 0) {
    return null;
  }
  return <BlockedNotice events={blocked} onDismiss={(id) => setDismissed((current) => [...current, id])} />;
}

function BlockedNotice({
  events,
  onDismiss,
}: {
  events: BlockedDownloadEvent[];
  onDismiss: (id: number) => void;
}) {
  const shown = events.slice(0, 3);
  return (
    <Alert variant="destructive">
      <CircleAlertIcon />
      <AlertTitle>Download cancelled: executable file detected</AlertTitle>
      <AlertDescription>
        <ul className="flex flex-col gap-2">
          {shown.map((event) => (
            <li key={event.id} className="flex flex-col gap-1">
              <span>
                <span className="font-medium text-foreground" title={event.name}>
                  {shortRelease(event.name)}
                </span>{" "}
                was deleted because it contains{" "}
                <span className="font-mono text-foreground">{event.executable}</span>, an
                executable that can install viruses. It is blocked from being downloaded
                again; pick a different version.
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="w-fit"
                onClick={() => onDismiss(event.id)}
              >
                Dismiss
              </Button>
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

function shortRelease(title: string): string {
  return title.length > 56 ? `${title.slice(0, 53)}…` : title;
}
