// @vitest-environment node
import * as Cmaf from "@moq/hang/cmaf";
import { Net } from "@moq/watch";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const UNSCALED = Net.Time.Timestamp.unscaled(0n);

function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const len = 8 + parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(len);
  const view = new DataView(out.buffer);
  view.setUint32(0, len);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let off = 8;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function encodeDataSegment(opts: {
  data: Uint8Array;
  timestamp: number;
  duration: number;
  keyframe: boolean;
  sequence: number;
  trackId?: number;
}): Uint8Array {
  const mfhd = new Uint8Array(8);
  new DataView(mfhd.buffer).setUint32(4, opts.sequence);
  const tfhd = new Uint8Array(8);
  const tfhdView = new DataView(tfhd.buffer);
  tfhdView.setUint32(0, 0x020000); // default-base-is-moof
  tfhdView.setUint32(4, opts.trackId ?? 1);
  const tfdt = new Uint8Array(8);
  new DataView(tfdt.buffer).setUint32(4, opts.timestamp);
  const trun = new Uint8Array(24);
  const trunView = new DataView(trun.buffer);
  trunView.setUint32(0, 0x000701); // data-offset + duration + size + flags
  trunView.setUint32(4, 1);
  trunView.setUint32(12, opts.duration);
  trunView.setUint32(16, opts.data.length);
  trunView.setUint32(20, opts.keyframe ? 0x02000000 : 0x01010000);
  const moof = box(
    "moof",
    box("mfhd", mfhd),
    box("traf", box("tfhd", tfhd), box("tfdt", tfdt), box("trun", trun)),
  );
  // Set trun data_offset (moof.length + 8 bytes for mdat header).
  new DataView(moof.buffer).setInt32(moof.length - 16, moof.length + 8);
  const mdat = box("mdat", opts.data);
  const segment = new Uint8Array(moof.length + mdat.length);
  segment.set(moof, 0);
  segment.set(mdat, moof.length);
  return segment;
}

const source = new Uint8Array(
  readFileSync(
    resolve(
      import.meta.dirname,
      "../../../../../test/fixtures/ertmp-green-av1.mp4",
    ),
  ),
);
const sequence = Uint8Array.from([
  0x0a, 0x0a, 0x00, 0x00, 0x00, 0x03, 0xb4, 0xff, 0x73, 0x6b, 0xe4, 0x01,
]);
const init = Cmaf.decodeInitSegment(source);
const key = Cmaf.decodeDataSegment(source, init, UNSCALED).find(
  (sample) => sample.keyframe,
)!;
const sequenceOffset = key.data.findIndex((_, offset) =>
  sequence.every((byte, index) => key.data[offset + index] === byte),
);
// The real fixture carries a sequence header in-band. RTMP sequence-start can
// move it to av1C, leaving a valid MP4 key sample without that repeated header.
expect(sequenceOffset).toBeGreaterThanOrEqual(0);
const withoutSequence = new Uint8Array(key.data.length - sequence.length);
withoutSequence.set(key.data.subarray(0, sequenceOffset));
withoutSequence.set(
  key.data.subarray(sequenceOffset + sequence.length),
  sequenceOffset,
);

it("restores AV1 initialization OBUs only for decode, preserving signed CMAF bytes and timing", () => {
  expect(init.description).toBeUndefined();
  expect(init.av1SequenceHeader).toEqual(sequence);
  const fragment = encodeDataSegment({
    data: withoutSequence,
    timestamp: init.timescale * 3,
    duration: init.timescale / 10,
    keyframe: true,
    sequence: 4,
    trackId: init.trackId,
  });
  const original = fragment.slice();
  const [decoded] = new Cmaf.Format(init).decode(fragment, UNSCALED);
  expect(decoded.payload.subarray(0, sequence.length)).toEqual(sequence);
  expect(decoded.payload.subarray(sequence.length)).toEqual(withoutSequence);
  expect(decoded.timestamp.asMicros()).toBe(3_000_000);
  expect(decoded.duration?.asMicros()).toBe(100_000);
  expect(decoded.keyframe).toBe(true);
  expect(fragment).toEqual(original);
});

it.each([
  { position: "after the temporal delimiter", data: key.data },
  {
    position: "at the start",
    data: Uint8Array.from([...sequence, ...withoutSequence]),
  },
])(
  "does not duplicate initialization already $position in an AV1 key sample",
  ({ data }) => {
    const fragment = encodeDataSegment({
      data,
      timestamp: 0,
      duration: init.timescale / 10,
      keyframe: true,
      sequence: 1,
    });
    expect(new Cmaf.Format(init).decode(fragment, UNSCALED)[0].payload).toEqual(
      data,
    );
  },
);

it("leaves AV1 delta payloads and other codecs unchanged", () => {
  const fragment = encodeDataSegment({
    data: withoutSequence,
    timestamp: 0,
    duration: init.timescale / 10,
    keyframe: false,
    sequence: 1,
  });
  expect(new Cmaf.Format(init).decode(fragment, UNSCALED)[0].payload).toEqual(
    withoutSequence,
  );
  const h264 = new Uint8Array(
    readFileSync(
      resolve(
        import.meta.dirname,
        "../../../../../test/fixtures/ertmp-red-h264.mp4",
      ),
    ),
  );
  const h264Init = Cmaf.decodeInitSegment(h264);
  const h264Key = Cmaf.decodeDataSegment(h264, h264Init, UNSCALED).find(
    (sample) => sample.keyframe,
  )!;
  const keyFragment = encodeDataSegment({
    data: h264Key.data,
    timestamp: 0,
    duration: h264Init.timescale / 10,
    keyframe: true,
    sequence: 1,
  });
  expect(
    new Cmaf.Format(h264Init).decode(keyFragment, UNSCALED)[0].payload,
  ).toEqual(h264Key.data);
});
