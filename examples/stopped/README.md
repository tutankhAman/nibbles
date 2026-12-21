# First attempt stopped during a fork check

**Excluded from the six-hour interval.** On 21 December 2026 the controller ran for 6 minutes 33.499 seconds. Its last action was a preflight stop. The next attempt must establish its own uninterrupted interval.

| Record | Result |
|---|---|
| [Launch](launch.json) | `8a6be5b0-5c44-417b-a771-6d50451c39c9` |
| UTC | 19:53:36.019 to 20:00:09.518 |
| Release | [278a473](https://github.com/tutankhAman/nibbles/commit/278a4730ac61411a2bed0a32f60bec6ebf8ddcdc) · [CI](https://github.com/tutankhAman/nibbles/actions/runs/50884634678) |
| [Plan](plan.json) | 21 functions × 46 regions, 24,300 seconds maximum, local output |
| [Events](events.jsonl) | 349 consecutive events, 79 heartbeats, 5.009 s maximum heartbeat silence |
| [Status](status.json) | 8 accepted studies, 2 blocked slots, 956 unsettled slots |
| [Report](report.md) | 103 of 119 eligible mutations caught, 16 survived, 22 timed out, 0 new detections |
| [Ledger](report.json) | 26 settled requests, 45,408 tokens, no held requests or pending reservations |
| [Checks](checks.json) | No target writes |

## Where work stopped

The planner was about to examine `differenceInISOWeekYears` in UTC at slot 10. Events 345 and 347 record two retries of the read-only fork check, after 300 ms and 1,000 ms. Events 348 and 349 record the drain and partial close. The planner never reserved a model call for that slot. The earlier six priced requests had a combined estimate of $0.226180 covered by the subscription. The other 20 requests had no price in the receipts.

The host recorded a network interruption from 19:59:48 to 20:00:09 UTC. The public event log establishes the retry sequence and stop reason. It cannot establish the cause of the network failure. The [revised policy](../../deploy/rehearsal.md) gives the same two reads more time and still requires the exact pinned revision.

## Check the exports

The [manifest](manifest.json) records the launch inputs, build, preflight checks and SHA-256 hashes of the seven original CLI exports. No test qualified for a patch. The private study receipts stay outside this example.

```sh
(cd examples/stopped && jq -r '.sha256 | to_entries[] | "\(.value)  \(.key)"' manifest.json | sha256sum --check -)
tail -5 examples/stopped/events.jsonl | jq -c '[.seq, .at, .message]'
```
