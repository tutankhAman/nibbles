# A request without a receipt · 21 December 2026

**Excluded from the overnight interval.** This earlier attempt stopped after 1h 46m 23.228s. The preceding [fork disconnect](../stopped/README.md) and the [December 22 run](../../runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/README.md) have separate IDs.

[Launch](080f42f3-31df-4a70-a70a-c7550fb0622c/launch.json) · [Plan](080f42f3-31df-4a70-a70a-c7550fb0622c/plan.json) · [Log](080f42f3-31df-4a70-a70a-c7550fb0622c/events.jsonl) · [Report](080f42f3-31df-4a70-a70a-c7550fb0622c/report.md) · [Status](080f42f3-31df-4a70-a70a-c7550fb0622c/status.json) · [Manifest](080f42f3-31df-4a70-a70a-c7550fb0622c/manifest.json)

| Record | Observation |
|---|---|
| Shift | `080f42f3-31df-4a70-a70a-c7550fb0622c` |
| UTC | 21:27:23.211 through 23:13:46.439 |
| Nibbles | [120b68b](https://github.com/tutankhAman/nibbles/commit/120b68bda71882728282589351b1f95d190057df) · [Release checks](https://github.com/tutankhAman/nibbles/actions/runs/50901795761) |
| Activity | 6,040 events, 1,276 heartbeats, zero recorded interventions and zero restarts |
| Work | 131 accepted studies, 65 blocked slots, 773 remaining |
| Output | Eight distinct test IDs, seven distinct assertions, two additional mutation IDs detected, zero PRs |
| Billing | 513 settled requests and 964,382 reported tokens, plus one unresolved request with a 220,000-token reservation |

At event 6,036 the engineer began the test proposal for `setMonth` in `America/Santiago`. The outcome at 6,038 was inconclusive. This release stopped further work under the budget policy. It kept the full Tirion allowance and did not send the request again. The provider outcome and total cost remain unknown. The estimate for 119 priced calls was $4.949811, all covered. The other 394 settled requests were unpriced.

The final vault was backed up and restored for comparison. The export preserves the original partial state and the reservation. [PR #10](https://github.com/tutankhAman/nibbles/pull/10) later introduced an opt-in local workflow for subsequent scopes in new plans.

## Check the original outcome

From the repository root with [dependencies installed](../../README.md#replay-without-api-keys), run

```sh
bun --no-env-file apps/cli/src/verify-run.ts examples/held/080f42f3-31df-4a70-a70a-c7550fb0622c
```

The [offline verifier](../../docs/verify-run.md) should report `state` as `partial`, `reason` as `budget` and `requiresReview` as true.
