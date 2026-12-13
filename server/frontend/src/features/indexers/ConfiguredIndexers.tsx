import { useState } from "react";
import { Loader2Icon, PlugZapIcon, Trash2Icon } from "lucide-react";

import type { ManagedIndexer } from "@/api/types";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ContentTypes } from "@/features/indexers/ContentTypes";
import {
  useIndexers,
  useRemoveIndexer,
  useSetIndexerEnabled,
  useTestIndexer,
} from "@/features/indexers/use-indexers";

export function ConfiguredIndexers() {
  const indexersQuery = useIndexers();
  const [removeTarget, setRemoveTarget] = useState<ManagedIndexer | null>(null);
  const removeMutation = useRemoveIndexer();
  const indexers = indexersQuery.data;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Your indexers</CardTitle>
        <CardDescription>
          The sites churn searches for releases. Turn one off to skip it without losing it.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {indexersQuery.isLoading ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-14 rounded-xl" />
            <Skeleton className="h-14 rounded-xl" />
            <Skeleton className="h-14 rounded-xl" />
          </div>
        ) : indexersQuery.isError && !indexers ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-destructive">
              Could not load your indexers. {indexersQuery.error.message}
            </p>
            <Button variant="outline" size="sm" onClick={() => void indexersQuery.refetch()}>
              Try again
            </Button>
          </div>
        ) : indexers && indexers.length > 0 ? (
          <ul className="flex flex-col divide-y">
            {indexers.map((indexer) => (
              <IndexerRow
                key={indexer.id}
                indexer={indexer}
                onRemove={() => setRemoveTarget(indexer)}
              />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            No indexers yet, so churn cannot find any releases. Add one below.
          </p>
        )}
      </CardContent>

      <Dialog
        open={removeTarget !== null}
        onOpenChange={(open) => {
          if (!open && !removeMutation.isPending) {
            setRemoveTarget(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removeTarget?.name}?</DialogTitle>
            <DialogDescription>
              churn stops searching it. Anything already downloaded stays.{" "}
              {removeTarget?.privacy === "public"
                ? "You can add it again later."
                : "Its sign-in details are deleted too, and it can only be set up again in Prowlarr."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={removeMutation.isPending}>
                Keep indexer
              </Button>
            </DialogClose>
            <Button
              variant="destructive"
              disabled={removeMutation.isPending}
              onClick={() =>
                removeTarget
                  ? removeMutation.mutate(removeTarget, { onSuccess: () => setRemoveTarget(null) })
                  : undefined
              }
            >
              {removeMutation.isPending ? (
                <Loader2Icon data-icon="inline-start" className="animate-spin" />
              ) : (
                <Trash2Icon data-icon="inline-start" />
              )}
              Remove indexer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// Each row owns its mutations, so switching one indexer never blocks another.
function IndexerRow({ indexer, onRemove }: { indexer: ManagedIndexer; onRemove: () => void }) {
  const enabledMutation = useSetIndexerEnabled();
  const testMutation = useTestIndexer();
  const enabled = enabledMutation.isPending ? enabledMutation.variables.enabled : indexer.enabled;

  return (
    <li className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-4">
        <Switch
          checked={enabled}
          disabled={enabledMutation.isPending}
          onCheckedChange={(next) => enabledMutation.mutate({ indexer, enabled: next })}
          aria-label={`Search ${indexer.name}`}
        />
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={enabled ? "font-medium" : "font-medium text-muted-foreground"}>
              {indexer.name}
            </span>
            <ContentTypes types={indexer.contentTypes} />
          </div>
          {enabled && indexer.retryAt ? (
            <span className="text-xs text-destructive">
              Not responding, retrying at {formatRetry(indexer.retryAt)}
            </span>
          ) : null}
        </div>
      </div>

      <div className="flex gap-2">
        <Button
          variant="outline"
          disabled={testMutation.isPending}
          onClick={() => testMutation.mutate(indexer)}
          aria-label={`Test ${indexer.name}`}
        >
          {testMutation.isPending ? (
            <Loader2Icon data-icon="inline-start" className="animate-spin" />
          ) : (
            <PlugZapIcon data-icon="inline-start" />
          )}
          Test
        </Button>
        <Button
          variant="outline"
          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
          onClick={onRemove}
          aria-label={`Remove ${indexer.name}`}
        >
          <Trash2Icon data-icon="inline-start" />
          Remove
        </Button>
      </div>
    </li>
  );
}

/** Back-off can last a day, so name the day when it is not today. */
function formatRetry(value: string): string {
  const date = new Date(value);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(undefined, {
    ...(today ? {} : { weekday: "short" }),
    hour: "2-digit",
    minute: "2-digit",
  });
}
