import { expect, test } from "bun:test";
import * as c from "./index";

test("SHA256 and canonical JSON identity", () => {
  expect(c.digest("abc")).toBe(
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  const item = { z: true, a: null };
  expect(c.fingerprint({ "2": [item, item], "10": 1 })).toBe(
    c.digest('{"10":1,"2":[{"a":null,"z":true},{"a":null,"z":true}]}'),
  );
  const cycle: unknown[] = [];
  cycle.push(cycle);
  for (const bad of [
    cycle,
    NaN,
    Infinity,
    undefined,
    1n,
    () => 1,
    Symbol(),
    new Date(),
    new Map(),
    Array(1),
    { [Symbol()]: 1 },
  ])
    expect(() => c.fingerprint({ bad })).toThrow();
});

const shiftId = "dad8490b-8159-47a2-92b8-e38d445b0364";
const inputDigest = "a".repeat(64);
const job = {
  version: 1 as const,
  shiftId,
  jobId: "trial:one.a-b_1",
  inputDigest,
};

test("target and module scope are pinned", () => {
  expect(c.targetSchema.parse(c.target)).toEqual(c.target);
  for (const key of Object.keys(c.target))
    expect(
      c.targetSchema.safeParse({ ...c.target, [key]: "other" }).success,
    ).toBeFalse();
  for (const name of ["a", "isAfter", "a" + "9".repeat(79)])
    expect(c.moduleName.parse(name)).toBe(name);
  for (const name of [
    "",
    "A",
    "../a",
    "a_b",
    "é",
    "a".repeat(81),
    "constructor",
    "toString",
    "hasOwnProperty",
    "__proto__",
  ])
    expect(c.moduleName.safeParse(name).success).toBeFalse();
});

test("shift bounds and trial restrictions", () => {
  const trial: c.Shift = {
    version: 1,
    shiftId,
    target: c.target,
    mode: "trial",
    output: "local",
    modules: ["isAfter"],
    durationSec: 300,
    requestLimit: 1,
    prLimit: 0,
  };
  expect(c.shiftSchema.parse(trial)).toEqual(trial);
  for (const invalid of [
    { extra: true },
    { version: 2 },
    { shiftId: "x" },
    { modules: [] },
    { modules: ["a", "b"] },
    { durationSec: 301 },
    { output: "draft" },
    { prLimit: 1 },
  ])
    expect(
      c.shiftSchema.safeParse({ ...trial, ...invalid }).success,
    ).toBeFalse();
  const shift: c.Shift = {
    ...trial,
    mode: "shift",
    output: "draft",
    durationSec: 86400,
    requestLimit: 10000,
    prLimit: 5,
    modules: ["a", "b"],
  };
  expect(c.shiftSchema.parse(shift)).toEqual(shift);
  for (const invalid of [
    { modules: ["a", "a"] },
    { modules: Array.from({ length: 301 }, (_, i) => `a${i}`) },
    { durationSec: 86401 },
    { durationSec: 0 },
    { requestLimit: 10001 },
    { requestLimit: 0 },
    { prLimit: 6 },
    { prLimit: -1 },
    { prLimit: 1.5 },
    { output: "local" },
  ])
    expect(
      c.shiftSchema.safeParse({ ...shift, ...invalid }).success,
    ).toBeFalse();
});

test("handoffs, events and operation keys are strict", () => {
  const handoff: c.Handoff = {
    ...job,
    role: "planner",
    attempt: 3,
    outcome: "started",
  };
  const event = {
    ...handoff,
    seq: 1,
    at: "2026-01-01T00:00:00Z",
    message: "ready",
  };
  expect(c.handoffSchema.parse(handoff)).toEqual(handoff);
  expect(c.handoffSchema.safeParse(event).success).toBeFalse();
  expect(c.eventSchema.parse(event)).toEqual(event);
  for (const invalid of [
    { attempt: 0 },
    { attempt: 4 },
    { role: "admin" },
    { outcome: "ok" },
    { jobId: "a b" },
    { jobId: "a".repeat(300) },
    { inputDigest: "A".repeat(64) },
    { seq: 0 },
    { at: "2026-01-01T00:00:00+01:00" },
    { message: "a\nb" },
    { message: "" },
    { message: "a".repeat(401) },
  ])
    expect(
      c.eventSchema.safeParse({ ...event, ...invalid }).success,
    ).toBeFalse();
  const op: c.Operation = {
    ...job,
    key: inputDigest,
    kind: "model",
    state: "uncertain",
  };
  expect(c.operationSchema.parse(op)).toEqual(op);
  for (const invalid of [
    { key: "abc" },
    { state: "done" },
    { kind: "push" },
    { jobId: "../x" },
  ])
    expect(
      c.operationSchema.safeParse({ ...op, ...invalid }).success,
    ).toBeFalse();
});

test("source paths and evidence use stable UTF-16 order regardless of locale", () => {
  const keys = ["\uE000", "a", "Z", "A", "Ä", "9", "𝄞"];
  const ordered = ["9", "A", "Z", "a", "Ä", "𝄞", "\uE000"];
  expect(keys.toSorted(c.compareCanonical)).toEqual(ordered);
  expect(c.compareCanonical("same", "same")).toBe(0);
  expect(
    c.fingerprint(Object.fromEntries(keys.map((key) => [key, true]))),
  ).toBe(
    c.digest(
      '{"9":true,"A":true,"Z":true,"a":true,"Ä":true,"𝄞":true,"\uE000":true}',
    ),
  );
});

test("workflow and replay share named zones including offset aliases", () => {
  for (const zone of [
    "UTC",
    "Asia/Kolkata",
    "Etc/GMT+5",
    "Australia/Lord_Howe",
    "America/New_York",
  ]) {
    expect(c.timeZone.parse(zone)).toBe(zone);
  }
  for (const zone of [
    "",
    "+05:30",
    "bad/TZ",
    "../UTC",
    "UTC\n",
    "Z".repeat(80),
  ]) {
    expect(c.timeZone.safeParse(zone).success).toBe(false);
  }
});

test("canonical artifact text hashes to the same identity as the original JSON", () => {
  const value = { z: "é", "2": { y: null, a: [false, 2] }, "10": true };
  const text = c.canonicalJson(value);
  expect(text).toBe('{"10":true,"2":{"a":[false,2],"y":null},"z":"é"}');
  expect(c.digest(text)).toBe(c.fingerprint(value));
  expect(() => c.canonicalJson({ missing: undefined })).toThrow();
});
