import { expect, test } from "bun:test";
import { pathFor, readLocation, type Route } from "./routes";

const shiftId = "123e4567-e89b-42d3-a456-426614174000";
const mutationId = "abcdef01".repeat(8);
const shift = `/shifts/${shiftId}`;
const findings = `${shift}/findings`;
const proof = `${findings}/3/${mutationId}`;
const defaults = { offset: 0, limit: 25 };
const query = {
  offset: 50,
  limit: 100,
  module: "isWithinInterval",
  metric: "review",
  outcome: "Survived",
  review: "ready",
} as const;
const read = (path: string) =>
  readLocation(new URL(path, "https://example.test"));

for (const sample of [false, true]) {
  const prefix = sample ? "/sample" : "";
  const home = prefix || "/";
  test(`roundtrip every view: ${home}`, () => {
    const cases: [string, Route][] = [
      [home, { sample, view: "home" }],
      [`${prefix}/shifts`, { sample, view: "history" }],
      [`${prefix}/settings`, { sample, view: "settings" }],
      [prefix + shift, { sample, view: "shift", shiftId }],
      [`${prefix}${shift}/report`, { sample, view: "report", shiftId }],
      [
        prefix + findings,
        { sample, view: "findings", shiftId, query: defaults },
      ],
      [
        prefix + proof,
        {
          sample,
          view: "proof",
          shiftId,
          slot: 3,
          mutationId,
          query: defaults,
        },
      ],
    ];
    for (const [path, route] of cases) {
      expect(read(path)).toEqual(route);
      expect(pathFor(route).split("?")[0]).toBe(path);
      expect(read(pathFor(route))).toEqual(route);
    }
    expect(read(`${home}#workspace`)).toEqual({ sample, view: "home" });
  });

  test(`preserve filters and paging: ${home}`, () => {
    const params =
      "offset=50&limit=100&module=isWithinInterval&metric=review&outcome=Survived&review=ready";
    const cases: [string, Route][] = [
      [findings, { sample, view: "findings", shiftId, query }],
      [proof, { sample, view: "proof", shiftId, slot: 3, mutationId, query }],
    ];
    for (const [path, route] of cases) {
      expect(read(`${prefix}${path}?${params}`)).toEqual(route);
      expect(read(pathFor(route))).toEqual(route);
    }
  });

  test(`reject malformed paths: ${home}`, () => {
    for (const path of [
      "/unknown",
      "/shifts//report",
      "/shifts/not-a-uuid",
      "/shifts/report",
      `${shift}/unknown`,
      `${shift}/report/extra`,
      `${findings}/3`,
      `${findings}//${mutationId}`,
      `${findings}/-1/${mutationId}`,
      `${findings}/1.5/${mutationId}`,
      `${findings}/3/${mutationId.slice(1)}`,
      `${findings}/3/${mutationId.toUpperCase()}`,
      `${findings}/3/${"g".repeat(64)}`,
      `${proof}/extra`,
    ])
      expect(read(prefix + path)).toBeNull();
  });

  test(`reject invalid query parameters: ${home}`, () => {
    for (const params of [
      "offset=1&offset=2",
      "module=foo&module=foo",
      "rawSecret=private",
      "offset=-1",
      "offset=1.5",
      `offset=${Number.MAX_SAFE_INTEGER + 1}`,
      "limit=-1",
      "limit=0",
      "limit=1.5",
      "limit=101",
      "outcome=unknown",
      "module=bad-name",
      "module=constructor",
      "module=toString",
      "review=unknown",
      "metric=unknown",
      "__proto__=x",
      "prototype=x",
    ]) {
      for (const path of [findings, proof])
        expect(read(`${prefix}${path}?${params}`)).toBeNull();
    }
    expect(read(`${home}?rawSecret=private`)).toBeNull();
  });
}

test("live pairing has its own path and never accepts a code in the URL", () => {
  expect(read("/pair")).toEqual({ sample: false, view: "home", pair: true });
  expect(pathFor({ sample: false, view: "home", pair: true })).toBe("/pair");
  expect(read("/pair?code=private")).toBeNull();
  expect(read("/sample/pair")).toBeNull();
});
