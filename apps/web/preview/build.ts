import { join } from "node:path";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { build } from "vite";
import { reviewedSamples } from "../sample-data";
import { page } from "./page";

const root = join(import.meta.dir, "../../..");
const result = await build({
  configFile: false,
  root: import.meta.dir,
  publicDir: false,
  base: "./",
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
  ],
  define: {
    __NIBBLES_RECORDINGS__: JSON.stringify(reviewedSamples()),
  },
  build: {
    write: false,
    license: true,
    modulePreload: false,
    cssCodeSplit: false,
    assetsInlineLimit: 500000,
    rolldownOptions: { input: join(import.meta.dir, "main.tsx") },
  },
});

if (Array.isArray(result) || !("output" in result)) {
  throw new Error("Expected one preview build");
}

let script: string | undefined;
let css: string | undefined;
let licenses: string | undefined;
for (const file of result.output) {
  if (file.type === "chunk") {
    if (
      !file.isEntry ||
      script !== undefined ||
      file.imports.length ||
      file.dynamicImports.length
    ) {
      throw new Error(`Unexpected preview chunk: ${file.fileName}`);
    }
    script = file.code;
  } else if (typeof file.source !== "string") {
    throw new Error(`Unexpected binary asset: ${file.fileName}`);
  } else if (file.fileName.endsWith(".css") && css === undefined) {
    css = file.source;
  } else if (file.fileName === ".vite/license.md" && licenses === undefined) {
    licenses = file.source;
  } else {
    throw new Error(`Unexpected preview asset: ${file.fileName}`);
  }
}
if (!script || !css || !licenses) {
  throw new Error("Incomplete preview build");
}

const fonts = join(import.meta.dir, "../node_modules/@fontsource-variable");
const notices = [
  `Nibbles\n${await Bun.file(join(root, "LICENSE")).text()}`,
  licenses,
  `DM Sans\n${await Bun.file(join(fonts, "dm-sans/LICENSE")).text()}`,
  `Geist Mono\n${await Bun.file(join(fonts, "geist-mono/LICENSE")).text()}`,
].join("\n\n");

await Bun.write(
  join(root, "dist/preview/Nibbles.html"),
  page(script, css, notices),
);
