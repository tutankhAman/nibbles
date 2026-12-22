# Overnight run · 22 December 2026

**One session ran unattended for 6h 45m 00.315s.** Nibbles accepted 1,234 studies. Twenty verified observations produced 16 distinct test IDs and detected four additional mutations. The controller marked this shift **failed at the deadline** because it could not confirm worker cleanup. One Meta request has no receipt.

[Morning report](report.md) · [Raw event log](https://raw.githubusercontent.com/tutankhAman/nibbles/b34f3b513c572fb7f299d74519c73d78032dc2ad/runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/events.jsonl) · [Independent check](verification.json) · [Run manifest](manifest.json) · [Release checks](https://github.com/tutankhAman/nibbles/actions/runs/50934301080)

## A regression worth reviewing

Which index should `closestIndexTo(10000, [9000, 11000])` return? Both dates are 1,000 milliseconds away. The function keeps the first. Changing its comparison to `distance <= minDistance` switched the answer to the second index. All 3,148 original tests still passed.

The [new test](findings/ecd8e45909fe504c44d21da5f128ce5efe363ee577d7f47da3a30b6a4a5815c2/test.patch) expects index zero. It passed twice on clean code and failed at the intended assertion on the changed copy. The final regression run passed all 3,149 active tests. Nineteen tests were skipped in each run. [See the six checks](replays/slot-0.txt).

## One clock and one shift ID

Shift `9d5e465d-b8af-4aa7-87a6-129b9aacfae0` used [release f908107](https://github.com/tutankhAman/nibbles/commit/f908107b91039a78fc1c323fd105ef8b857745bc). Times below are UTC on December 22. The original log has one JSON object per line. Event numbers match line numbers.

| UTC | Event | Observation |
|---|---:|---|
| 00:30:27.926 | 1 | The controller accepted the [launch](launch.json). |
| 00:30:32.246 | 5 | The first original-suite check started. |
| 00:31:21.219 | 46 | The publisher committed the first study. |
| 03:56:14.827 | 17,575 | The planner requested a ranking decision for slot 584. |
| 03:56:17.006 | 17,577–17,578 | Missing receipt. The controller kept the request reserved, disabled all later model calls and blocked this slot. |
| 03:56:17.059 | 17,579 | Omega started the next original-suite check locally, 53 ms after the hold. |
| 06:30:27.926 | Six hours | Events 29,411–29,424 bracket a [control on `differenceInCalendarDays` in Adak](findings/feee456a89c2492bca35dbef61c80a639a04cc68fe7787e964cbfccb31fbfa36/study.json). The test timed out. Its result is unconfirmed. |
| 07:15:26.563 | 32,795 | Last timed scan finished. The next control started at event 32,797 and never produced a result. |
| 07:15:27.930 | 32,798 | The controller began draining at the scheduled cutoff. |
| 07:15:28.241 | 32,799 | Shift closed with state `failed` and reason `deadline`. |
| 07:15:28.245 | 32,800 | Worker cleanup was still pending. This event adds no runtime. |

### How much work can the log establish?

The controller recorded 4,857 heartbeats with a maximum gap of 5.175 seconds. The [status](status.json), log and report record zero manual interventions, pauses or restarts during the interval. The operator checked a prearranged recorder journal at intervals. The recorder queried read-only CLI commands, with no job input or run controls.

Timed work totals **6h 22m 38.346s** across the shift. The first and last timed jobs span 6h 44m 54.317s. These are different measurements. The conservative validator splits work at long handoffs and uncertain operations. Its longest single work segment was **3h 19m 09.504s**. It cannot certify six hours of gap-free timed jobs.

- Between 7,987 and 7,996, 36.565s elapsed between scan and investigator work.
- Between 11,044 and 11,053, 37.276s elapsed before the planner began. Both intervals contain heartbeats. The export does not establish what occupied either wait.
- The unresolved Meta call lasted 2.166s until the client returned an inconclusive outcome. No external result or usage was inferred. The unfinished control also receives no work credit.

The [event rules](https://www.wemakedevs.org/hackathons/nightshift/rules) ask for an unattended run and its log. The 30-second handoff threshold is a conservative local check. The log cannot independently prove physical attendance, the host clock, billing or eligibility. The [earlier disconnect](../../examples/stopped/README.md), [earlier held request](../../examples/held/README.md), rehearsals, crash demo and post-run replays contribute zero time to this session.

## Results and exclusions

The [plan](plan.json) selected 1,623 function and zone pairs across 43 functions and 59 time zones. 510 studies completed on the model-assisted path. Another 724 completed on Omega’s [six-step local workflow](https://github.com/tutankhAman/nibbles/blob/f908107b91039a78fc1c323fd105ef8b857745bc/packages/workflows/src/local-scan.ts), which has no model provider. It rechecked 724 controls and 256 survivors. Sixty-four rechecks were unconfirmed. These studies earn no new tests or detections. Seventy-four model rejections and one uncertain slot bring the blocked count to 75. There were 314 remaining slots, including the unfinished control’s slot.

Across 12,315 observations, the report counts 448 unique mutation IDs. Four timed out and five had mixed results across scopes. Of the 439 eligible mutations, the original tests caught 388. Verified patches caught four more, raising the observed score from 88.38% to 89.29%. Forty-seven gaps remain. Twenty verified records resolve to 16 test IDs and 11 distinct assertions. The score counts each eligible mutation once within this shift. The patches overlap across time zones and require human review.

| Slot | Function and zone | Behavior | Evidence |
|---:|---|---|---|
| 0 | `closestIndexTo` · UTC | A tie keeps the first index | [Patch](findings/ecd8e45909fe504c44d21da5f128ce5efe363ee577d7f47da3a30b6a4a5815c2/test.patch) · [Study](findings/ecd8e45909fe504c44d21da5f128ce5efe363ee577d7f47da3a30b6a4a5815c2/study.json) · [Replay](replays/slot-0.txt) |
| 4 | `differenceInMonths` · UTC | January 28 to February 27 is short of one month | [Patch](findings/6028ebb5bd378108af99dd6510d518f91af657aaae53f8f8b8410b6ef6c8c2d9/test.patch) · [Study](findings/6028ebb5bd378108af99dd6510d518f91af657aaae53f8f8b8410b6ef6c8c2d9/study.json) · [Replay](replays/slot-4.txt) |
| 6 | `areIntervalsOverlapping` · UTC | Negative timestamps can describe overlapping intervals | [Patch](findings/64a2ab753554234114bd844a46f6ca2ef349da3c0edbee12e3d8463056fe5c1c/test.patch) · [Study](findings/64a2ab753554234114bd844a46f6ca2ef349da3c0edbee12e3d8463056fe5c1c/study.json) · [Replay](replays/slot-6.txt) |
| 113 | `differenceInMonths` · America/Denver | January 15 to February 10 is short of one month | [Patch](findings/e587ec759342c4a6ad40806447b29a19e834bb4e3126fed43f6074bf1a48f8b9/test.patch) · [Study](findings/e587ec759342c4a6ad40806447b29a19e834bb4e3126fed43f6074bf1a48f8b9/study.json) · [Replay](replays/slot-113.txt) |

All four representative studies passed a fresh offline Docker replay after closure. [Replay times and output hashes](replays/index.json) identify the release binary. Each transcript prints the original worker’s relative data path. This export places those same bytes under `findings/` with the same bundle fingerprint.

## Spending and publication

The controller settled 1,377 requests reporting 1,551,124 tokens. It reserved one additional Meta request and 8,192 tokens. Limits were 4,869 requests and 12,000,000 tokens. All 209 priced calls, estimated at $7.868440, were marked covered. The 1,168 settled Meta calls were unpriced. The total bill remains unknown. No model request was sent after the hold. [Local output](checks.json) allowed zero PRs and recorded zero publications.

## Verify locally

At the repository root, install the [pinned dependencies](../../README.md#replay-without-api-keys) and run the following from a clean checkout. The first check requires no API keys or Docker. The second checks every exported input listed in the manifest.

```sh
shift_dir=runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0
bun --no-env-file apps/cli/src/verify-run.ts "$shift_dir"
(cd "$shift_dir" && jq -r '.sha256 | to_entries[] | "\(.value)  \(.key)"' manifest.json | sha256sum --check --quiet -)
```

Expect `events` 32800, `terminalSeq` 32799 and `requiresReview` true. [What the verifier checks](../../docs/verify-run.md) explains the clock measurements and failure cases. To reproduce the first finding after [preparing Docker and the source cache](../../README.md#replay-without-api-keys), run

```sh
bun run nibbles replay runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/findings/ecd8e45909fe504c44d21da5f128ce5efe363ee577d7f47da3a30b6a4a5815c2/study.json
```

### Provenance

The controller stopped serving reads during shutdown. The original 32,800 event lines were copied from the closed vault in sequence and matched byte for byte against the release’s event reader and automatic backup. The backup contained 8,676 verified artifacts. The same release’s read-only queue and report code produced the at-close status, recorded checks, JSON report and Markdown report from that backup. The private vault and credentials are excluded. The [log](events.jsonl) has SHA-256 `86b27e960f6b06a81ddb779f6461ddc03e29cadd867ac03d786f1e7d4f5b6b55`.

A later read-only Docker inventory found no containers labeled for this shift. The original cleanup failure remains recorded. [PR #11](https://github.com/tutankhAman/nibbles/pull/11) addresses a reproduced delayed-removal race. The archived error does not identify its precise cause.

The [source revision](https://github.com/tutankhAman/date-fns/commit/a9739fb3e5384a810e90d7376446f6d84ecc5029) defines test inputs and mutation identities. The [fork revision](https://github.com/tutankhAman/date-fns/commit/bc035107682cc34165ac243c7851834c92256c8c) defines the reviewed target and SonarQube signals. The [revision checks](../../deploy/publishing.md#which-revision-a-shift-uses) explain the one-workflow difference. The manifest records both analysis revisions and gate results observed before launch.
