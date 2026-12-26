// Counters are cumulative since the inbound RTP stream started. When `prev` is
// provided and counters advanced monotonically, return per-interval averages;
// fall back to cumulative averages on the first sample or after a counter reset.
export function getWebRTCVideoTiming(
  stats: Partial<RTCInboundRtpStreamStats>,
  prev?: Partial<RTCInboundRtpStreamStats>,
) {
  return {
    processingDelayMs: intervalAverage(
      stats.totalProcessingDelay,
      stats.framesDecoded,
      prev?.totalProcessingDelay,
      prev?.framesDecoded,
    ),
    decodeTimeMs: intervalAverage(
      stats.totalDecodeTime,
      stats.framesDecoded,
      prev?.totalDecodeTime,
      prev?.framesDecoded,
    ),
    jitterBufferMs: intervalAverage(
      stats.jitterBufferDelay,
      stats.jitterBufferEmittedCount,
      prev?.jitterBufferDelay,
      prev?.jitterBufferEmittedCount,
    ),
  };
}

function isValid(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0;
}

function intervalAverage(
  curSum: number | undefined,
  curCount: number | undefined,
  prevSum: number | undefined,
  prevCount: number | undefined,
) {
  if (!isValid(curSum) || !isValid(curCount)) return;
  if (
    isValid(prevSum) &&
    isValid(prevCount) &&
    curSum >= prevSum &&
    curCount >= prevCount
  ) {
    const deltaCount = curCount - prevCount;
    if (deltaCount <= 0) return;
    return ((curSum - prevSum) / deltaCount) * 1000;
  }
  return average(curSum, curCount);
}

function average(seconds: number | undefined, count: number | undefined) {
  if (!isValid(seconds) || !isValid(count) || count <= 0) return;
  return (seconds / count) * 1000;
}
