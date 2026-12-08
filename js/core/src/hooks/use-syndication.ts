import { useCallback, useEffect, useRef, useState } from "react";
import { place, type StreamplaceAgent } from "streamplace";

export type SyndicationState = "available" | "submitting" | "syndicated" | null;

// Admin-only syndication query/submit state shared between web and native UIs.
export function useSyndication({
  did,
  isAdmin,
  agent,
  onSuccess,
  onError,
}: {
  did: string;
  isAdmin: boolean;
  agent?: StreamplaceAgent | null;
  onSuccess?: () => void | Promise<void>;
  onError?: (err: unknown) => void;
}) {
  const repo = did as `did:${string}:${string}`;
  const [state, setState] = useState<SyndicationState>(null);
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    setState(null);
    if (!isAdmin || !agent) return;
    let mounted = true;
    agent.client
      .call(place.stream.broadcast.getSyndication, { repo })
      .then((res) => {
        if (mounted) setState(res.syndicated ? "syndicated" : "available");
      })
      .catch((err) => console.error("failed to get syndication state", err));
    return () => {
      mounted = false;
    };
  }, [isAdmin, agent, repo]);

  const syndicate = useCallback(async () => {
    if (!agent) return;
    setState("submitting");
    try {
      const res = await agent.client.call(place.stream.broadcast.syndicate, {
        repo,
      });
      setState(res.syndicated ? "syndicated" : "available");
      await onSuccessRef.current?.();
    } catch (e: unknown) {
      setState("available");
      onErrorRef.current?.(e);
    }
  }, [agent, repo]);

  return { state, syndicate };
}
