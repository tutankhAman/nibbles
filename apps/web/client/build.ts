import { resolve } from "node:path";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { build } from "vite";
import { reviewedSamples } from "../sample-data";

const samples = reviewedSamples();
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
    __NIBBLES_RECORDINGS__: JSON.stringify(samples),
    __SAMPLE_SHIFT__: JSON.stringify(samples[0].status.shiftId),
  },
  build: {
    outDir: resolve(import.meta.dir, "../../../dist/web"),
    license: true,
    manifest: true,
    emptyOutDir: true,
  },
});
