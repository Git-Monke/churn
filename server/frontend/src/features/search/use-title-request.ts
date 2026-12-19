import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { createRequest, fetchRequestOptions } from "@/api/client";
import type {
  CreateRequestInput,
  DiscoverResponse,
  SearchResponse,
} from "@/api/types";
import { useRequestDefaults } from "@/features/search/use-request-defaults";

export interface RequestableResult {
  key: string;
  kind: "movie" | "series";
  title: string;
  year?: number;
  tmdbId?: number;
  tvdbId?: number;
  imdbId?: string;
}

interface RequestMutationVariables {
  input: CreateRequestInput;
  result: RequestableResult;
}

export function useTitleRequest() {
  const queryClient = useQueryClient();
  const [requestErrors, setRequestErrors] = useState<Record<string, string>>({});
  const [requestLinks, setRequestLinks] = useState(() =>
    queryClient.getQueryData<Record<string, string>>(["search-request-links"]) ?? {},
  );

  const optionsQuery = useQuery({
    queryKey: ["request-options"],
    queryFn: fetchRequestOptions,
    staleTime: 5 * 60_000,
  });
  const defaults = useRequestDefaults(optionsQuery.data);

  const requestMutation = useMutation({
    mutationFn: ({ input }: RequestMutationVariables) => createRequest(input),
    onSuccess: (data, variables) => {
      const key = requestKey(variables.input);
      const href = data.id === undefined ? undefined : data.service === "sonarr"
        ? `#/library/show/sonarr/${data.id}`
        : `#/library/movie/radarr/${data.id}`;
      if (href) {
        const links = queryClient.setQueryData<Record<string, string>>(
          ["search-request-links"],
          (previous) => ({ ...previous, [key]: href }),
        );
        if (links) setRequestLinks(links);
      }
      if (data.status === "added") {
        toast.success(`Requested ${formatTitle(data.title, data.year)}`, {
          description:
            "Added to the library. Searching for releases in the background.",
        });
      } else {
        toast.info(`${formatTitle(data.title, data.year)} is already requested`);
      }
      if (href) window.location.hash = href;
      queryClient.setQueriesData<SearchResponse>({ queryKey: ["search"] }, (current) =>
        current
          ? {
              ...current,
              results: current.results.map((result) =>
                result.key === key ? { ...result, inLibrary: true } : result,
              ),
            }
          : current,
      );
      queryClient.setQueriesData<DiscoverResponse>({ queryKey: ["discover"] }, (current) =>
        current
          ? {
              ...current,
              results: current.results.map((result) =>
                result.key === key
                  ? { ...result, inLibrary: true, ...(href ? { libraryHref: href } : {}) }
                  : result,
              ),
            }
          : current,
      );
      void queryClient.invalidateQueries({ queryKey: ["search"] });
      void queryClient.invalidateQueries({ queryKey: ["discover"] });
      void queryClient.invalidateQueries({ queryKey: ["status"] });
      void queryClient.invalidateQueries({ queryKey: ["activity"] });
      void queryClient.invalidateQueries({ queryKey: ["requested-library"] });
    },
    onError: (error, { result }) => reportRequestError(result.key, error.message),
  });

  const requestingKey =
    requestMutation.isPending && requestMutation.variables
      ? requestKey(requestMutation.variables.input)
      : null;

  function reportRequestError(key: string, message: string) {
    setRequestErrors((errors) => ({ ...errors, [key]: message }));
  }

  function handleRequest(result: RequestableResult) {
    if (requestMutation.isPending) return;
    const service = result.kind === "movie" ? "radarr" : "sonarr";
    const serviceOptions = optionsQuery.data?.services[service];
    if (serviceOptions && serviceOptions.state !== "ok") {
      reportRequestError(result.key, serviceOptions.detail ?? `${service === "sonarr" ? "Sonarr" : "Radarr"} is not ready.`);
      return;
    }

    const serviceDefaults = defaults[service];
    if (
      serviceDefaults.qualityProfileId === undefined ||
      !serviceDefaults.rootFolderPath
    ) {
      reportRequestError(result.key, "Choose a quality profile and root folder in Request options, then retry.");
      return;
    }

    const options = {
      qualityProfileId: serviceDefaults.qualityProfileId,
      rootFolderPath: serviceDefaults.rootFolderPath,
    };
    let input: CreateRequestInput;

    if (result.kind === "movie") {
      if (result.tmdbId !== undefined) {
        input = { kind: "movie", tmdbId: result.tmdbId, options };
      } else if (result.imdbId !== undefined) {
        input = { kind: "movie", imdbId: result.imdbId, options };
      } else {
        reportRequestError(result.key, "This movie cannot be requested because it has no TMDB ID or IMDb ID.");
        return;
      }
    } else {
      if (result.tvdbId !== undefined) {
        input = { kind: "series", tvdbId: result.tvdbId, options };
      } else if (result.imdbId !== undefined) {
        input = { kind: "series", imdbId: result.imdbId, options };
      } else {
        reportRequestError(result.key, "This series cannot be requested because it has no TVDB ID or IMDb ID.");
        return;
      }
    }

    setRequestErrors((errors) => {
      const next = { ...errors };
      delete next[result.key];
      return next;
    });
    requestMutation.mutate({ input, result });
  }

  return {
    requestLinks,
    requestErrors,
    requestingKey,
    requestDisabled: optionsQuery.isLoading || requestMutation.isPending,
    handleRequest,
  };
}

function requestKey(input: CreateRequestInput): string {
  return input.kind === "movie"
    ? `movie:${input.tmdbId ?? input.imdbId}`
    : `series:${input.tvdbId ?? input.imdbId}`;
}

function formatTitle(title: string, year?: number): string {
  return year ? `${title} (${year})` : title;
}
