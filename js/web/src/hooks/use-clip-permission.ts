import { useQuery } from "@tanstack/react-query";
import { useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { useStreamplaceUrl } from "../lib/store/hooks";
import { useFollow } from "./use-follow";

export type ClipPermission = {
  allowed: boolean;
  needsLogin: boolean;
  loading: boolean;
  reasonKey:
    | "clip-disabled-node"
    | "clip-disabled-streamer"
    | "clip-restricted-followers"
    | "clip-restricted-streamer-follows"
    | null;
};

async function checkFollow(
  nodeUrl: string,
  userDID: string,
  subjectDID: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const params = new URLSearchParams({ userDID, subjectDID });
  const res = await fetch(
    `${nodeUrl}/xrpc/place.stream.graph.getFollowingUser?${params.toString()}`,
    { credentials: "include", signal },
  );
  if (!res.ok) return false;
  const data: { follow?: { uri?: string } } = await res.json();
  return Boolean(data.follow?.uri);
}

export function useClipPermission({
  streamerDid,
  clipPolicy,
  isStreamer,
}: {
  streamerDid?: string;
  clipPolicy?: string;
  isStreamer: boolean;
}): ClipPermission {
  const clipsEnabled = useStore((s) => s.clipsEnabled);
  const { did: viewerDid } = useSession();
  const nodeUrl = useStreamplaceUrl();
  const policy = clipPolicy || "on";

  const needsViewerFollow =
    clipsEnabled &&
    !isStreamer &&
    Boolean(viewerDid) &&
    Boolean(streamerDid) &&
    policy === "following";
  const viewerFollow = useFollow(needsViewerFollow ? streamerDid : undefined);

  const needsStreamerFollow =
    clipsEnabled &&
    !isStreamer &&
    Boolean(viewerDid) &&
    Boolean(streamerDid) &&
    policy === "streamerFollows";

  const streamerFollowQuery = useQuery({
    queryKey: ["clip-follow", nodeUrl, policy, viewerDid, streamerDid],
    enabled: needsStreamerFollow,
    staleTime: 30_000,
    queryFn: ({ signal }) =>
      checkFollow(nodeUrl, streamerDid!, viewerDid!, signal),
  });

  if (!clipsEnabled) {
    return {
      allowed: false,
      needsLogin: false,
      loading: false,
      reasonKey: "clip-disabled-node",
    };
  }
  if (isStreamer) {
    return {
      allowed: true,
      needsLogin: false,
      loading: false,
      reasonKey: null,
    };
  }
  if (policy === "off") {
    return {
      allowed: false,
      needsLogin: false,
      loading: false,
      reasonKey: "clip-disabled-streamer",
    };
  }
  if (!viewerDid) {
    return { allowed: true, needsLogin: true, loading: false, reasonKey: null };
  }
  if (policy === "on") {
    return {
      allowed: true,
      needsLogin: false,
      loading: false,
      reasonKey: null,
    };
  }
  if (policy === "following") {
    if (viewerFollow.loading) {
      return {
        allowed: false,
        needsLogin: false,
        loading: true,
        reasonKey: "clip-restricted-followers",
      };
    }
    if (viewerFollow.following) {
      return {
        allowed: true,
        needsLogin: false,
        loading: false,
        reasonKey: null,
      };
    }
    return {
      allowed: false,
      needsLogin: false,
      loading: false,
      reasonKey: "clip-restricted-followers",
    };
  }
  if (policy === "streamerFollows") {
    if (streamerFollowQuery.isLoading) {
      return {
        allowed: false,
        needsLogin: false,
        loading: true,
        reasonKey: "clip-restricted-streamer-follows",
      };
    }
    if (streamerFollowQuery.data) {
      return {
        allowed: true,
        needsLogin: false,
        loading: false,
        reasonKey: null,
      };
    }
    return {
      allowed: false,
      needsLogin: false,
      loading: false,
      reasonKey: "clip-restricted-streamer-follows",
    };
  }
  return {
    allowed: false,
    needsLogin: false,
    loading: false,
    reasonKey: "clip-disabled-streamer",
  };
}
