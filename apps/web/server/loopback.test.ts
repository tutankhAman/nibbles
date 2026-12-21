import { expect, test } from "bun:test";
import { Loopback } from "./loopback";

const host = "127.0.0.1:3757";
const origin = "http://" + host;
const guard = new Loopback(3757);

function request(
  method = "GET",
  headers: Record<string, string> = {},
  path = "/v1/session",
) {
  return new Request(origin + path, { method, headers: { host, ...headers } });
}

test("the asset guard binds one exact loopback origin and port", () => {
  for (const port of [-1, 0, 1.5, Number.NaN, 65536]) {
    expect(() => new Loopback(port)).toThrow();
  }
  expect(
    guard.local(request("GET", { "sec-fetch-site": "none" }, "/")),
  ).toBeTrue();
  expect(
    guard.local(
      request(
        "GET",
        { origin, "sec-fetch-site": "same-origin" },
        "/assets/icon.svg",
      ),
    ),
  ).toBeTrue();
  for (const headers of [
    { host: "localhost:3757" },
    { host: "127.0.0.1:3758" },
    { host: "127.0.0.1:3757, 127.0.0.1:3757" },
    { origin: "null" },
    { origin: origin + "/" },
    { origin: origin + ", " + origin },
    { origin: "http://127.0.0.1:3758" },
    { origin: "https://127.0.0.1:3757" },
    { origin: "http://127.0.0.1.evil.invalid:3757" },
    { "sec-fetch-site": "same-site" },
    { "sec-fetch-site": "cross-site" },
    { "x-forwarded-host": host },
    { "x-forwarded-for": "127.0.0.1" },
    { forwarded: "host=" + host },
    { authorization: "none" },
    { "Proxy-Authorization": "none" },
    { "transfer-encoding": "chunked" },
    { "x-real-ip": "127.0.0.1" },
  ] as Record<string, string>[]) {
    expect(guard.local(request("GET", headers))).toBeFalse();
  }
  const url = origin + "/v1/session";
  expect(guard.local(new Request(url))).toBeFalse();
  expect(
    guard.local(new Request("blob:" + url, { headers: { host } })),
  ).toBeFalse();
  expect(
    new Loopback(80).local(
      new Request("http://127.0.0.1/", { headers: { host: "127.0.0.1" } }),
    ),
  ).toBeTrue();
  expect(
    guard.local(
      new Request("http://localhost:3757/v1/session", { headers: { host } }),
    ),
  ).toBeFalse();
  expect(
    guard.local(new Request(url + "#x", { headers: { host } })),
  ).toBeFalse();
  expect(
    guard.local(
      new Request(url, { headers: { host }, signal: AbortSignal.abort() }),
    ),
  ).toBeFalse();
});

test("only same-origin JSON writes and safe API reads pass", () => {
  const write = { origin, "content-type": "application/json" };
  expect(guard.api(request())).toBeTrue();
  expect(
    guard.api(request("GET", { origin }, "/v1/shifts?after=9")),
  ).toBeTrue();
  expect(guard.api(request("POST", write))).toBeTrue();
  expect(
    guard.api(
      request("PUT", {
        origin,
        "content-type": "Application/JSON; charset=UTF-8",
      }),
    ),
  ).toBeTrue();
  for (const r of [
    request("DELETE", write),
    request("OPTIONS", write),
    request("HEAD", write),
    request("GET", { "sec-fetch-site": "none" }),
    request("GET", { "content-encoding": "gzip" }),
    request("GET", { "content-length": "1" }),
    request("GET", {}, "/assets/a.js"),
    request("GET", {}, "/v1"),
    request("GET", {}, "/v1/%2fcontrol"),
    request("GET", {}, "/v1//control"),
    request("POST", { "content-type": "application/json" }),
    request("POST", { origin }),
    request("POST", { origin, "content-type": "text/plain" }),
    request("POST", {
      origin,
      "content-type": "application/json; charset=latin1",
    }),
    request("POST", { ...write, "content-encoding": "gzip" }),
    request("POST", { ...write, "content-length": "1, 1" }),
    request("POST", { ...write, "content-length": "-1" }),
    request("POST", { ...write, "content-length": "1e3" }),
    request("POST", { ...write, origin: "http://127.0.0.1:3758" }),
  ])
    expect(guard.api(r)).toBeFalse();
  const duplicate = request("POST", write);
  duplicate.headers.append("content-type", "application/json");
  expect(guard.api(duplicate)).toBeFalse();
});

test("issue or clear a host-only HTTP cookie scoped to this API", () => {
  const token = "a".repeat(64);
  const value = guard.cookie(token, 3600);
  expect(value).toStartWith("nibbles_3757=" + token + ";");
  for (const attribute of [
    "Path=/v1",
    "HttpOnly",
    "SameSite=Strict",
    "Max-Age=3600",
  ])
    expect(value.split("; ")).toContain(attribute);
  expect(value.toLowerCase()).not.toContain("domain");
  const cleared = guard.cookie(null, 3600);
  expect(cleared).toContain("nibbles_3757=;");
  expect(cleared).toContain("Max-Age=0");
  expect(() => guard.cookie("x; Domain=example.invalid", 12)).toThrow();
  for (const seconds of [0, -1, 1.5, Infinity, 43201])
    expect(() => guard.cookie(token, seconds)).toThrow();
});

test("cookie parsing rejects ambiguity and keeps other loopback sessions separate", () => {
  const name = "nibbles_3757";
  const token = "b".repeat(64);
  const valid = name + "=" + token;
  const parse = (cookie: string) => guard.token(request("GET", { cookie }));
  expect(parse(valid)).toBe(token);
  expect(parse("other=y; " + valid + "; nibbles_8000=" + token)).toBe(token);
  expect(guard.token(request())).toBeUndefined();
  for (const bad of [
    valid + "; " + valid,
    valid + ", " + valid,
    valid + "; " + name + "=",
    name + " =bad; " + valid,
    name + "= " + token,
    name + "=" + token.toUpperCase(),
    name + '="' + token + '"',
    name + "=%61",
    "nibbles_37570=" + token,
    "nibbles_3758=" + token,
    "a=" + "a".repeat(8192) + "; " + valid,
  ])
    expect(parse(bad)).toBeUndefined();
  const duplicate = request("GET", { cookie: valid });
  duplicate.headers.append("cookie", valid);
  expect(guard.token(duplicate)).toBeUndefined();
});
