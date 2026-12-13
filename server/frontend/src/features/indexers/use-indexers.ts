import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import {
  addIndexer,
  fetchIndexerCatalog,
  fetchIndexers,
  removeIndexer,
  setIndexerEnabled,
  testIndexer,
} from "@/api/client";
import type { ManagedIndexer } from "@/api/types";

const INDEXERS_QUERY_KEY = ["indexers"] as const;
const CATALOG_QUERY_KEY = ["indexer-catalog"] as const;

export function useIndexers() {
  return useQuery({ queryKey: INDEXERS_QUERY_KEY, queryFn: fetchIndexers, retry: false });
}

export function useIndexerCatalog() {
  return useQuery({
    queryKey: CATALOG_QUERY_KEY,
    queryFn: fetchIndexerCatalog,
    retry: false,
    staleTime: 5 * 60_000,
  });
}

/**
 * Refetch even after a failure: Prowlarr may have finished after churn gave up.
 * The mutation stays pending until the list is fresh, so a switch never flicks
 * back to its old position in between.
 */
function useRefreshIndexers() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: CATALOG_QUERY_KEY });
    // The server searches titles again after a change; do not show old results.
    void queryClient.invalidateQueries({ queryKey: ["movie-releases"] });
    void queryClient.invalidateQueries({ queryKey: ["season-releases"] });
    return queryClient.invalidateQueries({ queryKey: INDEXERS_QUERY_KEY });
  };
}

export function useAddIndexer() {
  const refresh = useRefreshIndexers();
  return useMutation({
    mutationFn: addIndexer,
    onSuccess: (indexer) => {
      toast.success(`Added ${indexer.name}`, {
        description: "Release searches include it from now on.",
      });
    },
    onSettled: refresh,
  });
}

export function useSetIndexerEnabled() {
  const refresh = useRefreshIndexers();
  return useMutation({
    mutationFn: ({ indexer, enabled }: { indexer: ManagedIndexer; enabled: boolean }) =>
      setIndexerEnabled(indexer.id, enabled),
    onError: (error, { indexer, enabled }) => {
      toast.error(`Could not turn ${indexer.name} ${enabled ? "on" : "off"}`, {
        description: error.message,
      });
    },
    onSettled: refresh,
  });
}

export function useTestIndexer() {
  const refresh = useRefreshIndexers();
  return useMutation({
    mutationFn: (indexer: ManagedIndexer) => testIndexer(indexer.id),
    onSuccess: (result, indexer) => {
      if (result.ok) {
        toast.success(`${indexer.name} is working`);
      } else {
        toast.error(`${indexer.name} did not pass its test`, { description: result.detail });
      }
    },
    onError: (error, indexer) => {
      toast.error(`Could not test ${indexer.name}`, { description: error.message });
    },
    onSettled: refresh,
  });
}

export function useRemoveIndexer() {
  const refresh = useRefreshIndexers();
  return useMutation({
    mutationFn: (indexer: ManagedIndexer) => removeIndexer(indexer.id),
    onSuccess: (_data, indexer) => {
      toast.success(`Removed ${indexer.name}`);
    },
    onError: (error, indexer) => {
      toast.error(`Could not remove ${indexer.name}`, { description: error.message });
    },
    onSettled: refresh,
  });
}
