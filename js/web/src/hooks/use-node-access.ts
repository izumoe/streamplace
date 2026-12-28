import { useQuery } from "@tanstack/react-query";
import {
  useOAuthSession,
  usePDSAgent,
  useStreamplaceUrl,
} from "../lib/store/hooks";
import { originMatchesNode } from "../lib/streamplace-url";

export function useNodeAccess() {
  const agent = usePDSAgent();
  const session = useOAuthSession();
  const did = session?.did;
  const url = useStreamplaceUrl();
  const nodeMatchesSession = originMatchesNode(
    url,
    session?.serverMetadata?.issuer,
  );
  const status = useQuery({
    queryKey: ["node-access", url, did ?? null],
    enabled: !!agent && !!did && nodeMatchesSession,
    retry: false,
    queryFn: async () => {
      if (!agent || !nodeMatchesSession)
        throw new Error("Sign in to manage node access.");
      const { place } = await import("streamplace");
      return agent.client.call(place.stream.access.getStatus, {});
    },
  });
  const isAdmin =
    !!agent &&
    !!did &&
    nodeMatchesSession &&
    status.data?.capabilities.some(
      (capability) => capability.capability === "admin" && capability.allowed,
    ) === true;
  return { ...status, isAdmin, nodeMatchesSession };
}
