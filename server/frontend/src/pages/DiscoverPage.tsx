import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CompassIcon,
  DicesIcon,
} from "lucide-react";

import { fetchDiscover } from "@/api/client";
import type { DiscoverResult } from "@/api/types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { DiscoverCard } from "@/features/discover/DiscoverCard";
import { randomOtherPage } from "@/features/discover/random-page";
import { SearchResultsSkeleton } from "@/features/search/SearchResults";
import { useTitleRequest } from "@/features/search/use-title-request";
import { cn } from "@/lib/utils";

type KindFilter = "all" | DiscoverResult["kind"];

const DEFAULT_MIN_VOTES = "10000";
const DEFAULT_MIN_RATING = "7.5";
const ROWS_PER_PAGE = 5;

const KIND_FILTERS: { value: KindFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "movie", label: "Movies" },
  { value: "series", label: "Shows" },
];

const MIN_VOTES_OPTIONS = [
  { value: "100", label: "100+" },
  { value: "1000", label: "1K+" },
  { value: "5000", label: "5K+" },
  { value: "10000", label: "10K+" },
  { value: "25000", label: "25K+" },
  { value: "50000", label: "50K+" },
  { value: "100000", label: "100K+" },
  { value: "250000", label: "250K+" },
];

const MIN_RATING_OPTIONS = [
  { value: "0", label: "Any" },
  { value: "6", label: "6.0+" },
  { value: "6.5", label: "6.5+" },
  { value: "7", label: "7.0+" },
  { value: "7.5", label: "7.5+" },
  { value: "8", label: "8.0+" },
  { value: "8.5", label: "8.5+" },
  { value: "9", label: "9.0+" },
];

function currentColumns(): number {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return 2;
  }
  if (window.matchMedia("(min-width: 1280px)").matches) {
    return 6;
  }
  if (window.matchMedia("(min-width: 1024px)").matches) {
    return 5;
  }
  if (window.matchMedia("(min-width: 640px)").matches) {
    return 3;
  }
  return 2;
}

function useGridColumns(): number {
  const [columns, setColumns] = useState(currentColumns);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const queries = [
      window.matchMedia("(min-width: 1280px)"),
      window.matchMedia("(min-width: 1024px)"),
      window.matchMedia("(min-width: 640px)"),
    ];
    const update = () => setColumns(currentColumns());
    for (const query of queries) {
      query.addEventListener("change", update);
    }
    return () => {
      for (const query of queries) {
        query.removeEventListener("change", update);
      }
    };
  }, []);

  return columns;
}

