import { expect, test } from "bun:test";
import { Window as Browser } from "happy-dom";
import { takeLaunchCode } from "./launch";

const code = "ab".repeat(16);

test("only an exact launch page can hand off a code once and it leaves a clean manual fallback", async () => {
  for (const [path, content, expected] of [
    ["/launch", code, code],
    ["/launch", undefined, undefined],
    ["/launch", "malformed", undefined],
    ["/launch?code=" + code, code, undefined],
    ["/launch#" + code, code, undefined],
    ["/pair", code, undefined],
    ["/", code, undefined],
  ] as const) {
    const browser = new Browser({ url: "http://127.0.0.1:4318" + path });
    try {
      if (content) {
        const meta = browser.document.createElement("meta");
        meta.name = "nibbles-launch";
        meta.content = content;
        browser.document.head.append(meta);
      }
      const window = browser as unknown as Window;
      expect(takeLaunchCode(window)).toBe(expected);
      expect(window.document.head.querySelector("meta")).toBeNull();
      expect(window.location.href).toBe(
        window.location.origin + (path.startsWith("/launch") ? "/pair" : path),
      );
      expect(takeLaunchCode(window)).toBeUndefined();
    } finally {
      await browser.happyDOM.close();
    }
  }
});
