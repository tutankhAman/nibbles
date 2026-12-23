import { resolve } from "node:path";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { build } from "vite";
import { completedWithWarnings } from "../src/sample";
import { archives } from "../archives";
import { reviewedSamples } from "../sample-data";

const samples = [...(await archives()), ...reviewedSamples()];
const summaries = samples.map((sample) => {
  const { status } = sample;
  const {
    shiftId,
    revision,
    state,
    plan,
    created,
    updated,
    ended,
    planned,
    accepted,
    blocked,
  } = status;
  return {
    warning: completedWithWarnings(sample),
    shiftId,
    revision,
    state,
    plan,
    created,
    updated,
    ended,
    planned,
    accepted,
    blocked,
  };
});
const packed = Buffer.from(Bun.gzipSync(JSON.stringify(samples))).toString(
  "base64",
);
if (!samples[0]) throw new Error("No reviewed samples available");

await build({
  root: import.meta.dir,
  configFile: false,
  envDir: false,
  publicDir: false,
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
  ],
  define: {
    __NIBBLES_RECORDINGS__: JSON.stringify(packed),
    __ARCHIVE_ROWS__: JSON.stringify(summaries),
    __SAMPLE_SHIFT__: JSON.stringify(samples[0].status.shiftId),
  },
  build: {
    outDir: resolve(import.meta.dir, "../../../dist/web"),
    license: true,
    manifest: true,
    emptyOutDir: true,
  },
});
