# Nibbles

Nibbles finds behavior the test suite would miss. Its Omega agents change one expression temporarily, ask Tirion for a regression test, then try the test on the original code and on the changed copy. A maintainer decides what to merge.

**[Open the local dashboard](docs/dashboard/README.md)** to explore a read-only report, set up the fork or follow a live shift. The browser and terminal share one runner and one event log.

**[Explore a real finding](examples/interval/README.md)** · Existing tests accepted a version of `isWithinInterval` that ignored the end date. A new test for one millisecond past the end detected that change. Trials and the example shift keep all output local. An explicitly approved draft shift can publish to [one controlled date-fns fork](https://github.com/tutankhAman/date-fns). Follow [a real draft through its checks](examples/draft/README.md).

## Replay without API keys

Use macOS or glibc Linux as a regular user, Git, Bun 1.5.0, Node 26.15.1 and a running local Docker daemon. Docker needs bind access to the data directory. Run these commands from the repository root.

```sh
bun install --frozen-lockfile
bun run nibbles prepare
bun run nibbles replay examples/interval/study.json
```

Preparation checks the pinned source and the [reviewed workflow update](deploy/publishing.md#which-revision-a-shift-uses) on the fork. It verifies allowlisted sources and lockfiles, pulls the pinned Node image and installs frozen dependencies with lifecycle scripts disabled. It needs network access and several GB of free disk space. Prepare on each host. Keep `study.json` byte-for-byte identical and remove group or world write access if needed. Re-run preparation if Docker evicts the image.

Replay is offline. A fresh Stryker scan must reproduce the original mutation identities and outcomes. Nibbles regenerates the test and reruns the [six checks](examples/interval/README.md). Expect one intentional assertion failure on the changed copy and a final passing regression check. This example is a short trial, separate from the qualifying unattended run.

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

[See a live crash and recovery](examples/recovery/README.md) or [configure an optional user service](deploy/runner.md). Keep the private data directory on a local disk. It contains authorization material. Never share the directory, the SQLite database or its backups.

### Rank more than one module

With the controller running, use `bun run nibbles start --live --plan deploy/local-plan.json` to prioritize two modules from SonarQube, recent source history and earlier survivors. This local example permits six billable model requests. See [shift limits, draft permissions and recovery](deploy/publishing.md) before changing the output.

For a draft shift, `bun run nibbles checks <id>` shows the recorded workflow and SonarQube evidence. Add `--refresh` for a separate observation of the latest revision. Only a matched, passing draft earns **Ready for review**. A local proof alone earns **Verified locally**.

### Backup and restore

Moving from the original fork base? Follow the [runner upgrade procedure](deploy/runner.md#upgrading-the-runner) first. Retain a restorable pre-upgrade backup for rollback. The new CLI and controller use protocol 3 and vault schema 14.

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

Tirion uses GPT-6.3 Astra at medium effort through the Codex provider. Omega runs the agents with Muse Ember 1.1. Codex assists with implementation, configuration, reviews, verification and fixes. Pstack guides the delivery process.

Read the [problem](context/problem.md), [design](<context/architecture and technicalities.md>), [user journey](<context/ui-and-ux flow.md>) and [delivery plan](<context/implementation plan.md>) for the intended scope. See the [MIT license](LICENSE).
