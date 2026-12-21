# One millisecond past the end

A caller asks whether `1704067201001` falls in the interval from `1704067200000` to `1704067201000`. The correct answer is false. Replacing the upper-bound comparison with `true` makes this input look valid. No existing core test failed when we made that exact change in an isolated copy.

This is a **35-second development trial**. The [24 events](events.jsonl) run from 08:24:16.850 to 08:24:51.927 UTC on 21 December 2026. The trial used the Omega workflow with the adapters at [5d6dbd6](https://github.com/tutankhAman/nibbles/commit/5d6dbd6257f13a1790b06a7cfa24740c10bf3b4a). We packaged its results with the subsequent bundle writer.

## Replay the finding

Follow the [host setup](../../README.md) first. Run from the Nibbles root.

```sh
bun run nibbles prepare
bun run nibbles replay examples/interval/study.json
```

Preparation needs internet access. Replay uses the prepared image and cache with no remote calls. It reads the [study](study.json), checks its fingerprint and pins, repeats the Stryker scan, regenerates the [test-only patch](test.patch) from the saved proposal, then repeats these six checks.

| Core test run | Passed | Failed | Skipped |
|---|---:|---:|---:|
| Original code | 3,148 | 0 | 19 |
| Changed code | 3,148 | 0 | 19 |
| Original code with the new test | 3,149 | 0 | 19 |
| Same check repeated | 3,149 | 0 | 19 |
| Changed code with the new test | 3,148 | **1** | 19 |
| Original code with the new test, type and lint checks | 3,149 | 0 | 19 |

Only the new assertion failed, at `src/isWithinInterval/test.ts:131:5`. It expected false and got true. The unmodified source and the one new test passed the final regression check.

## Trace the decision

- **Trial** `76267b4c-cd20-4df2-973b-7bc959122395` ran in UTC against [the pinned fork](https://github.com/tutankhAman/date-fns/blob/a9739fb3e5384a810e90d7376446f6d84ecc5029/pkgs/core/src/isWithinInterval/index.ts#L60).
- **Planning** used SonarQube measures for that revision. Complexity was 3, with 15 lines of code, zero reported issues and no coverage value. Muse Ember selected boundary behavior.
- **Discovery** found 19 of 20 mutations already detected. The last one was `4cf20571beef…`, Stryker ID 17. Tirion proposed the extra assertion. The independent verifier caught that survivor, bringing the combined count to 20 of 20 for this module and revision. This is a scan plus a targeted verification.
- **Additional checks** used fast-check with seed 1729. The original passed 100 samples. The changed copy failed, with the smallest interval starting and ending at zero. A related hidden mutation was already detected and earns no additional credit.

Replay omits model requests, the SonarQube lookup, property generation and the holdout experiment. Their results remain available in the original study. The digest checks consistency. It does not authenticate who ran the trial.
