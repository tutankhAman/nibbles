# Nibbles

Nibbles finds behavior the test suite would miss. Its Omega agents change one expression temporarily, ask Tirion for a regression test, then try the test on the original code and on the changed copy. A maintainer decides what to merge.

**[Open the local dashboard](docs/dashboard/README.md)** to explore a read-only report, set up the fork or follow a live shift. The browser and terminal share one runner and one event log.

**[Explore a real finding](examples/interval/README.md)** · Existing tests accepted a version of `isWithinInterval` that ignored the end date. A new test for one millisecond past the end detected that change. Trials and the example shift keep all output local. An explicitly approved draft shift can publish to [one controlled date-fns fork](https://github.com/tutankhAman/date-fns). Follow [a real draft through its checks](examples/draft/README.md).

## Follow the overnight run

On December 22, 2026, a single shift ran unattended for **6h 45m**. It recorded 4,857 heartbeats, zero interventions and zero restarts. The shift ended with **failed** status at the deadline because the controller could not confirm worker cleanup. A [separate restart](docs/review.md#cleanup-after-closure) later verified cleanup. One Meta request has no receipt. Omega stopped model calls and continued testing locally.

[Read the morning report](runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/report.md) · [Download the 32,800-event log](https://raw.githubusercontent.com/tutankhAman/nibbles/b34f3b513c572fb7f299d74519c73d78032dc2ad/runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/events.jsonl) · [Inspect the timing and limitations](runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/README.md) · [Check the separate restart](docs/recovery.md) · [See the Nibbles main gate](https://sonarcloud.io/dashboard?id=tutankhAman_nibbles)

Across 1,234 accepted studies, verified tests detected **four more mutations**. In one [test](runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/findings/ecd8e45909fe504c44d21da5f128ce5efe363ee577d7f47da3a30b6a4a5815c2/test.patch), two dates were equally close. Changing `<` to `<=` made `closestIndexTo` return index 1 instead of 0. The 3,148 active tests all passed on the changed copy. [The new assertion failed as intended](runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/replays/slot-0.txt).

The log accounts for **6h 22m 38s in timed jobs**. Two handoffs over 30 seconds and the unresolved request split the stricter local measure into shorter segments. Its longest segment lasted 3h 19m 09s. No time from other sessions is included.

### Check the log without credentials

From the repository root, use Bun 1.5.0 and the locked dependencies. Installation needs registry access or a populated package cache. The [verifier](docs/verify-run.md) itself runs offline without Docker.

```sh
bun install --frozen-lockfile
bun --no-env-file apps/cli/src/verify-run.ts runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0
```

Expect `events` 32800, `accepted` 1234, `state` failed and `requiresReview` true. Compare the [saved result](runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/verification.json) and the [release commit](https://github.com/tutankhAman/nibbles/commit/f908107b91039a78fc1c323fd105ef8b857745bc). The [review guide](docs/review.md) links the handoffs, quality checks, raw evidence and replay commands.

## Replay without API keys

Use macOS or glibc Linux as a regular user, Git, Bun 1.5.0, Node 26.15.1 and a running local Docker daemon. Docker needs bind access to the data directory. Run these commands from the repository root.

```sh
bun install --frozen-lockfile
bun run nibbles prepare
bun run nibbles replay examples/interval/study.json
```

Preparation checks the pinned source and the [reviewed workflow update](deploy/publishing.md#which-revision-a-shift-uses) on the fork. It verifies allowlisted sources and lockfiles, pulls the pinned Node image and installs frozen dependencies with lifecycle scripts disabled. It needs network access and several GB of free disk space. Prepare on each host. Keep `study.json` byte-for-byte identical and remove group or world write access if needed. Re-run preparation if Docker evicts the image.

Replay is offline. A fresh Stryker scan must reproduce the original mutation identities and outcomes. Nibbles regenerates the test and reruns the [six checks](examples/interval/README.md). Expect one intentional assertion failure on the changed copy and a final passing regression check. This short trial is separate from the overnight shift.

## Try a live module

Install and sign in to Tirion CLI 0.5.0 with GPT-6.3 Astra at medium effort. Set `OMEGA_MODEL_API_KEY` in the shell or a private `.env.local` using [.env.example](.env.example) and a [Meta Model API](https://dev.meta.ai/) key. Live commands may incur charges.

```sh
bun run nibbles trial --live
bun run nibbles trial --live --module isLeapYear --json
```

Each invocation takes one module in UTC and has a five-minute deadline. The default is `isWithinInterval`. The second command demonstrates a module where the existing tests caught every mutation in our trial. Use `--json` for a single result on stdout. Progress goes to stderr. A rejected or inconclusive proposal returns a nonzero exit code.

1. The verifier runs the original core tests first. A broken baseline stops the trial.
2. Omega's planner reads [fork SonarQube signals](https://sonarcloud.io/dashboard?id=tutankhAman_date-fns) from a stable analysis of the plan's fork revision. Missing metrics stay unknown. The investigator ranks Stryker survivors. Together they can make two Muse Ember 1.1 requests.
3. If a survivor exists, the engineer sends its source, tests and intended change to Tirion for one structured proposal. Tirion has no tools in this step. Nibbles renders and inspects the test-only diff in a disposable Git worktree.
4. The verifier repeats the original-code check, tests the exact mutation and runs the full core suite, plus TypeScript and lint on the proposed test. Test containers have no network, read-only inputs, a scratch area, two CPUs and 2 GiB of memory.
5. The publisher saves `events.jsonl` and a fingerprinted `study.json` under `.nibbles/runs/<run-id>/`. Only verified studies get a `test.patch`. A zero-survivor study records the scan without calling Tirion. Replay requires a verified finding.

Set `NIBBLES_HOME` to choose a private local data directory. The default is `.nibbles` in the checkout. Use a direct path without symlinks, commas, quotes or control characters. Let Nibbles create the directory or supply an empty directory you own with mode `0700`. Keep its cache, logs and live results private. The public example contains reviewed, sanitized evidence.

## Run an independent shift

Use the same live prerequisites as above. Start `bun run nibbles runner` in one terminal. It waits for a command or recovers an existing shift. In a second terminal using the same `NIBBLES_HOME`, run the following commands.

```sh
bun run nibbles health
bun run nibbles start --live --module isWithinInterval
bun run nibbles status
bun run nibbles history
```

Use `pause <id>`, `resume <id>` or `end <id>` after `bun run nibbles`. A pause takes effect at a safe boundary. It keeps the original deadline. End cancels work and preserves committed evidence. For script retries, reuse the same `--key` on an identical command. A second client can monitor the same shift. Closing the client leaves the controller running.

`bun run --silent nibbles export <id>` streams redacted JSONL to stdout. Status shows committed and reserved requests. Uncertain charges remain reserved and stop new paid work. A completed study may have zero findings. Inspect the verdict in `runs/<id>/<fingerprint>/study.json` under the private data directory.

[Reproduce a live crash and recovery](docs/recovery.md) or [configure an optional user service](deploy/runner.md). Keep the private data directory on a local disk. It contains authorization material. Never share the directory, the SQLite database or its backups.

### Rank more than one module

With the controller running, use `bun run nibbles start --live --plan deploy/local-plan.json` to prioritize two modules from SonarQube, recent source history and earlier survivors. This local example permits six billable model requests. See [shift limits, draft permissions and recovery](deploy/publishing.md) before changing the output.

For a draft shift, `bun run nibbles checks <id>` shows the recorded workflow and SonarQube evidence. Add `--refresh` for a separate observation of the latest revision. Only a matched, passing draft earns **Ready for review**. A local proof alone earns **Verified locally**.

### Backup and restore

Follow the [runner upgrade procedure](deploy/runner.md#upgrading-the-runner) before switching builds. Retain a restorable pre-upgrade backup for rollback. The current CLI and controller use protocol 4 and vault schema 16.

The runner takes a backup after each shift and before schema upgrades. To take one manually, stop the runner and run `bun run --silent nibbles backup --json`. Check the `restorable` field. Active work, pending worker cleanup and unresolved remote writes block restoration. A closed shift with an interrupted model call can be restored. The `heldModelRequests` count records those reservations. They remain charged against that shift’s limits and never replay. Check the provider’s actual usage before budgeting the next run. For uncertain GitHub writes, stop the runner and use `bun run nibbles reconcile <id>` in the original home before creating a fresh backup.

```sh
bun run nibbles restore /absolute/path/to/snapshot /absolute/path/to/new-home
```

Use a new absolute destination outside the current and archived homes. Its parent must already exist. Use a canonical path with no symlinks. Restore validates the schema, manifest and artifacts and leaves the runner stopped. Compare any more recent activity before switching to the restored home. Prepare its cache again. The recovery copy includes the evidence store, while exported files and tool caches remain in the original directory.

## Verify the workspace

Before a long run, [rehearse the workload and recovery path](deploy/rehearsal.md). The [measured local rehearsal](examples/rehearsal/README.md) includes original logs and an offline capacity calculation.

```sh
bun --version
bun install --frozen-lockfile
bun run format:check
bun run lint
bun run typecheck
bun test --coverage --coverage-reporter=lcov --coverage-reporter=text
bun run test:integration
bun run build
```

The offline tests exercise the actual Omega SDK with injected responses. They require no API keys. The built commands are `bun dist/nibbles.js` and `bun dist/handoff.js`. Keep the complete `dist` directory and installed workspace dependencies together. The CLI loads its runner and dashboard modules on demand.

## Check the live handoff

For a quick connectivity check, set the same Meta key and run only the two Omega agents.

```sh
bun run handoff --live
```

The planner chooses a date function. The investigator receives its name and suggests one boundary case. Look for the ordered stages, real timestamps and `result.ok`. The function and dates vary. This development check tests the local runtime and provider connection. Its suggestion still needs independent testing.

Each invocation permits two requests to Muse Ember 1.1 with minimal reasoning, at most 256 output tokens per request and a 15-second timeout per call. A failed or malformed response stops the handoff. If the command fails, check the Bun version, the opt-in flag and your local key before making another paid attempt. The standalone Omega CLI is optional. This workspace pins the 1.9.0 SDK.

## Checks and tools

[GitHub Actions](https://github.com/tutankhAman/nibbles/actions/workflows/checks.yml) tests and builds the checked-out revision. A separate job uses the repository's `SONAR_TOKEN` secret and LCOV to run [SonarQube Cloud](https://sonarcloud.io/dashboard?id=tutankhAman_nibbles) for main and same-repository pull requests. External forks receive no analysis token.

### Who built and ran it

- **Tirion** wrote the [initial workspace, guard and two-agent workflow](https://github.com/tutankhAman/nibbles/pull/2). It also supplied the [bounded retry helper and its tests](https://github.com/tutankhAman/nibbles/pull/9) and contributed the [hold decision and subset scheduling logic](https://github.com/tutankhAman/nibbles/pull/10). It uses GPT-6.3 Astra at medium effort through the Codex provider. During a shift, Tirion proposes regression tests and can propose bounded repairs for an approved draft.
- **Omega** runs the planner, investigator, engineer, verifier and publisher. The planner and investigator use Muse Ember 1.1 via the Meta Model API. Local checks use isolated workers. [SonarQube Cloud](https://sonarcloud.io/dashboard?id=tutankhAman_date-fns) contributes target signals and checks draft revisions.
- **Codex** also wrote and integrated code, including the dashboard, CLI, reliability fixes, regression tests and offline evidence verifier. Codex agents reviewed changes, ran tests, checked the evidence and prepared documentation and recordings. **Pstack** guided planning, testing and PR review.

Read the [problem](context/problem.md), [design](<context/architecture and technicalities.md>), [user journey](<context/ui-and-ux flow.md>) and [delivery plan](<context/implementation plan.md>) for the intended scope. See the [MIT license](LICENSE).
