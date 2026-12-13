import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import {
  fetchDeleteSuggestions,
  fetchDiskShare,
  fetchDiskShareAdmin,
  setDiskShareLimit,
  updateDiskShareSettings,
} from "@/api/client";
import type { DeleteSuggestion, DeleteSuggestionsResponse } from "@/api/types";

const SUMMARY_KEY = ["disk-share"] as const;
const ADMIN_KEY = ["disk-share-admin"] as const;

function invalidateShares(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: SUMMARY_KEY });
  void queryClient.invalidateQueries({ queryKey: ADMIN_KEY });
}

export function useDiskShareSummary() {
  return useQuery({
    queryKey: SUMMARY_KEY,
    queryFn: fetchDiskShare,
    staleTime: 30_000,
    // Torrents finish and imports land without a client event, so poll.
    refetchInterval: 15_000,
  });
}

/** The title being downloaded, which is never suggested for deletion. */
export interface SuggestionTarget {
  service: "sonarr" | "radarr";
  arrId: number;
}

/**
 * Titles to delete to make room. The key sits under the summary's, so every
 * change that refreshes the storage reading refreshes these too.
 */
export function useDeleteSuggestions(target: SuggestionTarget, enabled: boolean) {
  const queryClient = useQueryClient();
  const queryKey = [...SUMMARY_KEY, "suggestions", target.service, target.arrId] as const;
  const query = useQuery({
    queryKey,
    queryFn: () => fetchDeleteSuggestions(target.service, target.arrId),
    enabled,
    staleTime: 30_000,
  });
  /** Drops a deleted title right away instead of waiting for the refetch. */
  const remove = (deleted: DeleteSuggestion) => {
    queryClient.setQueryData<DeleteSuggestionsResponse>(queryKey, (current) =>
      current && {
        ...current,
        items: current.items.filter(
          (item) => item.service !== deleted.service || item.arrId !== deleted.arrId,
        ),
      },
    );
  };
  return { query, remove };
}

export function useDiskShareAdmin() {
  return useQuery({
    queryKey: ADMIN_KEY,
    queryFn: fetchDiskShareAdmin,
    staleTime: 30_000,
  });
}

export function useDiskShareSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) => updateDiskShareSettings({ enabled }),
    onSuccess: () => invalidateShares(queryClient),
    onError: (error) => {
      toast.error("Could not update download limits", { description: error.message });
    },
  });
}

export function useDiskShareLimit() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { profileId: string; limitBytes: number | null }) =>
      setDiskShareLimit(input.profileId, input.limitBytes),
    onSuccess: () => invalidateShares(queryClient),
    onError: (error) => {
      toast.error("Could not update download limits", { description: error.message });
    },
  });
}