# Local load rehearsal

On 21 December 2026, [010f036](https://github.com/tutankhAman/nibbles/commit/010f0366f13ec2ea4268944b2844a9c9f5d1cd42) ran for **33 minutes 53.910 seconds** on the intended Linux host. This measurement sizes a longer shift. It contributes no time to the six-hour requirement.

| Audit | Observed |
|---|---|
| Shift | `6081bca2-3546-4f80-ab77-193df5049f62` |
| UTC | 18:39:23.080 to 19:13:16.990 |
| Plan | 11 functions × 12 regions, 35-minute ceiling, local output, zero pull requests |
| [Events](events.jsonl) | 1,682 continuous sequence numbers, 407 heartbeats, 5.028 s maximum heartbeat silence |
| Timed steps | 1,903.949 s of the 2,033.910 s interval. Longest gap between steps 2.036 s |
| Interventions | No pauses, recoveries, retries or interruptions recorded |
| Outcome | 37 accepted studies and 11 blocked proposals. 84 unsettled scopes, including the final one |
| [Requests](status.json) | 130 settled, 266,310 tokens, no held requests or pending reservations |
| [Publications](checks.json) | No target writes |

Download the [launch](launch.json), [plan](plan.json), [status](status.json), [report](report.md) and [machine-readable report](report.json). [The manifest](manifest.json) records the build, lockfiles, image, workflow, source and fork revisions, runtime hashes, projections and SHA-256 digests. Verify the exports and recalculate capacity from the repository root with the pinned dependencies installed.

```sh
(cd examples/rehearsal && jq -r '.sha256 | to_entries[] | "\(.value)  \(.key)"' manifest.json | sha256sum --check -)
bun --no-env-file apps/runner/src/report/read-load.ts examples/rehearsal 24300
```

## What the runner found

The original tests caught 157 of 188 eligible mutations. New tests caught four additional mutations, bringing the comparable result to 161 of 188. Across 200 distinct mutations, 10 timed out and two had mixed outcomes. Eleven verified observations represented nine test IDs and seven distinct assertions. Repeating an observation across regions does not increase the number of unique mutations.

The 11 blocked proposals came from `addDays` (4), `addMonths` (3) and `getDaysInMonth` (4). Their model receipts count toward the budget. No failed proposal earned a detection. At event 1680 the runner skipped a Tirion call with 66.259 seconds left. The configured 100-second timeout and five-second settlement allowance would exceed the remaining window. The next two events show the deadline drain and partial close.

An independent offline replay of slot 3, `roundToNearestHours` in UTC, repeated 3,148 passing tests on each original-suite run. The new test passed twice on clean code. On the changed implementation it failed at the intended assertion at `src/roundToNearestHours/test.ts:297:50` with 0 instead of 3,600,000. The final regression run passed 3,149 tests. The rehearsal bundles remain private. The [interval study](../interval/README.md) includes a public replay example.

## Capacity and cost

| Measure | Peak over a rolling 10 minutes | Projected for 24,300 seconds |
|---|---:|---:|
| Settled scopes, including blocked work | 19 | 962 |
| Requests | 47 | 2,381 |
| Tokens | 91,374 | 4,845,809 |
| Reported Tirion cost | $0.539844 | $27.329603 |

[The calculation](../../deploy/rehearsal.md#size-a-fresh-plan) uses the independent maximum of each measure. It includes 25% headroom and room to reserve one more request of up to 220,000 tokens. The fastest window of accepted work contained 14 studies. Using only those 14 would underestimate the queue needed.

The rehearsal had 32 Tirion receipts totaling an estimated $1.465010, marked subscription-covered, and 98 unpriced Meta requests. Totals are estimates. Sampling the ledger every few seconds missed part of the busiest cost window and yielded $0.517668. The higher event-derived figure above governs the estimate.

The proposed primary queue contains 21 fresh functions across 46 regions (966 scopes). The reserve uses 17 different functions across 57 regions (969 scopes). We excluded earlier trial and rehearsal functions, screened regional behavior and ran pinned baseline tests. Different sampled behavior across regions does not guarantee a distinct test gap. The primary plan caps requests at 2,898 and tokens at 12 million. Each scope can use three requests. The sum of the largest observed debits per role was 9,672 tokens. Even applying that sum to every reserve scope, adding 25% and allowing another 220,000-token reservation stays within the chosen token cap. Larger prompts or different outcomes can exhaust it sooner.

## Resource use

The monitor collected 2,037 one-second host samples and saw 204 distinct containers. Peak runner RSS was 216.8 MiB. The observed process tree peaked at 741.1 MiB. The highest per-container memory watermark was 1,010.7 MiB. At least 6.72 GiB of memory and 36.28 GiB of disk remained available in the samples. The state directory grew by 15,409,813 bytes and the study directory by 434,721 bytes. The filesystem's net change includes unrelated host activity.

Vitest was configured for up to two workers. Sampling observed one active lab container at a time and could not resolve the exact Vitest worker count. There were 31 unreadable container observations and 353 process enumeration races. No sampled cgroup reported an OOM kill. The timeline supports a single pending model reservation and a single publisher operation at a time. The monitor could not independently identify the Tirion process count. The largest reservation was 220,000 tokens.

A manual backup made after exit restored to a new home and matched all 1,682 events, study references, report, checks and totals. No controller started as a side effect of restoration.

## Dashboard measurements

Home reached a usable primary action in 590.792 ms at p95 over 20 fresh browser contexts. Timing included automated pairing. The server and browser process were warm, and HTTP caching was off. The original entry chunk measured 90.24 kB gzip. After [the live refresh change](https://github.com/tutankhAman/nibbles/commit/efcb635363cd40146c62f68618675e1833597c95) it measured 90.47 kB gzip.

| Shift and viewport | Log rows observed after entry | Time to DOM, p95 | Visible rows sampled | Two-frame latency, p95 |
|---|---:|---:|---:|---:|
| Load rehearsal · 1920 × 1080 | 1,675 of 1,675 | 305 ms | 1,393 | 243 ms |
| UTC retest · 1920 × 1080 | 358 of 358 | 143 ms | 305 | 152 ms |
| Separate trial · 2160 × 3840 | 47 of 47 | 129 ms | 47 | 152 ms |

The original load exceeded the 250 ms delivery target. The fix starts the first refresh promptly and reuses validated history after checking the overlap. On the new build, the UTC retest (`22db4b07-91d8-4cff-86b6-3c2934f540d1`) repeated the 11 rehearsal functions. Eight studies were accepted and three proposals were blocked. The portrait trial (`ab89f754-69f0-4ed9-b6e1-3e0bd635cac2`) verified one new test on `differenceInDays`. Neither retest drew from the fresh queues.

The browser measured from each event's UTC timestamp on the same host to DOM insertion. The timestamp may precede the database commit. For visibility, the observer expanded the job, centered the latest row, waited two animation frames and checked the center of each new row. Fast batches put 282 rows outside the viewport in the first run and 53 in the UTC retest. Only the portrait trial measured every new row through visibility. It reached p95 under 250 ms with a 1,075 ms maximum. These are browser timings. Workload, viewport and duration differ across runs.

## Two separate client trials

Both trials ran on this Linux host on 21 December 2026. Each studied `isWithinInterval` in UTC. The existing tests killed 19 of 20 eligible mutations. A new assertion detected the last mutation in each independent Docker replay. The browser and CLI agreed on the original event bytes, Markdown report and test patch.

| Launch and observation | UTC interval | Events | Model use |
|---|---|---:|---|
| Browser to terminal · `782c9140-82de-449b-8b19-a804933d1c33` | 17:39:57.510–17:41:44.630 | 60 | 3 requests, 6,619 tokens |
| Terminal to browser · `04878b4b-8ff4-418e-8527-e8e6ca4f53e2` | 17:52:22.485–17:54:20.455 | 67 | 3 requests, 6,674 tokens |

In the second trial, the operator sent SIGKILL to the foreground controller at 17:52:45.245 UTC while a local mutation scan was active. The last saved Omega checkpoint was 2. Events 16–18 show a 5.735-second observation gap, a controller restart and one reclaimed worker. The replacement reached running state about 6.6 seconds after the kill. Events 20 and 21 reused completed results. Three browser requests returned 503 during the interruption. The browser reconnected and the final shift had no unresolved charge.

Each trial used two unpriced Meta calls and one Tirion call. The Tirion receipts estimated $0.030646 and $0.030574 respectively, both marked subscription-covered. The actual bill cannot be inferred from those numbers. These are short demonstrations, separate from the load measurement and unattended work.

## Verification and release decision

[The integrated executable revision](https://github.com/tutankhAman/nibbles/commit/60744a514acf53034e14094420d4c365d1376f52) passed a clean local clone with a frozen install, formatting, lint, typecheck, 1,610 tests with 95.66% line coverage, 63 integration tests and the production build. The paired dashboard passed 11 Chrome cases and the offline preview passed nine. The CLI entry in the clean and working builds shared SHA-256 `9da63fe9a90c7bde7a39bed5c0ddcbe917bf95f0a353191dc3cf4964965ef00a`. See the [verification commands](../../docs/usage.md#verify-the-workspace) and [fault matrix](../../deploy/rehearsal.md#verify-the-build).

Twenty offline drills used separate fresh homes, the same rehearsal backup, healthy local storage and warm package caches. The p95 for CLI restore was 2,358.638 ms. Opening the restored controller and reading its health and queue took 1,194.854 ms at p95. The p95 sum of both timings within each drill was 3,555.640 ms, below the ten-second local recovery target. Reopening a separately seeded paused fixture on each copy took 1,182.426 ms at p95. Each drill compared all event pages, checks and the report after timing startup. The drills used isolated networks and no provider calls.

**Decision** · The load and recovery measurements support a local attempt on the screened fork. Hold the launch until the merged revision has a passing test suite and matching SonarQube analysis. Rebuild and pin the actual merged revision, check provider access and headroom, recheck the base, power, time sync, available disk and the isolated recorder. Keep the reserve unused unless another attempt is needed. No target writes are planned.

An earlier finish, lost heartbeat, restart or manual intervention requires a separate assessment. The logs cannot prove the absence of all human input. Keep the launch receipt, checks, activity analysis and full exports together, with the final release hash and the independent replay. Use the [rollback procedure](../../deploy/rehearsal.md#admission-and-rollback) if readiness changes.
