# Recovery during a real mutation scan

One interval trial ran on [e49d870](https://github.com/tutankhAman/nibbles/commit/e49d8700e6fcc10e89f8e3a2f3c2b3d6e3d4d7db). We killed the foreground runner while Stryker was scanning. The replacement reclaimed one container, reused the original tests and SonarQube signals, then resumed Omega at checkpoint 2. Tirion proposed [a test](test.patch) that caught the upper-bound bug. The resulting [study](study.json) passed an independent offline replay.

The trial took 36.962 seconds of wall time, including a 1.822-second observation gap measured from the last persisted heartbeat. It was deliberately interrupted and supplies **no qualifying unattended time**.

## Check the evidence

Follow shift `262ad176-381b-458b-9828-42ca692140df` in the [ordered events](events.jsonl). Each snapshot contains the same shift ID, plan digest and deadline.

| Snapshot | Last event | Checkpoint | Committed requests | Outcome |
|---|---:|---:|---:|---|
| [Before termination](before.json) | 13 | 2 | 1 | Scan attempt 1 in progress |
| [After restart](after.json) | 20 | 2 | 1 | Scan attempt 2 in progress |
| [Final](final.json) | 52 | 9 | 3 | One completed study, no unresolved charges |

Events 9–10 contain the only planner call. Events 12 and 20 show the same scan input with different attempt numbers and worker generations. Events 23–24 and 26–29 account for the investigator and test engineer. The agents reported 9,873 tokens in total. The Tirion estimate of USD 0.031169 was reported as covered. Meta dollar cost is unknown.

From the checkout, verify the comparison without a provider. To rerun the experiments in Docker, first [prepare the dependency cache](../../README.md#replay-without-api-keys).

```sh
bun test apps/runner/src/recovery.integration.test.ts
bun run nibbles replay examples/recovery/study.json
```

## Reproduce the interruption

Use a separate private data directory and the [live prerequisites](../../docs/usage.md#try-a-live-module). Disable [automatic restarts](../../deploy/runner.md) for this demonstration. Use both terminals on the same machine, from the same checkout. This trial can spend up to three model requests. Only the first terminal needs the model key.

**Terminal A** starts the controller. Keep it in the foreground and note its PID.

```sh
export NIBBLES_HOME="$PWD/.nibbles/demo"
bun run nibbles prepare
bun run nibbles runner
```

**Terminal B** starts the trial and waits for the first scan. The optional polling commands require jq. A scan can finish in seconds. Prepare the commands before starting.

```sh
export NIBBLES_HOME="$PWD/.nibbles/demo"
bun run --silent nibbles health
bun run --silent nibbles start --live --module isWithinInterval
while :; do
  view=$(bun run --silent nibbles status --json) || break
  printf '%s\n' "$view" | jq '{shiftId,state,activeJob,checkpoint,requests:.totals.requests}'
  printf '%s\n' "$view" | jq -e '.activeJob=="0.scan" or .ended!=null or .desired!="run"' >/dev/null && break
  sleep 0.2
done
```

When you see `0.scan` with one committed request, send `kill -9 <runner-pid>` from terminal B, replacing the placeholder with the PID you verified against terminal A. Only interrupt your isolated runner. If the scan has finished, you can also interrupt `0.proof` after three committed requests. Avoid interrupting paid requests. A lost response with uncertain billing stays reserved.

**Terminal A** runs `bun run nibbles runner` again with the same home and credentials. Never submit a second start command to resume the shift. In **terminal B**, compare the new PID, shift ID, deadline and model count with the original. Once complete, inspect the events.

```sh
bun run --silent nibbles health
bun run --silent nibbles status
id=$(bun run --silent nibbles status --json | jq -er .shiftId)
bun run --silent nibbles export "$id" | jq -r '[.seq,.jobId,.attempt,.outcome,.message] | @tsv'
```

Expect one start for `0.planner`, two starts for the interrupted job and one committed study if verification completes. Later model calls can increase the counter after the interrupted job finishes. A real provider can also return an inconclusive proposal. Inspect the evidence before calling any test verified.
