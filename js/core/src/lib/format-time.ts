export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (h > 0) return `${h}:${pad(m)}:${pad(sec)}`;
  return `${m}:${pad(sec)}`;
}

export function clampPlaybackRate(rate: number): number {
  return Math.max(0.25, Math.min(2, rate));
}

export function clampSeekTime(time: number, duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return Math.max(0, Math.min(duration, time));
}

export function clampPreviewLeft(
  x: number,
  containerWidth: number,
  previewWidth: number,
  margin = 0,
): number {
  return Math.max(
    margin,
    Math.min(
      Math.max(margin, containerWidth - margin - previewWidth),
      x - previewWidth / 2,
    ),
  );
}
