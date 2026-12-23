# Rehearsing a local shift

Use a disposable rehearsal queue to estimate the time, resources and paid requests a longer investigation will need. Keep smoke, restart and load results separate. The [recorded rehearsal](../examples/rehearsal/README.md) includes the measured limits and release criteria. The dashboard's two-module preset can finish in minutes. A longer shift needs a separately sized CLI plan.

## Verify the build

Use the [workspace prerequisites](../README.md#replay-without-api-keys). Start in an empty checkout of the candidate commit. Run the [workspace checks](../docs/usage.md#verify-the-workspace) and the offline replay. Run `bun run test:dashboard` and `bun run test:preview` locally with Chrome available. Run `bun run build` again before hashing the release. Keep every JavaScript chunk and the paired web assets from the same build.

The following isolated cases run without live model calls. Each path names a test file for `bun test`.

| What can go wrong | Expected behavior | Test |
|---|---|---|
| The browser loses the launch response | The same request key retrieves the first result | [Authorization](../apps/web/src/connect/authorize.test.ts) |
| A worker returns after losing its lease | The controller rejects the stale result and recovers the job | [Controller](../apps/runner/src/engine.test.ts) |
| A model receipt is lost or partial | Keep the reservation or account conservatively before considering more work | [Accounting](../apps/runner/src/work.test.ts) |
| SQLite cannot write an intent or a receipt | No new call without a durable intent. Preserve uncertain charges across restart | [Storage pressure](../apps/runner/src/storage-pressure.test.ts) |
| The backup manifest hits a full disk | No incomplete backup appears as a published snapshot | [Vault](../packages/storage/src/vault.test.ts) |
| A saved Omega version is incompatible | Keep the shift paused with its existing results and permit an explicit end | [Checkpoint](../apps/runner/src/scope.test.ts) |
| Docker disappears or a worker stalls | Fail a missing daemon check, bound execution and clean up the owned worker | [Driver](../apps/runner/src/driver.test.ts) and [sandbox](../packages/adapters/src/lab/sandbox.test.ts) |
| A read loses the network, receives a denial or hits a rate limit | Retry only bounded transient reads. Never infer a successful remote write | [Git](../packages/adapters/src/host/git.test.ts) and [transport](../packages/adapters/src/fork/transport.test.ts) |
| A failed gate leaves too little time or budget for a repair | Keep the original proof and failed gate together. Preserve any uncertain charge | [Repair](../apps/runner/src/publish/rounds.test.ts) |

## Measure one rehearsal

1. Verify the CLI and browser show the same trial ID and can open the patch, report and event export. In a separate trial, terminate the controller during a local worker step, restart with the same home, then compare job IDs, checkpoints, receipts and the two exports. Preserve the actual interruption.
2. Choose fresh functions and time zones where calendar behavior differs. Exclude wrappers, unsupported argument shapes and prior trials. Check the full baseline in each region and verify the latest fork analysis against the pinned base. Review the [two revision roles](publishing.md#which-revision-a-shift-uses).
3. Start a 30–45 minute local shift with the [live prerequisites](../docs/usage.md#try-a-live-module) and a reviewed plan. Set `output` to `local` and `prLimit` to zero. Choose a unique request key and reuse it only for the same launch. Record the plan, release, workflow version, model profiles, image and machine clock. Compare provider headroom with the caps. The historical plan is evidence of an earlier attempt. It authorizes no future spend.
4. Record resource pressure, disk growth, concurrency and missing samples alongside the event log. Keep observers read-only. For this [Linux measurement](../examples/rehearsal/README.md), sample the process tree, available memory and filesystem space about once a second. For worker containers, read CPU, memory high water and OOM counters from their cgroups. Track unique container IDs so the same worker is counted once. Record gaps and exits during sampling.
5. After the shift ends, set `id` to the accepted UUID and `proof` to an unused path outside Git. Export the records from the running controller.

```sh
umask 077
mkdir -m 700 "$proof" &&
  bun --no-env-file dist/nibbles.js status "$id" --json > "$proof/status.json" &&
  bun --no-env-file dist/nibbles.js export "$id" > "$proof/events.jsonl" &&
  bun --no-env-file dist/nibbles.js checks "$id" --json > "$proof/checks.json" &&
  bun --no-env-file dist/nibbles.js report "$id" --json > "$proof/report.json" &&
  bun --no-env-file dist/nibbles.js report "$id" --markdown > "$proof/report.md"
```

Keep the original launch receipt, reviewed plan and per-study files. Confirm report totals, all referenced artifacts and zero held requests. Replay a verified study with the pinned worker. Stop the idle runner, take a [manual backup](../docs/usage.md#backup-and-restore) and restore it under an unused home. Compare the recovered events, checks, study digests and report with the exports before switching homes.

## Size a fresh plan

The following check runs offline on committed exports. It accepts a 30–45 minute local rehearsal on the pinned fork that ended for time with unprocessed scopes. Run it from the repository root.

```sh
bun --no-env-file apps/runner/src/report/read-load.ts examples/rehearsal 24300
```

Use the path to your own export in place of `examples/rehearsal` and your plan duration in seconds. Keep the original JSONL event bytes including the final newline. The reader checks the plan digest, terminal state, timeline continuity, ledger totals and schedule. It rejects interrupted, manually controlled or incomplete rehearsals. It measures capacity from recorded events. Independent replay and evidence review are still needed.

The window includes events later than ten minutes before each event and up to that event. Compute separate peaks for accepted studies, all settled scopes, model requests, billed tokens and reported prices. A blocked scope consumes a place in the queue. Duplicate retries cannot inflate settlement counts. Round each projection up after multiplying the peak by the duration in seconds and dividing by 480. This scales a ten-minute rate and adds 25%. Add one request and the largest model reservation to the projected token and request limits.

Validate fresh module and zone combinations against the real pinned tests, keep a disjoint reserve, and repeat the screen after any plan change. A zone belongs only when the function has different observed calendar behavior. A base revision, dependency or provider change may invalidate the measurement. Review unpriced requests and provider headroom separately. Price estimates do not establish a bill or guarantee capacity.

## Admission and rollback

Before an uncached paid call the controller checks the smaller of the wall and monotonic windows. Meta needs more than 20 seconds and Tirion needs more than 105 seconds. These include five seconds to settle the receipt. Admission runs again after the fork read, inside the reservation transaction. A skipped late call leaves a controller event and starts the deadline drain. A hard deadline remains authoritative. An uncertain call still holds its reservation.

After a recognized transient failure, the controller can retry the pinned fork read at most twice. It waits 7,500–7,999 ms before the second read and 15,000–15,999 ms before the third. The total scheduled wait is 22,500–23,998 ms, plus the time spent reading. Each retry gets a durable event with the chosen delay before dispatch. The controller checks the remaining time again before reserving a model call. Revision drift, denied credentials and malformed output stop the read. This policy grants no permission to repeat a write.

The [interrupted first attempt](../examples/stopped/README.md) records the earlier 300 ms and 1,000 ms waits. Preserve an early stop and its original logs. Use a fresh plan, a new key and a separate clock for any subsequent attempt.

If a prerequisite fails, hold launch. Save the error and resolve it before freezing the release. If a live run requires intervention, retain its partial results as a distinct attempt. Keep its original service, vault and credentials together until the controller has ended and all possible writes have been reconciled.

To roll back, stop the idle service, preserve the current vault, then build the earlier green revision in a separate checkout. Use the matching CLI, dashboard, locked dependencies and a compatible, restorable snapshot. Restore into an unused directory outside both homes. Recheck the plan base and checkpoint compatibility before starting any new work. Keep historical receipts and never replay uncertain operations.
