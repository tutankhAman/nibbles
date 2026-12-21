import { expect, test } from "bun:test";
import { extractLines } from "./unified-diff";

test("preserves line endings, whitespace and source offsets", () => {
  expect(extractLines("\n\r\n\tfoo\n\nbar")).toEqual([
    { offset: 0, text: "\n" },
    { offset: 1, text: "\r\n" },
    { offset: 3, text: "\tfoo\n" },
    { offset: 8, text: "\n" },
    { offset: 9, text: "bar" },
  ]);

  for (const diff of ["", "\n", "\n\n", "a\r\n\r\n", "\t x  \n", "last"]) {
    expect(
      extractLines(diff)
        .map((line) => line.text)
        .join(""),
    ).toBe(diff);
  }
});

test("a long final line is retained intact without a trailing delimiter", () => {
  const tail = "+".repeat(128 * 1024);
  expect(extractLines("ok\n" + tail)).toEqual([
    { offset: 0, text: "ok\n" },
    { offset: 3, text: tail },
  ]);
});
