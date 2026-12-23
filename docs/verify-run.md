# Check an exported local shift

From the repository root, install the locked dependencies with Bun 1.5.0. The verifier works offline after installation.

```sh
bun install --frozen-lockfile
bun --no-env-file apps/cli/src/verify-run.ts runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0
```

Compare the output with the [saved result](../runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/verification.json). The command succeeds when the evidence is consistent, even if the shift itself failed.

For another export, use an exact checkout-relative name under `runs/`, `examples/held/` or `examples/restart/`, followed by the shift UUID. The CLI selects an existing directory from that list. Absolute paths, aliases and links are rejected.

The command reads one closed local shift or trial. It uses the runner’s ledger in memory and makes no provider, network, controller or container calls. It prints a JSON summary on success. An error exits with code 1 and a short diagnostic, including the event sequence when available.

## Required files

Keep the original accepted launch receipt, approved plan, final status, original checks, complete event export and report together. A refreshed check is a separate observation. Include every committed study, even when the study produced no verified test.

```text
runs/<shift-id>/
  launch.json
  plan.json
  status.json
  checks.json
  events.jsonl
  report.json
  findings/<bundle-fingerprint>/
    study.json
    test.patch
```

The patch belongs only beside a verified finding. The directory fingerprint covers the whole bundle, including the workflow profile. Each committed scope points to the inner study fingerprint. The checker rejects extra findings, missing patches, changed bytes and links. Keep a static checkout with original UTF-8 and LF bytes. JSON snapshots can use compact or two-space indented encoding. Each event must occupy one complete compact line ending in LF. The reader caps the log at 256 MiB, each line at 16,384 characters and individual JSON files at 4 MiB.

## Interpret the summary

- `state` and `reason` describe how the shift stopped. A consistent export can describe partial or failed work. The checker reconstructs the controller transitions, task attempts, charges, checkpoints, accepted studies and blocked slots before matching the report.
- A user stop requires an explicit command. A cancelled task can still record a matching local failure or an unresolved model charge. A controller restart requires its observation gap. See [a recorded restart](../examples/restart/README.md).
- Checkpoint numbers count writes. Ordinary Omega steps must follow the graph, match completed task receipts and reach the final node before closing. After a generation change the graph can resume from one of the three recent snapshots. The exported sequence can show a compatible replay. It cannot establish which private snapshot checksums failed.
- `planned` uses the selected modules for the first zone and the ranked regional subset for each later zone, including any `zoneModules` overrides. Every event must match its slot, module and timezone.
- `work.blocks` counts all blocked slots, including those beyond the report’s first ten examples. A model block requires a matching rejection receipt. A baseline block requires an original test observation or exhausted local retries. Blocked slots have no study bundle.
- `work.unfinished` identifies an attempt still open when the shift closed. A start without a matching result supplies no measured work, recheck or committed study. The interrupted slot remains in `remaining`. Earlier completed steps in that slot retain their own timing.
- `runtime.elapsedMs` spans launch to closure. `runtime.longestMs` is the runner’s longest observed interval after accounting for gaps, recoveries and interventions. A running controller can remain observable throughout a request that later loses its receipt.
- `work.heartbeatSpanMs` spans the first through last raw heartbeat and `maxHeartbeatGapMs` is the largest delay between consecutive heartbeats. Both are null with fewer than two heartbeats. State changes and uncertainty do not reset these counters. `maxControllerGapMs` also considers other controller updates.
- `work.first` and `work.last` bound completed, timed tasks. `busyMs` counts their measured time, including failed local work and accounted rejections. Reused outputs, unresolved calls, heartbeats and cleanup supply no task time.
- `work.longestWorkMs` measures one continuous span including short handoffs. `busyInLongestMs` counts timed attempts within it. A wait between tasks on the same or next slot can count as `handoffMs`, including a fork retry. A wait of 30 seconds or more splits the span even with regular heartbeats. Pauses, restarts, observation gaps and a positive interval of unresolved model work also split it. `internalGapMs` measures time between the first and last timed tasks excluded from both work and handoffs. The 30-second threshold follows the runner’s observation policy.
- `work.guard` records a model dispatch skipped immediately before deadline drain. The runner checks both wall and monotonic clocks. If `wallClockConfirmed` is false or `earlyDrainMs` is positive, review the timing independently. The export contains only wall-clock timestamps.
- `work.forkRetries` counts read-only fork checks retried before admitting a model request. These retries consume no model reservation or task time. For each fork check the checker accepts the current delay ranges or the original 300 ms and 1,000 ms delays. A preflight stop alone does not identify the underlying network or revision failure.
- `totals` separates settled and held usage. `pricing` counts calls with estimates, coverage and unknown estimates. `summary` groups mutation IDs across timezones and tracks rendered test IDs. `assertions.distinct` groups verified tests by module, arguments, result conversion and expected value, ignoring title and timezone.

## Deadline and cleanup

`terminalSeq` identifies the final state. `ended` and `runtime.elapsedMs` include the drain through that state. Timed work is capped at the deadline. With accepted studies, an ordinary deadline yields `partial`. A cleanup failure changes that verdict to `failed` with reason `deadline` and an immediately following `cleanup.pending` receipt.

A later restart can append `cleanup.reclaimed` and `cleanup.verified`. Only the verification receipt confirms cleanup. Neither receipt changes the original verdict, end time, work or usage. `events` includes these later rows. Preserve the original export separately and take a fresh status, complete log and report together after recovery. Combining files from different cursors fails verification.

## When model requests stop

An unresolved receipt sets `requiresReview` to true with `reviewReason` equal to `missing_model_receipt`. This flag applies to the whole shift. `summary.needsReview` counts individual mutations separately. `work.heldRequest` identifies the original slot, provider and start event when a request remains unresolved. The reservation stays in `totals.reservedRequests` and `totals.reservedTokens`. These counters represent capacity withheld from that shift. `work.uncertainMs` measures the local interval from start to an explicit inconclusive result, excluded from work and handoffs. A missing terminal event supplies no duration. Neither the local clock nor the reservation proves that the provider received, completed or charged for the request.

By default a held request stops paid work and can end the shift with reason `budget` before any numerical cap is exhausted. A pinned, ranked local shift can opt into two independent ways to continue.

- `onUncertainModel` set to `scan` allows a switch after a real reservation stays held. `work.heldRequest.scanSeq` identifies the marker immediately before the uncertain slot is blocked.
- `onForkUnavailable` set to `scan` allows a switch after the controller records two current retries followed by a failed read for the same pending model job. `work.offlineRead` identifies the slot, job key and marker. The controller admits no request for this job. Earlier settled calls still count and no reservation is held. The export cannot independently establish the cause of a connectivity failure.

Only one switch can occur. Later slots can record an original test run, pinned signals, a mutation scan and rechecks of available killed and surviving mutations. All six checkpoints are required for a completed scan. A scan contributes no proposed test, verified patch or new detection.

When a scan is committed, `localScans` counts studies and attempted rechecks. A killed control must fail at least one test with the original suite size. A survivor must pass the original number of tests with no failures. Both must retain the original skipped count. A disagreement increments `unconfirmed` and flags the mutation for review.

## Limits

The checker verifies consistency against the recorded inputs and the pinned proof format. For incomplete work it can check the order, matched attempts, available inputs and ledger. It cannot recover missing outputs, authenticate the source of a log, establish who was present, recover private ranking inputs or replay the test environment. Review the release manifest, capture, original timestamps and independent replay evidence separately. Keep different attempts separate.
