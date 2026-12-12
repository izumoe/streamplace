// @vitest-environment node
import { Clock } from "@moq/watch";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it } from "vitest";

type Sample = {
  timestamp: number;
  sampleRate: number;
  numberOfFrames: number;
};

type Terminal = {
  span(sample: Sample): {
    timestamp: number;
    frameOffset: number;
    frames: number;
  };
  clear(preSkip?: number): void;
  update(
    read:
      | { kind: "frame"; group: bigint; frame: { timestamp: Clock.Duration } }
      | { kind: "gap" }
      | { kind: "end"; group: bigint; end: Clock.Duration },
    track: { isSkipped(start: bigint, end: bigint): boolean },
  ): boolean;
};

const track = { isSkipped: () => false };

// Exercise the actual pinned SDK bundle, including the temporary package patch.
const entry = createRequire(import.meta.url).resolve("@moq/watch");
const index = readFileSync(entry, "utf8");
const player = index.match(/from "\.\/(player-[^"]+\.js)"/)?.[1];
if (!player) throw new Error("MoQ player bundle not found");
const bundle = readFileSync(join(dirname(entry), player), "utf8");
const source = ts.createSourceFile(player, bundle, ts.ScriptTarget.Latest);
const terminals: ts.ClassExpression[] = [];
function findTerminal(node: ts.Node) {
  if (
    ts.isClassExpression(node) &&
    ["span", "clear", "update"].every((name) =>
      node.members.some(
        (member) =>
          member.name &&
          ts.isIdentifier(member.name) &&
          member.name.text === name,
      ),
    )
  )
    terminals.push(node);
  ts.forEachChild(node, findTerminal);
}
findTerminal(source);
if (terminals.length !== 1)
  throw new Error("MoQ audio terminal not found uniquely");
const AudioTerminal = runInNewContext(
  `(${terminals[0].getText(source)})`,
) as new () => Terminal;

function sample(timestamp: number, sampleRate = 48_000): Sample {
  return { timestamp, sampleRate, numberOfFrames: 1024 };
}

describe("MoQ decoded audio timing", () => {
  it("keeps millisecond-rounded AAC output contiguous without accumulating drift", () => {
    const terminal = new AudioTerminal();
    for (let i = 0; i < 3000; i++) {
      const exact = (i * 1024 * 1_000_000) / 48_000;
      const rounded = Math.round(exact / 1000) * 1000;
      expect(terminal.span(sample(rounded)).timestamp).toBe(Math.round(exact));
    }
  });

  it("preserves a real gap when timestamps have finer precision", () => {
    const terminal = new AudioTerminal();
    terminal.span(sample(0));
    expect(terminal.span(sample(21_833)).timestamp).toBe(21_833);
  });

  it("preserves a gap larger than timestamp rounding", () => {
    const terminal = new AudioTerminal();
    terminal.span(sample(0));
    expect(terminal.span(sample(25_000)).timestamp).toBe(25_000);
  });

  it("keeps rounded 44.1 kHz audio continuous", () => {
    const terminal = new AudioTerminal();
    for (let i = 0; i < 200; i++) {
      const exact = (i * 1024 * 1_000_000) / 44_100;
      const rounded = Math.round(exact / 1000) * 1000;
      expect(terminal.span(sample(rounded, 44_100)).timestamp).toBe(
        Math.round(exact),
      );
    }
  });

  it("preserves a one-millisecond gap in integral-duration packets", () => {
    const terminal = new AudioTerminal();
    terminal.span({ timestamp: 0, sampleRate: 48_000, numberOfFrames: 960 });
    expect(
      terminal.span({
        timestamp: 21_000,
        sampleRate: 48_000,
        numberOfFrames: 960,
      }).timestamp,
    ).toBe(21_000);
  });

  it("still trims decoded audio at the source endpoint", () => {
    const terminal = new AudioTerminal();
    terminal.span(sample(0));
    terminal.span(sample(21_000));
    terminal.update(
      { kind: "end", group: 1n, end: Clock.Duration.micros(60_000) },
      track,
    );
    expect(terminal.span(sample(43_000))).toEqual({
      timestamp: 42_667,
      frameOffset: 0,
      frames: 832,
    });
  });

  it("reanchors after a discontinuity and a sample-rate change", () => {
    const terminal = new AudioTerminal();
    terminal.span(sample(0));
    terminal.span(sample(21_000));
    terminal.update({ kind: "gap" }, track);
    expect(terminal.span(sample(43_000)).timestamp).toBe(43_000);
    expect(terminal.span(sample(66_000, 44_100)).timestamp).toBe(66_000);
  });
});
