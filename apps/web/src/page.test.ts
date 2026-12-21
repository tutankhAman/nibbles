import { expect, test } from "bun:test";
import { routeFromURL } from "./page";

test("standalone samples never navigate to live paths", () => {
  for (const p of ["", "#/sample"]) {
    expect(routeFromURL(new URL("file:///demo.html" + p), true)).toEqual({
      view: "home",
      sample: true,
    });
  }
  for (const p of [
    "#/shifts",
    "#/sample/../settings",
    "#/sample#x",
    "#/sample/\\shifts",
  ]) {
    expect(routeFromURL(new URL("file:///demo.html" + p), true)).toBeNull();
  }
});

test("live navigation ignores a sample-looking hash as a route", () => {
  const origin = "http://127.0.0.1:4318";
  expect(routeFromURL(new URL("/shifts", origin), false)).toEqual({
    view: "history",
    sample: false,
  });
  expect(routeFromURL(new URL("/sample/shifts", origin), false)).toEqual({
    view: "history",
    sample: true,
  });
  expect(routeFromURL(new URL("/#/sample", origin), false)).toBeNull();
});
