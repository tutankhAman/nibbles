import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const icon = readFileSync(
  new URL("../src/charcoal-logo.svg", import.meta.url),
).toString("base64");

function hash(content: string): string {
  return createHash("sha256").update(content).digest("base64");
}

export function page(script: string, css: string, notices: string): string {
  if (/<\/style/i.test(css)) throw new Error("Unsafe closing style tag");
  if (
    /@import\b|url\(\s*(?![\s"']|data:|#)|url\(\s*["'](?!data:|#)/i.test(css)
  ) {
    throw new Error("External stylesheet or CSS asset");
  }
  if (/<script\b[^>]*\bsrc\s*=|<link\b[^>]*\bhref\s*=/i.test(script)) {
    throw new Error("External script or stylesheet reference");
  }

  const js = script.replace(/<\/script/gi, (tag) => `<\\/${tag.slice(2)}`);
  const escaped = notices
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  const policy = [
    "default-src 'none'",
    `script-src 'sha256-${hash(js)}'`,
    `style-src 'sha256-${hash(css)}'`,
    "style-src-attr 'unsafe-inline'",
    "img-src data:",
    "font-src data:",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${policy}"><link rel="icon" href="data:image/svg+xml;base64,${icon}"><title>nibbles · Read-only sample</title><style>${css}</style></head><body><div id="root"></div><script type="module">${js}</script><pre hidden>${escaped}</pre></body></html>`;
}
