# How Nibbles checks a test

A mutation is a deliberate change to production code, such as replacing `<` with `<=`. If every existing test still passes, the change survives. Some surviving changes are equivalent for valid inputs. Nibbles looks for a concrete input that distinguishes the two versions.

## One finding, end to end

In [the first overnight study](review.md#trace-one-decision-through-omega), two dates were equally far from the target. The original function kept the first date. The mutation chose the second.

| Omega role | Decision | Evidence |
| --- | --- | --- |
| Planner | Choose a ranking focus from the available module signals. | [Target analysis](https://sonarcloud.io/dashboard?id=tutankhAman_date-fns) |
| Investigator | Select a surviving change that a test can distinguish. | [Study](../runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/findings/ecd8e45909fe504c44d21da5f128ce5efe363ee577d7f47da3a30b6a4a5815c2/study.json) |
| Engineer | Ask Tirion for a case that exercises the tie. Render the proposal as a test. | [Patch](../runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/findings/ecd8e45909fe504c44d21da5f128ce5efe363ee577d7f47da3a30b6a4a5815c2/test.patch) |
| Verifier | Run the test against both versions. Check the failure location and rerun the clean suite. | [Replay transcript](../runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/replays/slot-0.txt) |
| Publisher | Save the study and verified patch locally for review. | [Morning report](../runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/report.md) |

## Which workflow to run

- **[Repository setup](dashboard/README.md#follow-a-repository-run)** checks eligible Vitest or Jest tests in a local or GitHub checkout. The configured provider can handle all model roles. Results stay local.
- **[Pinned date-fns workflow](usage.md)** uses Stryker, Meta and Tirion. Only an explicitly authorized [draft shift](../deploy/publishing.md) can publish to the controlled fork. The overnight run used local output.

## Where state lives

The [CLI](../apps/cli/) and [dashboard](../apps/web/) share one [runner](../apps/runner/). Closing either interface leaves the runner active. The runner records checkpoints and request reservations in the private data directory, which defaults to `.nibbles/`. Keep that directory and its backups private.

After a [restart](recovery.md), the runner checks the deadline and saved progress. It can retry an interrupted local scan. An unresolved provider request stays reserved to prevent a second charge. The [offline verifier](verify-run.md) checks published evidence without connecting to the private runner.
