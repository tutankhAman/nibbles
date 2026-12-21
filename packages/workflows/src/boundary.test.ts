import { expect, mock, test } from "bun:test";
import { runBoundaryHandoff } from "./handoff";

for (const [choice, answer, calls] of [
  ["isAfter; private", "Should return false.", 1],
  ["format", "Should return false.", 1],
  ["isAfter", " ", 2],
  ["isAfter", "x".repeat(2000) + " false", 2],
  ["isAfter", "Error: private\n at foo.ts:12", 2],
  ["isAfter", "Bearer secret should return true.", 2],
  ["isAfter", "Pick a function to investigate.", 2],
  ["isAfter", "Equal dates should return false.", 2],
  ["isAfter", "nonsense", 2],
] as const) {
  test(`reject unsafe step ${calls} (${choice}, ${answer.slice(0, 12)})`, async () => {
    const generate = mock(async (): Promise<{ content: string }> => ({
      content: answer,
    })).mockResolvedValueOnce({ content: choice });
    await expect(
      runBoundaryHandoff({
        hasCredential: true,
        permitted: true,
        baseline: async () => true,
        provider: { id: "fixture", supports: ["text"], generate },
      }),
    ).rejects.toThrow(/^Omega boundary handoff failed$/);
    expect(generate).toHaveBeenCalledTimes(calls);
  });
}
