# Review the overnight evidence

Start with the [morning report](../runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/report.md). Its first line counts verified **test IDs**. Twenty verified observations across time zones reduce to 16 test IDs, 11 distinct assertions and four newly detected mutations. A maintainer should review the four [representative findings](../runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/README.md#results-and-exclusions) before choosing tests to keep. The shift was local and opened no pull requests.

## Trace one decision through Omega

Use [the original log](https://raw.githubusercontent.com/tutankhAman/nibbles/b34f3b513c572fb7f299d74519c73d78032dc2ad/runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/events.jsonl) or inspect the checkout. Each event number is also its line number. The first study concerns a tie between dates.

```sh
run=runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0
sed -n '1,46p' "$run/events.jsonl" | jq -r '
  select(.kind == "scope" or (.kind == "step" and .outcome == "started")) |
  [.seq, .at, .role, .message] | @tsv'
```

| Events | Decision |
|---|---|
| 5–11 | The verifier runs the original tests. The planner reads module signals and chooses a ranking focus. |
| 14–18 | The investigator ranks mutations missed by the original suite and selects one to investigate. |
| 22–26 | The engineer asks Tirion for a regression test, then prepares a [test-only patch](../runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/findings/ecd8e45909fe504c44d21da5f128ce5efe363ee577d7f47da3a30b6a4a5815c2/test.patch). |
| 28–38 | The verifier checks the exact mutation, a different mutation and the evidence references. |
| 41–46 | The publisher saves the [study](../runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/findings/ecd8e45909fe504c44d21da5f128ce5efe363ee577d7f47da3a30b6a4a5815c2/study.json). The controller commits its fingerprint. |

Read the [independent replay](../runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/replays/slot-0.txt) from top to bottom. The changed copy passed all 3,148 active original tests. On the unmodified implementation the new test passed twice. With the mutation applied, exactly that assertion failed. The clean regression run then passed all 3,149 active tests.

## Check duration, gaps and the final state

The [release](https://github.com/tutankhAman/nibbles/commit/f908107b91039a78fc1c323fd105ef8b857745bc) ran from 00:30:27.926 to 07:15:28.241 UTC on December 22. Use the [offline verifier](verify-run.md) with the `run` directory above. A silent `diff` confirms a match with the [saved summary](../runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/verification.json). This check needs the locked dependencies, `jq` and no API keys.

```sh
bun --no-env-file apps/cli/src/verify-run.ts "$run" | diff -u "$run/verification.json" -
sed -n '17575,17579p;29411,29424p;32797,32800p' "$run/events.jsonl" |
  jq -r '[.seq, .at, .role, .message, .outcome] | @tsv'
```

- **17,575–17,579** · An unresolved Meta request leaves 8,192 tokens reserved. Further model requests stop. Omega continues locally 53 ms after the hold. The 724 local studies add independent checks and no new detection credit.
- **29,411–29,424** · At 06:30:27.926 UTC, six hours after launch, a control on `differenceInCalendarDays` was running. The verifier recorded 60.409 seconds of timed work. The [control](../runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/findings/feee456a89c2492bca35dbef61c80a639a04cc68fe7787e964cbfccb31fbfa36/study.json) timed out, so it earns no detection credit.
- **32,797–32,800** · The final control has no result. At the deadline the controller cannot confirm worker cleanup. The shift closes as `failed`. [A subsequent fix](https://github.com/tutankhAman/nibbles/pull/11) addresses a reproduced cleanup race. The log does not identify the exact cause.

The controller recorded zero interventions and restarts across **6h 45m**. Completed timed tasks account for 6h 22m 38.346s. The stricter work check splits handoffs of at least 30 seconds and intervals with missing receipts. Its longest segment is 3h 19m 09.504s. Read the [audit limits and costs](../runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/README.md#how-much-work-can-the-log-establish) alongside the log. The exported files alone cannot decide event eligibility.

### Cleanup after closure

On December 22 at 14:08:24.112 UTC the original controller restarted for a cleanup check. It appended [event 32,801](cleanup.jsonl) confirming cleanup. Docker listed no containers for the shift’s owner label. The new export preserved every byte of the original 32,800 lines. Its verdict, end time, work, counts and reserved usage were unchanged. This check adds no time to the overnight interval.

Keep the receipt separate from the original evidence. To check the complete later event stream on Linux, use the same `run` variable as above.

```sh
cat "$run/events.jsonl" docs/cleanup.jsonl | sha256sum
```

Expect `79258909b96594b30029493e4cd32f98b5c4215584aacfa919d4bf4232405405`.

## Keep the other sessions separate

| Evidence | What it demonstrates |
|---|---|
| [Operator restart and reproduction](recovery.md) | One planner call, two local scan attempts and a saved checkpoint in a separate 67-event trial |
| [Rehearsal](../examples/rehearsal/README.md) | Throughput and scope sizing |
| [Disconnect](../examples/stopped/README.md) and [held request](../examples/held/README.md) | Two early endings, each with its own ID and clock |
| [Controlled draft](../examples/draft/README.md) | An earlier, explicitly approved test change on the personal fork. Its recorded checks belong to that draft. |

## Check the quality gate

Use the [Nibbles main dashboard](https://sonarcloud.io/dashboard?id=tutankhAman_nibbles) and [matching build history](https://github.com/tutankhAman/nibbles/actions/workflows/checks.yml?query=branch%3Amain). The [manifest](../runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/manifest.json) preserves the launch checks for the frozen release and target. A later analysis of main describes a different revision.

One development example starts with [S2245 on the retry timer](https://github.com/tutankhAman/nibbles/actions/runs/50899661249/job/157117953698). [PR #9](https://github.com/tutankhAman/nibbles/pull/9) introduced a bounded integer delay and boundary tests. The [reanalysis passed](https://github.com/tutankhAman/nibbles/actions/runs/50901074186/job/157122635165). See the [tool disclosures](../README.md#who-built-and-ran-it).
