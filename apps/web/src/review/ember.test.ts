import { expect, test } from "bun:test";
import { recording } from "../../../runner/src/report/recordings";
import { projectReport } from "../../../runner/src/report";
import { emberEstimate } from "./ember";
const { input, events } = recording("draft");
const { report } = projectReport(input);
test("Ember pricing counts reasoning once and excludes engineers", () => {
  const log = events.map((e) => ({
    ...e,
    usage:
      e.role === "planner" && e.usage
        ? {
            inputTokens: 10,
            outputTokens: 3,
            reasoningTokens: 2,
            totalTokens: 15,
          }
        : undefined,
  }));
  expect(emberEstimate(report, log)).toEqual({
    requests: 1,
    input: 10,
    output: 5,
    usd: 0.00000245,
  });
  expect(emberEstimate(report, log.slice(1))).toBeUndefined();
  expect(
    emberEstimate(
      report,
      log.map((e) => ({ ...e, shiftId: "other" })),
    ),
  ).toBeUndefined();
  expect(
    emberEstimate(
      report,
      log.map((e) =>
        e.usage ? { ...e, usage: { ...e.usage, outputTokens: 5 } } : e,
      ),
    )?.output,
  ).toBe(5);
});
