// Fetches live streams via React Query with automatic 30s polling.
// Only active while a component that calls this hook is mounted,
// so navigating away from the home screen stops the requests.
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import type { place } from "streamplace";
import { useStore } from "../lib/store";

export type LivestreamView = place.stream.livestream.LivestreamView;

const REFETCH_INTERVAL = 30_000;

export function useLiveUsers() {
  const anonPDSAgent = useStore((state) => state.anonPDSAgent);
  const streamplaceUrl = useStore((state) => state.url);

  const getAgent = useCallback(async () => {
    if (anonPDSAgent) return anonPDSAgent;
    const { StreamplaceAgent } = await import("streamplace");
    return new StreamplaceAgent(streamplaceUrl);
  }, [anonPDSAgent, streamplaceUrl]);

  return useQuery({
    queryKey: ["liveUsers", streamplaceUrl],
    queryFn: async (): Promise<LivestreamView[]> => {
      const agent = await getAgent();
      const { place } = await import("streamplace");
      const result = await agent.client.call(place.stream.live.getLiveUsers, {
        limit: 50,
      });
      const streams = (result.streams ?? []) as LivestreamView[];
      return [...streams].sort(
        (a, b) => (b.viewerCount?.count ?? 0) - (a.viewerCount?.count ?? 0),
      );
    },
    refetchInterval: REFETCH_INTERVAL,
    refetchIntervalInBackground: false,
  });
}
