import { useQuery } from "@tanstack/react-query";
import { useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { useOAuthSession, useStreamplaceUrl } from "../lib/store/hooks";
import { fetchFollowingUser, useFollow } from "./use-follow";

export type ClipPermission = {
  allowed: boolean;
  needsLogin: boolean;
  reasonKey:
    | "clip-disabled-node"
    | "clip-disabled-streamer"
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

function originMatchesNode(
  nodeUrl: string,
  issuerUrl: string | undefined,
): boolean {
  if (!issuerUrl) return false;
  try {
    const node = new URL(nodeUrl);
    const issuer = new URL(issuerUrl);
    if (node.protocol === "http:" && node.hostname === "localhost") {
      node.hostname = "127.0.0.1";
    }
    if (issuer.protocol === "http:" && issuer.hostname === "localhost") {
      issuer.hostname = "127.0.0.1";
    }
    return node.origin === issuer.origin;
  } catch {
    return false;
  }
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
  const oauthSession = useOAuthSession();
  const nodeUrl = useStreamplaceUrl();
  const policy = clipPolicy || "on";

  const hasMatchingSession =
    Boolean(viewerDid) &&
    (!oauthSession ||
      originMatchesNode(nodeUrl, oauthSession.serverMetadata?.issuer));

  const canCheckFollow =
    clipsEnabled && !isStreamer && hasMatchingSession && Boolean(streamerDid);

  const viewerFollow = useFollow(
    canCheckFollow && policy === "following" ? streamerDid : undefined,
  );

  const streamerFollowQuery = useQuery({
    queryKey: ["clip-follow", nodeUrl, viewerDid, streamerDid],
    enabled: canCheckFollow && policy === "streamerFollows",
    staleTime: 30_000,
    queryFn: ({ signal }) =>
      fetchFollowingUser(nodeUrl, streamerDid!, viewerDid!, signal).then(
        Boolean,
      ),
  });

  if (!clipsEnabled) return deny("clip-disabled-node");
  if (isStreamer && hasMatchingSession) return ALLOW;
  if (policy === "off") return deny("clip-disabled-streamer");
  if (!hasMatchingSession) return LOGIN_REQUIRED;
  if (policy === "on") return ALLOW;
  if (policy === "following") {
    return viewerFollow.following ? ALLOW : deny("clip-restricted-followers");
  }
  if (policy === "streamerFollows") {
    return streamerFollowQuery.data
      ? ALLOW
      : deny("clip-restricted-streamer-follows");
  }
  return deny("clip-disabled-streamer");
}
