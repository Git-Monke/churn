import { useMemo, useState } from "react";
import { CheckIcon, Loader2Icon, PlusIcon, SearchIcon } from "lucide-react";
import { toast } from "sonner";

import { ApiClientError } from "@/api/client";
import type { CatalogIndexer } from "@/api/types";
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
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  filterCatalog,
  languageName,
  type CatalogFilter,
} from "@/features/indexers/catalog-filter";
import { ContentTypes } from "@/features/indexers/ContentTypes";
import { useAddIndexer, useIndexerCatalog } from "@/features/indexers/use-indexers";
import { cn } from "@/lib/utils";

const FILTERS: { value: CatalogFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "movies", label: "Movies" },
  { value: "tv", label: "TV" },
  { value: "anime", label: "Anime" },
];

const PAGE_SIZE = 20;

interface FailedTest {
  indexer: CatalogIndexer;
  reason: string;
}

export function IndexerCatalog() {
  const catalogQuery = useIndexerCatalog();
  const addMutation = useAddIndexer();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<CatalogFilter>("all");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [failed, setFailed] = useState<FailedTest | null>(null);

  const catalog = catalogQuery.data?.indexers;
  const matches = useMemo(
    () => filterCatalog(catalog ?? [], query, filter),
    [catalog, query, filter],
  );
  const adding = addMutation.isPending ? addMutation.variables.definition : undefined;

  function add(indexer: CatalogIndexer, force = false) {
    addMutation.mutate(
      { definition: indexer.definition, ...(force ? { force } : {}) },
      {
        onSuccess: () => setFailed(null),
        onError: (error) => {
          if (error instanceof ApiClientError && error.code === "indexer_test_failed") {
            setFailed({ indexer, reason: error.message });
          } else {
            toast.error(`Could not add ${indexer.name}`, { description: error.message });
          }
        },
      },
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Add an indexer</CardTitle>
        <CardDescription>
          Public sites that need no account. churn tests the connection before adding one.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <InputGroup className="sm:flex-1">
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              placeholder="Search by name, description or language"
              aria-label="Search for an indexer"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setLimit(PAGE_SIZE);
              }}
            />
          </InputGroup>
          <ToggleGroup
            type="single"
            value={filter}
            onValueChange={(value) => {
              if (value) {
                setFilter(value as CatalogFilter);
                setLimit(PAGE_SIZE);
              }
            }}
            aria-label="Filter indexers by content"
            className="gap-1 rounded-lg border border-border bg-control p-1"
          >
            {FILTERS.map((option) => (
              <ToggleGroupItem
                key={option.value}
                value={option.value}
                className={cn(
                  "text-muted-foreground",
                  filter === option.value && "bg-secondary text-foreground",
                )}
              >
                {option.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>

        {catalogQuery.isLoading ? (
          <div className="flex flex-col gap-2" aria-label="Loading indexers">
            <Skeleton className="h-16 rounded-xl" />
            <Skeleton className="h-16 rounded-xl" />
            <Skeleton className="h-16 rounded-xl" />
          </div>
        ) : catalogQuery.isError && !catalog ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-destructive">
              Could not load the list of indexers. {catalogQuery.error.message}
            </p>
            <Button variant="outline" size="sm" onClick={() => void catalogQuery.refetch()}>
              Try again
            </Button>
          </div>
        ) : matches.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No public indexer matches. Sites that need an account are set up in Prowlarr.
          </p>
        ) : (
          <>
            <ul className="flex flex-col divide-y">
              {matches.slice(0, limit).map((indexer) => (
                <CatalogRow
                  key={indexer.definition}
                  indexer={indexer}
                  adding={adding === indexer.definition}
                  disabled={adding !== undefined}
                  onAdd={() => add(indexer)}
                />
              ))}
            </ul>
            {matches.length > limit ? (
              <Button
                variant="outline"
                className="self-center"
                onClick={() => setLimit((current) => current + PAGE_SIZE)}
              >
                Show more ({matches.length - limit})
              </Button>
            ) : null}
          </>
        )}
      </CardContent>

      <Dialog
        open={failed !== null}
        onOpenChange={(open) => {
          if (!open && !addMutation.isPending) {
            setFailed(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{failed?.indexer.name} did not pass its test</DialogTitle>
            <DialogDescription className="wrap-anywhere">{failed?.reason}</DialogDescription>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            The site may be down, or blocked in the country your VPN exits from. If you add it
            anyway, searches will use it once it responds.
          </p>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={addMutation.isPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button
              disabled={addMutation.isPending}
              onClick={() => (failed ? add(failed.indexer, true) : undefined)}
            >
              {addMutation.isPending ? (
                <Loader2Icon data-icon="inline-start" className="animate-spin" />
              ) : null}
              Add anyway
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function CatalogRow({
  indexer,
  adding,
  disabled,
  onAdd,
}: {
  indexer: CatalogIndexer;
  adding: boolean;
  disabled: boolean;
  onAdd: () => void;
}) {
  const language = languageName(indexer.language);
  return (
    <li className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{indexer.name}</span>
          <ContentTypes types={indexer.contentTypes} />
          {language ? <span className="text-xs text-muted-foreground">{language}</span> : null}
        </div>
        {indexer.description ? (
          <p className="text-sm text-muted-foreground">{indexer.description}</p>
        ) : null}
      </div>
      {indexer.added ? (
        <span className="inline-flex shrink-0 items-center gap-1.5 text-sm text-muted-foreground">
          <CheckIcon className="size-4" />
          Added
        </span>
      ) : (
        <Button
          variant="outline"
          className="shrink-0 self-start sm:self-auto"
          disabled={disabled}
          onClick={onAdd}
          aria-label={adding ? undefined : `Add ${indexer.name}`}
        >
          {adding ? (
            <Loader2Icon data-icon="inline-start" className="animate-spin" />
          ) : (
            <PlusIcon data-icon="inline-start" />
          )}
          {adding ? "Testing connection…" : "Add"}
        </Button>
      )}
    </li>
  );
}
