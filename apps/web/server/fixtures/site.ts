import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function site() {
  const root = mkdtempSync(join(tmpdir(), "nibbles-site-"));
  const file = (path: string) => join(root, path);
  const put = (path: string, text: string) => writeFileSync(file(path), text);
  mkdirSync(file(".vite"));
  mkdirSync(file("assets"));
  const entry = {
    isEntry: true,
    file: "assets/index-mvghD0Gr.js",
    css: ["assets/index-1234abcd.css"],
    assets: ["assets/dm-sans-latin-abcdef05.woff2"],
    dynamicImports: ["src/sample.ts"],
  };
  const lazy = { file: "assets/sample-4Tfr_2sS.js", isDynamicEntry: true };
  put(
    "index.html",
    '<script type="module" src="/' + entry.file + '"></script>',
  );
  put(
    ".vite/manifest.json",
    JSON.stringify({ "index.html": entry, "src/sample.ts": lazy }),
  );
  for (const name of [entry.file, ...entry.css, ...entry.assets, lazy.file])
    put(name, "asset " + name);
  return {
    root,
    file,
    put,
    entry,
    lazy,
    [Symbol.dispose]() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
