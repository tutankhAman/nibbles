import type { TrialTest } from "../../../packages/workflows/src/proof";

export function withReplayProgress(
  test: TrialTest,
  progress: (line: string) => void,
): TrialTest {
  let cleanRuns = 0;
  return (module, options) => {
    if (options?.quality) progress("Regression · New test and quality checks");
    else if (options?.mutation && options.testSource)
      progress("Changed    · New test on mutation");
    else if (options?.mutation)
      progress("Survivor   · Original tests on exact mutation");
    else if (options?.testSource)
      progress(`Clean      · New test on original ${++cleanRuns}/2`);
    else progress("Baseline   · Original tests");
    return test(module, options);
  };
}
