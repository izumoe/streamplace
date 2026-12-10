import { useEffect, useState } from "react";

export const STORYBOARD_PREVIEW_MAX_WIDTH = 160;
export const STORYBOARD_PREVIEW_MAX_HEIGHT = 120;

// place.stream.playback.getVideoStoryboard's output.
export type VodStoryboard = {
  interval: number;
  offsetMs?: number;
  width: number;
  height: number;
  cols: number;
  rows: number;
  count: number;
  sheets: string[];
};

export function storyboardFrameAt(sb: VodStoryboard, time: number) {
  const perSheet = sb.cols * sb.rows;
  const at = Math.max(0, time) + (sb.offsetMs ?? 0) / 1000;
  const index = Math.max(
    0,
    Math.min(sb.count - 1, Math.floor(at / sb.interval)),
  );
  const sheetIndex = Math.min(
    sb.sheets.length - 1,
    Math.floor(index / perSheet),
  );
  const localIndex = index - sheetIndex * perSheet;
  return {
    sheetUrl: sb.sheets[sheetIndex],
    col: localIndex % sb.cols,
    row: Math.floor(localIndex / sb.cols),
  };
}

export function previewCardSize(sb: VodStoryboard) {
  const scale = Math.min(
    STORYBOARD_PREVIEW_MAX_WIDTH / sb.width,
    STORYBOARD_PREVIEW_MAX_HEIGHT / sb.height,
  );
  return {
    width: Math.round(sb.width * scale),
    height: Math.round(sb.height * scale),
  };
}

export function extractVideoUriFromSrc(src: string): string | null {
  if (!src) return null;
  if (src.startsWith("at://")) return src;
  try {
    const url = new URL(src, "http://placeholder.invalid");
    const uri = url.searchParams.get("uri");
    return uri && uri.startsWith("at://") ? uri : null;
  } catch {
    return null;
  }
}

// A video without a storyboard yet gets one generated; ask again meanwhile.
const STORYBOARD_RETRY_MS = 5000;
const STORYBOARD_TRIES = 12;

export function useVodStoryboard(
  node: string,
  mode: string,
  src: string,
  override?: VodStoryboard | null,
  onPrefetch?: (sheets: string[]) => void,
): VodStoryboard | null {
  const [loaded, setLoaded] = useState<VodStoryboard | null>(null);
  const uri = extractVideoUriFromSrc(src);

  useEffect(() => {
    if (override !== undefined || mode !== "vod" || !uri) {
      setLoaded(null);
      return;
    }
    const ac = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const base = node.replace(/\/+$/, "");
    const load = () =>
      fetch(
        `${base}/xrpc/place.stream.playback.getVideoStoryboard?uri=${encodeURIComponent(uri)}`,
        { signal: ac.signal },
      )
        .then((res) => {
          if (res.status === 404 && ++tries < STORYBOARD_TRIES) {
            retry = setTimeout(load, STORYBOARD_RETRY_MS);
            return null;
          }
          return res.ok ? (res.json() as Promise<VodStoryboard>) : null;
        })
        .then((data) => {
          if (ac.signal.aborted) return;
          if (
            !data ||
            !Array.isArray(data.sheets) ||
            data.sheets.length === 0 ||
            data.interval <= 0 ||
            data.cols <= 0 ||
            data.rows <= 0 ||
            data.count <= 0
          ) {
            setLoaded(null);
            return;
          }
          const sheets = data.sheets.map((url) =>
            url.startsWith("/") ? base + url : url,
          );
          setLoaded({ ...data, sheets });
          onPrefetch?.(sheets);
        })
        .catch(() => {
          if (!ac.signal.aborted) setLoaded(null);
        });
    load();
    return () => {
      ac.abort();
      clearTimeout(retry);
    };
  }, [mode, uri, node, override]);

  return override !== undefined ? override : loaded;
}
