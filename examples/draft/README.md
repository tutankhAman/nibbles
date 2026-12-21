# One millisecond past the end

[Draft #1](https://github.com/tutankhAman/date-fns/pull/1) adds four lines to one test file on the controlled date-fns fork. [The original commit](https://github.com/tutankhAman/date-fns/commit/898f5ab37c7282cf3f70aa6a878aaa82981d3e54) exercises `isWithinInterval(2001, { start: 1000, end: 2000 })`. The expected result is `false`.

A [Nibbles build](https://github.com/tutankhAman/nibbles/commit/fc11e9f46d6424179caf105e4697b0d5704e26b8) ran one UTC scope in 74.013 seconds on 21 December 2026. This is an integration check. It contributes no qualifying unattended time.

## Follow the run

Use [the ordered log](events.jsonl) and [final controller snapshot](final.json) for shift `76b55cc5-70da-4b7d-850b-64bcc769b155`.

| Events | What happened | Evidence |
|---|---|---|
| 4–13 | Omega received the pinned SonarQube complexity, issue count and recent Git changes. Only one module was authorized. Coverage was unknown. | [Ranking](ranking.json) |
| 16–23 | Stryker found one surviving change out of 20. Omega's investigator chose the missing upper bound. Tirion proposed a test with a timestamp just past the end. | [Study and proposal](study.json) |
| 27–41 | The clean implementation passed twice. Replacing the upper-bound comparison with `true` caused the added assertion to fail. An independent replay reproduced detection rising from 19/20 to 20/20 for this function. | [Replay instructions](#reproduce-the-proof) |
| 46–51 | The publisher formatted and reverified the exact test bytes. The clean suite went from 3,148 to 3,149 passing tests. The changed copy failed at line 126, column 62. | [Change and verification](change.json) |
| 52–59 | The publisher recorded one push and one draft request. It confirmed both with separate reads of the personal fork. | [Compare with the source revision](https://github.com/tutankhAman/date-fns/compare/a9739fb3e5384a810e90d7376446f6d84ecc5029...898f5ab37c7282cf3f70aa6a878aaa82981d3e54) |

The agent receipts total 9,928 reported tokens over three model requests. Tirion reported USD 0.031185 as an estimate covered by the provider. Meta dollar cost is unknown. The [snapshot](final.json) has no unresolved charges on this shift.

## Revision checks

The [first check](recorded.json) came before SonarQube populated the commit and analysis fields. It was recorded as unavailable. The runner now waits through that initial state. A [later read](observed.json) identified the following results on exactly `898f5ab`. The original snapshot remains unchanged.

| Service | Result on this revision |
|---|---|
| [SonarQube Cloud](https://sonarcloud.io/dashboard?id=tutankhAman_date-fns&pullRequest=1) | Passed, analysis revision matched the PR head |
| [Code quality](https://github.com/tutankhAman/date-fns/actions/runs/50787004760) · [Node.js](https://github.com/tutankhAman/date-fns/actions/runs/50787004728) · [Smoke](https://github.com/tutankhAman/date-fns/actions/runs/50787004829) · [Time zones](https://github.com/tutankhAman/date-fns/actions/runs/50787004792) | Passed |
| [Browser tests](https://github.com/tutankhAman/date-fns/actions/runs/50787004701/job/156727477273) | Failed installing Chromium. Playwright 1.60.0 rejected the hosted Ubuntu 26.04 image before the suite ran. |

**Needs review.** The workflow failure blocked readiness. It supplied no actionable issue on the new lines, so the runner issued no repair request. Check the latest head on GitHub before reviewing any later revision.

An independent Chromium run used the project's Playwright 1.60.0, Vitest 5.0.1 and the official Ubuntu 24.04 ARM64 Playwright image (`mcr.microsoft.com/playwright@sha256:9bd26ad900bb5e0f4dee75839e957a89ae89c2b7ab1e76050e559790e946b948`). All 253 test files passed with networking disabled outside the container. The base passed 3,149 tests and the draft passed 3,150, with 18 skipped in each. This separate check did not clear the failed hosted job.

## Reproduce the proof

Verify the evidence chain without network access after the frozen install. Then [prepare the cache](../../README.md#replay-without-api-keys) for the Docker replay.

```sh
bun test apps/runner/src/draft.integration.test.ts
bun run nibbles replay examples/draft/study.json
```

The test checks the event order, SHA, content digests, both write receipts, the added assertion and the two gate snapshots. Replay runs the clean and changed code offline with no model or GitHub writes.

## How a SonarQube finding changed Nibbles

The [initial analysis of the runner](https://github.com/tutankhAman/nibbles/actions/runs/50772831296) raised [S5332](https://sonarcloud.io/project/issues?id=tutankhAman_nibbles&pullRequest=4&issues=AaKX_jiOKRQ7BEz4WmJo) on the RPC endpoint comparison. [The fix](https://github.com/tutankhAman/nibbles/commit/76083a73bfefce962446abe5f082569f4e4816c2) binds both client and server to the same numeric loopback address and validates the discovered port. SonarQube subsequently closed the issue as fixed. This example comes from [Nibbles development](https://github.com/tutankhAman/nibbles/pull/4). The fork's analysis passed on the first revision.
