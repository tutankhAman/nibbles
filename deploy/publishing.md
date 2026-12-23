# Rank a shift and inspect a draft

The default output stays on disk. The [live example](../examples/draft/README.md) follows a generated test through the personal fork and shows why a locally verified test can still require review.

## Start with local output

After [setup](../docs/usage.md#try-a-live-module), start `bun run nibbles runner` in its own terminal. From a second terminal in the same checkout, use the [two-module example](local-plan.json). This starts **real, billable work** for at most ten minutes. It cannot push.

```sh
bun run nibbles start --live --plan deploy/local-plan.json
bun run nibbles status
```

A trial works without a SonarQube project. A full shift requires a fresh SonarQube analysis of every selected source file on the pinned revision. Keep modules and time zones distinct within their lists. The first time zone covers every module. Additional zones apply to `regionalModules`, or all modules if omitted.

### Select regional work

For a local CLI shift, use `zoneModules` to narrow a later zone to a nonempty subset of `regionalModules`. This lets you skip duplicate calendar behavior. For example, a plan with `["UTC", "Europe/Paris", "Asia/Tokyo"]`, two regional modules and `"zoneModules": {"Asia/Tokyo": ["differenceInDays"]}` runs both regional modules in Paris and only `differenceInDays` in Tokyo. The first zone still covers the whole selection. The runner preserves the frozen ranking within each zone.

### If a model receipt goes missing

By default, an uncertain model request stops the shift. For a ranked local CLI shift, you can set `"onUncertainModel": "scan"` in the plan **before launch**. Trials and draft plans reject this option.

1. Nibbles holds the request and its full token allowance. It blocks the affected slot as `uncertain` and disables further model requests for the entire shift, including after a restart. Check actual usage with the provider. Reconciliation of GitHub writes cannot settle a model charge.
2. For later slots, Omega runs the existing tests on the pinned source, reads the frozen SonarQube signals and runs Stryker. It reruns one caught mutation and one surviving mutation when available. No test generation, repair or remote publication occurs in these slots. The same deadline applies.
3. Read `report <id> --json` for `localScans` and `totals`. The report keeps original scan outcomes, flags inconsistent suite counts or inconclusive reruns, and never credits a recheck as a new test or detection. A held request keeps total cost unknown.

The event log links the blocked slot to its `.hold` entry and later progress to `.local` checkpoints. Restarting a local graph reuses saved task receipts. Budget exhaustion still stops the shift.

### If the fork becomes unreachable

A separate setting, `"onForkUnavailable": "scan"`, applies only to an already prepared local CLI shift. After three recognized transient failures reading the pinned fork before a model call, the runner logs two retry notices and a `.offline` event. It blocks the affected slot before reserving the request, disables later model calls and uses the same local checks described above. Both settings can coexist. Neither one authorizes a new model call on stale data.

The runner still stops on a changed revision, rejected authorization, malformed response or failed initial preparation. Restart requires a fresh preflight with the same source, fork pin and Docker daemon.

### Which revision a shift uses

| Revision | What it identifies |
|---|---|
| Source `a9739fb3e5384a810e90d7376446f6d84ecc5029` | Test inputs, mutation IDs and offline replay, including the original studies |
| Fork main `bc035107682cc34165ac243c7851834c92256c8c` | New plans' `target.baseSha`, SonarQube measurements, recent Git history and draft publication |

Online preparation checks that fork main matches the pinned commit and that its first parent is the source revision. The first fetch goes into a separate staging directory. Later preparations reuse the verified Git objects and check the remote tip again. The only allowed change is [the browser workflow update](https://github.com/tutankhAman/date-fns/pull/2) from `ubuntu-latest` to `ubuntu-24.04`. Nibbles checks the path, file mode and both Git blobs. A different tip or delta stops preparation before model work. A full shift also requires the same SonarQube analysis ID and revision before and after reading the module measurements.

Before each new model request, Nibbles reads the fork's main revision again. By default, a failed read or changed revision stops the runner with reason `preflight` before reserving that request. If the authorization check before a write or repair detects a changed base or an unprotected main branch, the runner keeps the committed local study and stops the shift. Cached model results and offline replay need no network check.

Use the [current sample plan](local-plan.json) for a new shift. Historical plans, receipts and evidence retain their original fingerprints. [Complete or end original-base work before upgrading](runner.md#upgrading-the-runner). An incompatible resume returns a conflict and keeps the shift paused. Use a fresh launch key for any separately approved run. Offline replay needs only the original prepared source cache and image.

### How Nibbles orders work

One frozen ranking determines scope order through restarts. Each score is a sum of evidence. Ties retain the submitted order.

| Signal | Contribution |
|---|---|
| SonarQube coverage | One point per five percentage points of uncovered code, rounded up |
| SonarQube issues | Five points per issue, up to 20 |
| Complexity | One point per unit above one, up to 20 |
| Recent changes | Three points per source edit in up to 99 first-parent commits, up to 15 |
| Unresolved survivors | Five points each, up to 25 |

The two approved revisions use identical test inputs. For each module, Nibbles can use the latest unresolved survivor count from either revision. The SonarQube measurements for a new shift must still match the current fork revision.

Missing inputs remain unknown and earn no points. The [saved schedule](../examples/draft/ranking.json) includes the original position, resulting rank and where each module would rank without each factor. An unknown history means no usable prior result was found within the bounded search. Review the reported score alongside the number of mutations actually assessed.

## Enable a draft deliberately

Only `tutankhAman/date-fns` at the pinned base is supported. Sign in to GitHub CLI as the owner on the runner host. Confirm that the GitHub App can analyze fork PRs, that Actions is enabled on this fork and that the fork contains no sensitive workflow credentials. A different account can use local output. Never put credentials into a plan.

Nibbles checks the account, repository ID, upstream identity, push permissions, main branch SHA and protection before a draft shift and again before a new write. This fork requires both the GitHub Actions `tests` context and the SonarCloud analysis with their specific App IDs. Strict status checks apply to administrators. Force pushes and deletion of main are disabled. Every fork workflow uses the same job name, so the runner verifies the five distinct workflow IDs separately.

To request draft output, save a separate copy of the plan and edit it before launching.

- Choose `"mode": "shift"`, `"output": "draft"` and a `prLimit` from 1 through 5. The allowance applies to the whole shift. A repair stays on the same PR.
- Set a bounded `durationSec`, `requestLimit` and `tokenLimit`. Leave time for CI. Before a request the runner reserves 8,192 tokens for Meta or 220,000 for Tirion. An uncertain response holds the full reservation. These are admission limits. Dollar estimates may be incomplete.
- Review the selected modules. Run `bun run nibbles start --live --plan /absolute/path/to/your-plan.json`. Use a stable `--key` when resending the same request after a lost connection. A new request key never authorizes the replacement of an existing branch.

The publisher saves the local study first. A scope proposes at most one test for its selected survivor. The change builder accepts up to four compatible tests for a single module and time zone, regenerates the append-only diff, runs the formatter and rechecks each claimed mutation. The live runner sends one verified scope per publication. It never includes production files, writes to upstream, promotes a draft or merges a PR.

The branch and marker depend on the fork repository ID, plan base and sorted mutation IDs. The first commit must have the plan base as its only parent and the remote branch must be absent. A repair must follow the previous failed head on the same PR. A human merge stops automatic repair. The later checks on [draft #1](https://github.com/tutankhAman/date-fns/pull/1) belong to its updated head and leave the [original evidence](../examples/draft/README.md) unchanged.

## Interpret the result

```sh
bun run nibbles checks <id>
bun run nibbles checks <id> --refresh
bun run --silent nibbles checks <id> --refresh --json
```

Replace `<id>` with the shift ID. Reading the stored report requires only a running controller. Refresh uses the client's GitHub CLI and public SonarQube access. It leaves the original report unchanged. The command exit code describes the read. Inspect the recorded and current gate states separately.

**Ready for review** requires the draft, operation marker, exact head, base, appended file, all five workflows and PR-specific SonarQube analysis to agree. Synthetic merge commits must have exactly the expected parents. A changed head invalidates earlier evidence. The runner makes at most twelve observations per review, bounded by the original deadline. For late CI, refresh after the shift.

A confirmed SonarQube failure can reach Tirion only when GitHub tests pass and there are supported unresolved issues on newly added test lines. Nibbles sends the rule, file and line, checks a different proposal and independently repeats verification. It permits at most two repair rounds. A failing dependency, stale result, unsupported issue, timeout or human change keeps the result blocked. Local tests remain **Verified locally** when their proof passes.

## Recover a lost response

The runner journals a write before dispatch. A restart reads the deterministic branch and marked PR across open, closed and merged states. An exact witness confirms the operation. An unexpected human commit or a closure stops publication. A later approved shift can retry an earlier blocked preflight only when the original journal proves that no write was attempted.

If a finished draft shift still has a held GitHub operation, stop the runner and check the original home. A direct read can confirm the previous push or PR without repeating it.

```sh
bun run --silent nibbles reconcile <id> --json
bun run --silent nibbles backup --json
```

`confirmed` counts verified writes. `held` counts unresolved GitHub operations and results in a nonzero exit status when positive. Inspect those manually before another attempt. This command appends a recovery event for confirmed writes and keeps the original shift and gate snapshots intact. Uncertain model charges cannot be released by a GitHub observation. Use only a fresh backup marked `restorable`.