export function DiscoverPage() {
  const [kind, setKind] = useState<KindFilter>("all");
  const [genre, setGenre] = useState("all");
  const [minVotes, setMinVotes] = useState(DEFAULT_MIN_VOTES);
  const [minRating, setMinRating] = useState(DEFAULT_MIN_RATING);
  const [page, setPage] = useState(1);
  const [luckySpin, setLuckySpin] = useState(0);
  const resultsRef = useRef<HTMLDivElement>(null);
  const columns = useGridColumns();
  const pageSize = columns * ROWS_PER_PAGE;
  const {
    requestErrors,
    requestingKey,
    requestDisabled,
    handleRequest,
  } = useTitleRequest();

  const discoverQuery = useQuery({
    queryKey: ["discover", kind, genre, minVotes, minRating, page, pageSize],
    queryFn: () =>
      fetchDiscover({
        ...(kind === "all" ? {} : { kind }),
        ...(genre === "all" ? {} : { genre }),
        minVotes: Number(minVotes),
        minRating: Number(minRating),
        page,
        pageSize,
      }),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });

  const data = discoverQuery.data;
  const results = data?.results ?? [];
  const total = data?.total ?? 0;
  const pageCount = data?.pageCount ?? 1;
  const currentPage = data?.page ?? page;
  const genres = data?.genres ?? [];
  const showResults = !discoverQuery.error && data !== undefined;

  function changeKind(value: string) {
    if (!value) {
      return;
    }
    setKind(value as KindFilter);
    setGenre("all");
    setPage(1);
  }

  function changeGenre(value: string) {
    setGenre(value);
    setPage(1);
  }

  function changeMinVotes(value: string) {
    setMinVotes(value);
    setPage(1);
  }

  function changeMinRating(value: string) {
    setMinRating(value);
    setPage(1);
  }

  function resetFilters() {
    setKind("all");
    setGenre("all");
    setMinVotes(DEFAULT_MIN_VOTES);
    setMinRating(DEFAULT_MIN_RATING);
    setPage(1);
  }

  function goToPage(nextPage: number) {
    setPage(nextPage);
    resultsRef.current?.scrollIntoView({ block: "start" });
  }

  function feelLucky() {
    setLuckySpin((spin) => spin + 1);
    if (pageCount > 1 && showResults && !discoverQuery.isFetching) {
      goToPage(randomOtherPage(currentPage, pageCount));
    }
  }

  return (
    <section className="flex flex-1 flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="font-heading text-3xl font-semibold tracking-tight">Discover</h1>
        <p className="text-sm text-muted-foreground">Top-rated movies and series from IMDb.</p>
      </div>

      {data ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <ToggleGroup
            type="single"
            value={kind}
            onValueChange={changeKind}
            aria-label="Filter titles by type"
            className="gap-1 bg-card p-1"
          >
            {KIND_FILTERS.map((option) => (
              <ToggleGroupItem
                key={option.value}
                value={option.value}
                className={cn(
                  "text-muted-foreground",
                  kind === option.value && "bg-secondary text-foreground",
                )}
              >
                {option.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>

          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Genre</span>
            <Select value={genre} onValueChange={changeGenre}>
              <SelectTrigger size="sm" className="w-44" aria-label="Filter by genre">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All genres</SelectItem>
                {genres.map((name) => (
                  <SelectItem key={name} value={name}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Min votes</span>
            <Select value={minVotes} onValueChange={changeMinVotes}>
              <SelectTrigger size="sm" className="w-24" aria-label="Minimum votes">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MIN_VOTES_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Min rating</span>
            <Select value={minRating} onValueChange={changeMinRating}>
              <SelectTrigger size="sm" className="w-24" aria-label="Minimum rating">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MIN_RATING_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <span role="status" className="ml-auto text-sm text-muted-foreground tabular-nums">
            {discoverQuery.isFetching
              ? "Updating…"
              : `${total.toLocaleString()} ${total === 1 ? "title" : "titles"}`}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={!showResults || pageCount <= 1 || discoverQuery.isFetching}
            onClick={feelLucky}
          >
            <DicesIcon
              key={luckySpin}
              data-icon="inline-start"
              className={cn(luckySpin > 0 && "animate-lucky-spin motion-reduce:animate-none")}
            />
            Feeling lucky
          </Button>
        </div>
      ) : null}

      {discoverQuery.isLoading ? (
        <div className="flex flex-col gap-3">
          <span role="status" className="sr-only">
            Loading discover titles…
          </span>
          <SearchResultsSkeleton />
        </div>
      ) : null}

      {discoverQuery.error ? (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>Discover failed</AlertTitle>
          <AlertDescription>{discoverQuery.error.message}</AlertDescription>
          <Button
            variant="outline"
            size="sm"
            className="mt-2 w-fit"
            onClick={() => void discoverQuery.refetch()}
          >
            Retry discover
          </Button>
        </Alert>
      ) : null}

      {showResults && results.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CompassIcon />
            </EmptyMedia>
            <EmptyTitle>No matching titles</EmptyTitle>
            <EmptyDescription>
              Try adjusting the type, genre, vote count, or rating.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" size="sm" onClick={resetFilters}>
              Reset filters
            </Button>
          </EmptyContent>
        </Empty>
      ) : null}

      {showResults && results.length > 0 ? (
        <div ref={resultsRef} className="scroll-mt-20">
          <div
            aria-busy={discoverQuery.isFetching}
            className={cn(
              "grid grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6",
              discoverQuery.isFetching && "opacity-60 transition-opacity",
            )}
          >
            {results.map((result) => (
              <DiscoverCard
                key={result.key}
                result={result}
                onRequest={handleRequest}
                requesting={requestingKey === result.key}
                requestError={requestErrors[result.key]}
                requestDisabled={requestDisabled}
              />
            ))}
          </div>
        </div>
      ) : null}

      {showResults && pageCount > 1 ? (
        <nav aria-label="Discover pages" className="flex items-center justify-center gap-4">
          <Button
            variant="outline"
            size="sm"
            disabled={currentPage <= 1 || discoverQuery.isFetching}
            onClick={() => goToPage(currentPage - 1)}
          >
            <ChevronLeftIcon />
            Previous
          </Button>
          <span className="text-sm text-muted-foreground tabular-nums">
            Page {currentPage} of {pageCount}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={currentPage >= pageCount || discoverQuery.isFetching}
            onClick={() => goToPage(currentPage + 1)}
          >
            Next
            <ChevronRightIcon />
          </Button>
        </nav>
      ) : null}
    </section>
  );
}
