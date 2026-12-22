# One planner call across a real restart

In a separate trial on December 21, the controller process was killed during a local mutation scan. The runner recovered the saved workflow, reused two results and retried the interrupted scan. It completed the study with three settled model requests and no publication. **This trial contributes zero time to the overnight shift.**

Trial `04878b4b-8ff4-418e-8527-e8e6ca4f53e2` ran from 17:52:22.485 to 17:54:20.455 UTC. The [log](04878b4b-8ff4-418e-8527-e8e6ca4f53e2/events.jsonl) records all 67 events in order. Line numbers equal event numbers.

| Events | What to check |
|---|---|
| [12–15](04878b4b-8ff4-418e-8527-e8e6ca4f53e2/events.jsonl#L12-L15) | The planner completes once. Checkpoint 2 is durable. The first local scan starts without a matching result. |
| [16–19](04878b4b-8ff4-418e-8527-e8e6ca4f53e2/events.jsonl#L16-L19) | The runner records a 5.735-second observation gap, restarts, reclaims one worker and returns to running. The gap measures time since the previous controller observation. |
| [20–25](04878b4b-8ff4-418e-8527-e8e6ca4f53e2/events.jsonl#L20-L25) | The baseline and module signals are reused. Scan attempt 2 carries the input digest from event 15 and succeeds. No second planner call appears. |
| [62–67](04878b4b-8ff4-418e-8527-e8e6ca4f53e2/events.jsonl#L62-L67) | The ninth checkpoint closes the workflow. The runner commits one study and finishes the planned scope. |

The [test](04878b4b-8ff4-418e-8527-e8e6ca4f53e2/findings/62061035628aab4dc72ee0d2af842f67d41a83dd551fac326fec56040d953b39/test.patch) rejects a timestamp one millisecond past the end of an interval. The [study](04878b4b-8ff4-418e-8527-e8e6ca4f53e2/findings/62061035628aab4dc72ee0d2af842f67d41a83dd551fac326fec56040d953b39/study.json) shows why it matters. Existing tests caught 19 of 20 mutations. This assertion detected the remaining one. See the [report](04878b4b-8ff4-418e-8527-e8e6ca4f53e2/report.md) and [final status](04878b4b-8ff4-418e-8527-e8e6ca4f53e2/status.json).

## Check the export

With [the locked dependencies installed](../../README.md#replay-without-api-keys), run the following at the repository root. No keys or Docker are needed for the [offline verifier](../../docs/verify-run.md).

```sh
bun --no-env-file apps/cli/src/verify-run.ts examples/restart/04878b4b-8ff4-418e-8527-e8e6ca4f53e2
```

Expect one interruption, one recovery, two reused results, three settled requests and one accepted study. The controller’s intervention counter tracks commands sent to the runner. The deliberate process kill appears as a gap and a recovery. The event file has SHA-256 `3c7464784b6541ec451786bc3fcd58bbfb011102fcb6bd40becb62f6593ae0d0`.

The [earlier recovery trial](../recovery/README.md) used a different shift ID and fork base. Keep its snapshots separate.
