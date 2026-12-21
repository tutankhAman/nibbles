import { expect, test } from "bun:test";
import { symlinkSync, renameSync } from "node:fs";
import { loadAssets } from "./assets";
import { site } from "./fixtures/site";
import { shiftId } from "./fixtures/recording";

const url = (path: string) => new URL("http://127.0.0.1:8013" + path);
test("serve only indexed Vite assets and known dashboard routes", async () => {
  using web = site();
  web.put("assets/hidden-77ttirrr.js", "private");
  const get = loadAssets(web.root);
  web.put(web.entry.file, "replacement");
  for (const [path, mime] of [
    [web.entry.file, "javascript"],
    [web.entry.css[0], "text/css"],
    [web.entry.assets[0], "font/woff2"],
    [web.lazy.file, "javascript"],
  ]) {
    const response = get(url("/" + path));
    expect(response?.headers.get("content-type")).toContain(mime);
    expect(await response?.text()).toBe("asset " + path);
  }
  for (const path of [
    "/",
    "/settings",
    "/shifts",
    "/sample",
    "/shifts/" + shiftId + "/report",
    "/sample/shifts/" + shiftId + "/findings?limit=3",
  ]) {
    const response = get(url(path));
    expect(response?.headers.get("content-type")).toContain("text/html");
    expect(await response?.text()).toContain(web.entry.file);
  }
  for (const path of [
    "/other",
    "/v1/status",
    "/.vite/manifest.json",
    "/.vite/license.md",
    "/assets/hidden-77ttirrr.js",
    "/assets/../.env",
    "/assets/a%2fb.js",
    "/" + web.entry.file + "?code=bad",
    "/" + web.entry.file + ".map",
    "/shifts/no",
    "/?key=bad",
  ]) {
    expect(get(url(path))).toBeUndefined();
  }
});

test("refuse paths outside the asset set and unusable builds without disclosing the directory", () => {
  for (const file of [
    "../shared.js",
    "/assets/index.js",
    "assets/.env",
    "assets/nested/test-12345678.js",
    "assets/extra.txt",
    "assets/missing-12345678.css",
  ]) {
    using web = site();
    web.put(
      ".vite/manifest.json",
      JSON.stringify({ "index.html": { ...web.entry, file } }),
    );
    expect(() => loadAssets(web.root)).toThrow("Dashboard assets unavailable");
  }
  for (const bad of [
    "{}",
    "bad json",
    '{"index.html":{"file":"assets/demo.js"}}',
  ]) {
    using web = site();
    web.put(".vite/manifest.json", bad);
    expect(() => loadAssets(web.root)).toThrow("Dashboard assets unavailable");
  }
});

test("refuse symlinked manifests, entry points and asset directories", () => {
  for (const path of [
    ".vite",
    ".vite/manifest.json",
    "index.html",
    "assets",
    "assets/index-mvghD0Gr.js",
  ]) {
    using web = site();
    renameSync(web.file(path), web.file("hidden"));
    symlinkSync(web.file("hidden"), web.file(path));
    expect(() => loadAssets(web.root)).toThrow("Dashboard assets unavailable");
  }
});

test("shared imports and cycles resolve once, without exposing unrelated chunks", async () => {
  using web = site();
  const entry = { ...web.entry, imports: ["shared"], dynamicImports: [] };
  web.put("assets/other-12345678.js", "hidden");
  web.put(
    ".vite/manifest.json",
    JSON.stringify({
      "index.html": entry,
      shared: { ...web.lazy, imports: ["index.html"] },
      unused: { file: "assets/other-12345678.js" },
    }),
  );
  const get = loadAssets(web.root);
  expect(await get(url("/" + web.lazy.file))?.text()).toBe(
    "asset " + web.lazy.file,
  );
  expect(get(url("/assets/other-12345678.js"))).toBeUndefined();
});
