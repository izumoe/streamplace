import { useQuery } from "@tanstack/react-query";
import {
  resolveClipAccessMode,
  type DistributionClipPolicy,
} from "../lib/clip";
import { useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { useOAuthSession, useStreamplaceUrl } from "../lib/store/hooks";
import { originMatchesNode } from "../lib/streamplace-url";
import { fetchFollowingUser, useFollow } from "./use-follow";

export type ClipPermission = {
  allowed: boolean;
  needsLogin: boolean;
  reasonKey:
    | "clip-disabled-node"
    | "clip-disabled-streamer"
    | "clip-restricted-mods"
    | "clip-restricted-followers"
    | "clip-restricted-streamer-follows"
    | null;
};

const ALLOW: ClipPermission = {
  allowed: true,
  needsLogin: false,
  reasonKey: null,
};

const LOGIN_REQUIRED: ClipPermission = {
  allowed: true,
  needsLogin: true,
  reasonKey: null,
};

function deny(
  reasonKey: NonNullable<ClipPermission["reasonKey"]>,
): ClipPermission {
  return { allowed: false, needsLogin: false, reasonKey };
}

export function useClipPermission({
  streamerDid,
  distributionPolicy,
  isStreamer,
  canModClip = false,
}: {
  streamerDid?: string;
  distributionPolicy?: DistributionClipPolicy | null;
  isStreamer: boolean;
  canModClip?: boolean;
}): ClipPermission {
  const clipsEnabled = useStore((s) => s.clipsEnabled);
  const { did: viewerDid } = useSession();
  const oauthSession = useOAuthSession();
  const nodeUrl = useStreamplaceUrl();
  const mode = resolveClipAccessMode(distributionPolicy);

  const hasMatchingSession =
    Boolean(viewerDid) &&
    (!oauthSession ||
      originMatchesNode(nodeUrl, oauthSession.serverMetadata?.issuer));

  const canCheckFollow =
    clipsEnabled &&
    !isStreamer &&
    !canModClip &&
    hasMatchingSession &&
    Boolean(streamerDid);

  const viewerFollow = useFollow(
    canCheckFollow && mode === "followers" ? streamerDid : undefined,
  );

  const streamerFollowQuery = useQuery({
    queryKey: ["clip-follow", nodeUrl, viewerDid, streamerDid],
    enabled: canCheckFollow && mode === "streamerFollows",
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) =>
      fetchFollowingUser(nodeUrl, streamerDid!, viewerDid!, signal).then(
        Boolean,
      ),
  });

  if (!clipsEnabled) return deny("clip-disabled-node");
  if (isStreamer) return hasMatchingSession ? ALLOW : LOGIN_REQUIRED;
  if (mode === "off") return deny("clip-disabled-streamer");
  if (!hasMatchingSession) return LOGIN_REQUIRED;
  if (mode === "everyone" || canModClip) return ALLOW;
  if (mode === "mods") return deny("clip-restricted-mods");
  if (mode === "followers") {
    return viewerFollow.following ? ALLOW : deny("clip-restricted-followers");
  }
  if (mode === "streamerFollows") {
    return streamerFollowQuery.data
      ? ALLOW
      : deny("clip-restricted-streamer-follows");
  }
  return deny("clip-disabled-streamer");
}
