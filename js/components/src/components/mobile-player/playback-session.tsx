import { usePlaybackSessionLifecycle } from "@streamplace/core";
import { useEffect, useRef } from "react";
import { useLivestreamStoreOptional } from "../../livestream-store/use-store";
import {
  PlayerProtocol,
  PlayerStatus,
  usePlayerStore,
} from "../../player-store";
import { useDID } from "../../streamplace-store";
import { usePDSAgent } from "../../streamplace-store/xrpc";
import { srcToUrl } from "./shared";

// Pre-live playback: the streamer previewing their own stream needs their
// own playback session (an anonymous one opens published streams only).
// A playback error fetches the playlist once to learn why: 400/403 re-mints
// (with cooldown), 409 (evicted) waits for "Play here".
export function usePlaybackSession(src: string) {
  const myDid = useDID();
  const streamerDid = useLivestreamStoreOptional((x) => x.profile?.did);
  const agent = usePDSAgent();
  const setPlaybackSession = usePlayerStore((x) => x.setPlaybackSession);
  const elsewhere = usePlayerStore((x) => x.playbackStartedElsewhere);
  const setElsewhere = usePlayerStore((x) => x.setPlaybackStartedElsewhere);
  const setActions = usePlayerStore((x) => x.setPlaybackSessionActions);
  const failed = usePlayerStore(
    (x) => !!x.playbackSession && x.status === PlayerStatus.ERROR,
  );
  const selectedRendition = usePlayerStore((x) => x.selectedRendition);
  const { url } = srcToUrl({ src, selectedRendition }, PlayerProtocol.HLS);
  const urlRef = useRef(url);
  urlRef.current = url;
  const isMine =
    !!myDid && (src === myDid || (!!streamerDid && streamerDid === myDid));

  const { remint } = usePlaybackSessionLifecycle({
    enabled: isMine,
    pdsAgent: agent,
    elsewhere,
    onSidChange: setPlaybackSession,
    onElsewhereChange: setElsewhere,
    onActionsChange: setActions,
  });
  const remintRef = useRef(remint);
  remintRef.current = remint;

  useEffect(() => {
    if (!failed) return;
    const probed = urlRef.current;
    fetch(probed).then(
      (res) => {
        if (urlRef.current !== probed) return;
        if (res.status === 409) setElsewhere(true);
        else if (res.status === 400 || res.status === 403) remintRef.current();
      },
      () => {},
    );
  }, [failed, setElsewhere]);
}
