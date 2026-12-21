import { expect, test } from "bun:test";
import { markdown, projectReport, textReport } from "../../runner/src/report";
import { recording } from "../../runner/src/report/recordings";
import { RunnerError } from "../../runner/src/rpc/protocol";
import { displayReport } from "./display-report";

const recovery = recording();
const { report } = projectReport(recovery.input);
const id = report.shiftId;
const argv = ["report", id];
const hidden = "private diagnostics";
function capture(signal?: AbortSignal) {
  const out: string[] = [],
    err: string[] = [];
  const io = {
    out: (line: string) => out.push(line),
    progress: (line: string) => err.push(line),
    signal,
  };
  return { out, err, io };
}

for (const example of ["recovery", "draft"] as const) {
  test(`the ${example} report matches the dashboard, plain text and Markdown byte for byte`, async () => {
    const { input } = recording(example);
    const { report } = projectReport(input);
    const command = ["report", report.shiftId];
    for (const [args, expected] of [
      [command, textReport(report)],
      [[...command, "--markdown"], markdown(report)],
      [["--json", ...command], JSON.stringify(report) + "\n"],
    ] as const) {
      const stop = new AbortController();
      const { out, err, io } = capture(stop.signal);
      const seen: string[] = [];
      const code = await displayReport(args, io, async (shiftId, signal) => {
        expect(signal).toBe(stop.signal);
        seen.push(shiftId);
        return report;
      });
      expect(code).toBe(0);
      expect(seen).toEqual([report.shiftId]);
      expect(out.join("\n") + "\n").toBe(expected);
      expect(out.every((line) => !line.includes("\n"))).toBeTrue();
      if (args.includes("--json")) expect(out).toHaveLength(1);
      expect(err).toBeEmpty();
    }
  });
}

test("invalid options never reach the reader", async () => {
  let calls = 0;
  for (const args of [
    [],
    ["report"],
    ["logs", id],
    ["report", "invalid"],
    [...argv, "--live"],
    [...argv, "--json", "--markdown"],
    [...argv, "--json", "--json"],
    [...argv, "--markdown", "--markdown"],
    [...argv, "--follow"],
    [...argv, id],
  ]) {
    const { out, err, io } = capture();
    expect(await displayReport(args, io, async () => ++calls)).toBe(1);
    if (args.includes("--json")) {
      expect(err).toBeEmpty();
      expect(out).toEqual(['{"error":"Invalid runner request"}']);
    } else {
      expect(out).toBeEmpty();
      expect(err).toEqual(["Nibbles · Invalid runner request"]);
    }
  }
  expect(calls).toBe(0);
});

test("wrong shift, invalid totals and untrusted diagnostics never escape", async () => {
  const foreign = projectReport(recording("draft").input).report;
  for (const read of [
    async () => foreign,
    async () => ({ ...report, remaining: 42 }),
    async () => ({ ...report, version: 2 }),
    async () => ({ ...report, hidden }),
    async () => {
      throw Error(hidden);
    },
  ]) {
    const { out, err, io } = capture();
    expect(await displayReport([...argv, "--json"], io, read)).toBe(1);
    expect(out).toEqual(['{"error":"Runner operation failed"}']);
    expect(err).toBeEmpty();
  }
  const { out, err, io } = capture();
  const unavailable = new RunnerError("unavailable");
  unavailable.message = hidden;
  expect(
    await displayReport(argv, io, async () => {
      throw unavailable;
    }),
  ).toBe(1);
  expect(out).toBeEmpty();
  expect(err).toEqual(["Nibbles · Runner unavailable"]);
});

test("cancellation prevents reads and interrupts an unresponsive report", async () => {
  for (const active of [false, true]) {
    const control = new AbortController();
    const { io, out, err } = capture(control.signal);
    if (!active) control.abort(Error(hidden));
    let started = false;
    const pending = displayReport(argv, io, async () => {
      started = true;
      control.abort(Error(hidden));
      return new Promise(() => {});
    });
    expect(await pending).toBe(1);
    expect(started).toBe(active);
    expect(out).toBeEmpty();
    expect(err).toEqual(["Nibbles · Operation aborted"]);
  }
});
