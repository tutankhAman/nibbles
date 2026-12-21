import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { readLocation } from "../src/routes";

const KiB = 1024;
const MiB = 1024 * KiB;
const MAX_MANIFEST = 512 * KiB;
const MAX_HTML = 1 * MiB;
const MAX_ASSET = 8 * MiB;
const MAX_TOTAL = 32 * MiB;
const MAX_FILES = 512;
const MAX_CHUNKS = 1024;

const names = z.array(z.string().min(1).max(1024)).max(MAX_FILES);
const chunk = z.object({
  file: z.string(),
  isEntry: z.boolean().optional(),
  css: names.optional(),
  assets: names.optional(),
  imports: names.optional(),
  dynamicImports: names.optional(),
});
const manifestSchema = z.record(z.string(), chunk);

const mime = {
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  woff2: "font/woff2",
} as const;

const assetName =
  /^assets\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}\.(js|css|woff2)$/;

type Resource = { bytes: Uint8Array<ArrayBuffer>; type: string };

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid build");
}

function bundleReader(root: string) {
  check(root && fs.lstatSync(root).isDirectory());
  const base = fs.realpathSync(root);
  for (const dir of [".vite", "assets"])
    check(fs.lstatSync(path.join(base, dir)).isDirectory());
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const flags = O_RDONLY | O_NOFOLLOW | O_NONBLOCK;
  let remaining = MAX_TOTAL;
  return function read(
    relative: string,
    limit: number,
  ): Uint8Array<ArrayBuffer> {
    const filename = path.join(base, relative);
    const before = fs.lstatSync(filename);
    check(before.isFile() && before.nlink === 1);
    const fd = fs.openSync(filename, flags);
    try {
      const stat = fs.fstatSync(fd);
      check(stat.isFile() && stat.nlink === 1);
      check(stat.dev === before.dev && stat.ino === before.ino);
      check(stat.size > 0 && stat.size <= limit && stat.size <= remaining);
      remaining -= stat.size;

      const bytes = new Uint8Array(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const n = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
        check(n > 0);
        offset += n;
      }
      const after = fs.fstatSync(fd);
      check(after.size === stat.size && after.nlink === 1);
      return bytes;
    } finally {
      fs.closeSync(fd);
    }
  };
}

function assets(root: string) {
  const read = bundleReader(root);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(
    read(".vite/manifest.json", MAX_MANIFEST),
  );
  const manifest = manifestSchema.parse(JSON.parse(text));
  const entries = Object.entries(manifest);
  check(entries.length <= MAX_CHUNKS);
  check(entries.filter(([, item]) => item.isEntry).length === 1);
  check(
    Object.hasOwn(manifest, "index.html") && manifest["index.html"]?.isEntry,
  );

  const resources = new Map<string, Resource>();
  resources.set("/", {
    bytes: read("index.html", MAX_HTML),
    type: "text/html; charset=utf-8",
  });

  function add(file: string): void {
    const match = assetName.exec(file);
    check(match && match[0] === file);
    const route = "/" + file;
    if (resources.has(route)) return;
    check(resources.size - 1 < MAX_FILES);
    resources.set(route, {
      bytes: read(file, MAX_ASSET),
      type: mime[match[1] as keyof typeof mime],
    });
  }

  // Manifest keys can be source paths. Only output filenames reach the filesystem.
  const reachable = new Set(["index.html"]);
  for (const key of reachable) {
    check(Object.hasOwn(manifest, key));
    const item = manifest[key];
    check(item.file.endsWith(".js"));
    add(item.file);
    for (const name of item.css ?? []) add(name);
    for (const name of item.assets ?? []) add(name);
    for (const ref of item.imports ?? []) reachable.add(ref);
    for (const ref of item.dynamicImports ?? []) reachable.add(ref);
  }
  return resources;
}

// Snapshot the trusted build once. Requests only look up preloaded, verified bytes.
export function loadAssets(root: string) {
  let files: Map<string, Resource>;
  try {
    files = assets(root);
  } catch {
    throw new Error("Dashboard assets unavailable");
  }
  return (url: URL) => {
    const isAsset = url.pathname.startsWith("/assets/");
    if (isAsset ? url.search || url.hash : !readLocation(url)) return undefined;
    const resource = files.get(isAsset ? url.pathname : "/");
    if (!resource) return undefined;
    return new Response(resource.bytes, {
      headers: { "Content-Type": resource.type },
    });
  };
}
