# Restart a runner mid-scan

Look for **one planner request and two attempts at the same local scan**. This deliberate interruption contributes no unattended time.

## Match the filmed restart

The [67-event trial](../examples/restart/README.md) uses shift `04878b4b-8ff4-418e-8527-e8e6ca4f53e2`. The controller stopped during a scan. One planner call succeeded before the interruption. After restart the runner reclaimed one worker, reused the baseline and module signals and retried the scan with the same input. The observation gap was 5.735 seconds.

From the repository root with Bun 1.5.0, check this export without keys or Docker.

```sh
bun install --frozen-lockfile
bun --no-env-file apps/cli/src/verify-run.ts examples/restart/04878b4b-8ff4-418e-8527-e8e6ca4f53e2
```

Expect `runtime.recoveries` 1, `work.reused` 2 and `totals.requests` 3.

## Compare the earlier trial

A separate integration test checks the [published snapshots, study and patch](https://github.com/tutankhAman/nibbles/tree/f908107b91039a78fc1c323fd105ef8b857745bc/examples/recovery) without API keys or Docker.

```sh
bun test ./apps/runner/src/recovery.integration.test.ts
```

The [original build](https://github.com/tutankhAman/nibbles/commit/e49d8700e6fcc10e89f8e3a2f3c2b3d6e3d4d7db) ran trial `262ad176-381b-458b-9828-42ca692140df`. In the [log](https://github.com/tutankhAman/nibbles/blob/f908107b91039a78fc1c323fd105ef8b857745bc/examples/recovery/events.jsonl#L9-L21), events 9–10 record the planner. The scan starts at 12. Event 14 records a 1.822-second observation gap. Events 18–19 reuse the baseline and signals. At 20 the scan restarts with the same input. The [before](../examples/recovery/before.json) and [after](../examples/recovery/after.json) snapshots show checkpoint 2 and one committed request. The [final snapshot](../examples/recovery/final.json) shows checkpoint 9, one accepted study and three committed requests.

For a fresh Docker replay, follow the [host prerequisites](../README.md#replay-without-api-keys). In **terminal A**, use Bash and a private home on local disk. Preparation needs network access. Replay runs offline. Stop if any setup command fails. Use the new private directory only.

```bash
umask 077
demo_home=$(mktemp -d "$HOME/nibbles-recovery.XXXXXXXX") &&
  export NIBBLES_HOME="$demo_home" &&
  printf 'export NIBBLES_HOME=%q\n' "$NIBBLES_HOME" &&
  bun run nibbles prepare &&
  bun run nibbles replay examples/recovery/study.json
```

## Try a separate live interruption

Use two Bash terminals in the same checkout. Keep the new home private with no automatic supervisor. [Configure Meta and Tirion](../README.md#try-a-live-module) in A. The new UTC trial allows five minutes, up to three billable requests and zero PRs.

**A** — Once preparation succeeds, start the foreground runner and note its printed PID.

```bash
[[ -d "$demo_home" && "$NIBBLES_HOME" == "$demo_home" &&
   "$demo_home" == "$HOME"/nibbles-recovery.???????? ]] &&
  bun run nibbles runner
```

**B** — Paste A’s printed `export` line. With `jq` installed, check the authenticated runner PID.

```bash
umask 077
demo_nibbles() { bun run --silent nibbles "$@"; }
demo_pid() { demo_nibbles health --json | jq -er 'select(.live and .ready and .pid > 1) | .pid'; }
runner_pid=$(demo_pid) && printf 'Runner PID %s\n' "$runner_pid"
```

**Only if the PIDs match**, run this block in B. It deliberately sends SIGKILL to the dedicated demo runner. It checks the current job and the latest scan event in the log. A heartbeat can arrive while a scan is still running.

**Timing risk.** The status check and signal are separate operations. The scan may finish between them. If the next paid request starts before the signal, its allowance can remain reserved. Use a dedicated trial and check provider usage before any retry. Use the recorded trial above if you cannot accept that risk.

```bash
active_scan() {
  jq -e --arg id "$id" '
    .shiftId == $id and .desired == "run" and .state == "running" and
    .epoch == 1 and .checkpoint == 2 and .activeJob == "0.scan" and
    .totals.requests == 1 and .totals.reservedRequests == 0
  ' >/dev/null
}

first_attempt() {
  jq -se --arg id "$id" '
    map(select(.shiftId == $id and .kind == "step" and .jobId == "0.scan")) |
    length == 1 and .[0].attempt == 1 and .[0].outcome == "started"
  ' >/dev/null
}

[[ -d "$NIBBLES_HOME" && "$NIBBLES_HOME" == "$HOME"/nibbles-recovery.???????? ]] &&
[[ "$runner_pid" =~ ^[1-9][0-9]*$ && "$(demo_pid)" == "$runner_pid" ]] &&
id=$(demo_nibbles start --live --module isWithinInterval --key recovery-demo --json |
  jq -er 'select(.kind == "accepted") | .shiftId') &&
while view=$(demo_nibbles status "$id" --json); do
  jq -e '.desired == "run" and .epoch == 1 and .checkpoint <= 2' <<<"$view" >/dev/null || break
  if active_scan <<<"$view"; then
    history_file="$NIBBLES_HOME/scan-events.jsonl"
    demo_nibbles export "$id" > "$history_file" &&
      first_attempt < "$history_file" &&
      [[ "$(demo_pid)" == "$runner_pid" ]] &&
      before=$(demo_nibbles status "$id" --json) &&
      active_scan <<<"$before" &&
      jq -e --slurpfile log "$history_file" '.latest.seq == $log[-1].seq' <<<"$before" >/dev/null &&
      printf '%s\n' "$before" >"$NIBBLES_HOME/before.json" &&
      kill -KILL "$runner_pid"
    break
  fi
  sleep 0.2
done
```

If any check fails, leave the runner alone and let the trial finish. If the signal was sent, confirm the interrupted job from the exported log. A missed scan gives no restart evidence. After SIGKILL, **run `bun run nibbles runner` again in A** with the same home, credentials and Docker daemon. Recovery is automatic. Do not issue another start.

**B** — Once A reports ready, compare its new PID and capture the same shift.

```bash
demo_nibbles health
demo_nibbles status "$id" --json >"$NIBBLES_HOME/after.json"
jq '{shiftId,digest,deadline,epoch,checkpoint,activeJob,requests:.totals.requests}' \
  "$NIBBLES_HOME"/{before,after}.json
demo_nibbles logs "$id" --follow
demo_nibbles status "$id" --json >"$NIBBLES_HOME/final.json"
demo_nibbles report "$id"
demo_nibbles export "$id" >"$NIBBLES_HOME/events.jsonl"
jq -r 'select(.kind=="step" and .outcome=="started") |
  [.seq,.jobId,.attempt,.generation,.inputDigest] | @tsv' "$NIBBLES_HOME/events.jsonl"
```

Match the ID, plan digest and deadline. The epoch advances. If the second snapshot is late, use the log to confirm one `0.planner` start and `0.scan` attempts 1 and 2 with identical inputs and different generations. If `final.json` shows a held reservation, check provider usage before retrying. A live proposal can be inconclusive. Only replay a verified finding with `bun run nibbles replay "$NIBBLES_HOME/runs/$id"/*/study.json`. Stop the idle runner with Ctrl+C in A.
