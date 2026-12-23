import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { page } from "./page";

test("the recorded page loads only its exact script and inlined assets", () => {
  const original = 'document.title = "Nibbles </sCript> demo";';
  const html = page(original, "body{color:#142329}", "A <script> & B </pre>");
  expect(html).toContain('id="root"');
  expect(html).toContain('name="viewport"');
  expect(html).toContain("default-src 'none'");
  expect(html).toContain("font-src data:");
  expect(html).not.toContain("unsafe-eval");
  expect(html).not.toContain("script-src 'unsafe-inline'");
  expect(html).toContain('<link rel="icon" href="data:image/svg+xml;base64,');
  expect(html).not.toMatch(/<link(?! rel="icon" href="data:)|<iframe|\ssrc=/i);
  expect(html.match(/<\/script>/gi)).toHaveLength(1);
  expect(html).toContain("A &lt;script&gt; &amp; B &lt;/pre&gt;");
  const script = html.match(/<script[^>]*>([\s\S]*?)<\/script>/i)?.[1];
  expect(script).toBeDefined();
  const sum = createHash("sha256").update(script!).digest("base64");
  expect(html).toContain(`script-src 'sha256-${sum}'`);
});

test("the page refuses CSS that escapes its style block or needs network access", () => {
  for (const style of [
    "body{color:red}</STYLE>",
    'a{background:url("./separate.png")}',
    "body{background: url( https://example.invalid/missing.png )}",
    '@import "https://example.invalid/missing.css";',
  ]) {
    expect(() => page("void 0", style, "license")).toThrow();
  }
  expect(
    page("void 0", "a{background:url(data:image/png;base64,AA==)}", "license"),
  ).toContain("data:image/png");
});
