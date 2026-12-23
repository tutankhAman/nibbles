# Follow a shift from the browser

Build once from the checkout root with Bun 1.5.0. Open a terminal on the same machine as the runner.

```sh
bun install --frozen-lockfile
bun run build
bun --no-env-file dist/nibbles.js dashboard
```

Open the address printed in the terminal. The default is `http://127.0.0.1:4318/`. Use `dashboard --port 0` for a free port. The dashboard opens the latest archived shift without a code. Select **Connect live runner** or open `/pair` for live controls. After pairing, **Shifts** lists archived and local work together.

### Archived shifts

The build verifies the overnight, held-request and restart exports and includes the two shorter recordings. Archived rows open read-only reports, findings and timelines. No archive is written into the runner database. The separate cleanup receipt annotates the overnight report without changing its original status or duration.

## Pair with the local runner

1. [Prepare the checkout and start the runner](../../README.md#run-an-independent-shift) in a separate terminal. Use the same private `NIBBLES_HOME` for both processes. Only the runner needs the model credentials.
2. Copy the **Pairing code** line from the dashboard terminal and paste it into **Pairing code**. Select **Pair dashboard**. It works once for two minutes. Press Enter in the dashboard terminal to issue a fresh code after a reload. Keep codes out of links, screenshots and recordings.
3. If a shift is running, select **View live shift**. Otherwise choose **Connect repository** or open the repository menu to edit setup. Stopping the dashboard with Ctrl+C leaves the runner working.

![A completed two-function shift with six gaps, two verified tests and four remaining items](home.png)

## Choose the work

Choose **Set up a run** to open the four steps.

1. **GitHub** confirms the account detected by GitHub CLI.
2. **Repository** accepts a GitHub repository URL, a recent repository from **My repositories**, or the suggested date-fns checkout. The default scope includes every eligible test file discovered across the repository. Choose one file to narrow the scope. Select **Trial** for up to five minutes and three model requests or **Night shift** for up to six hours and six requests. Projects need Vitest or Jest in the root package manifest. For custom projects, setup uses the default branch and npm registry dependencies with install scripts disabled. Browser and example folders are excluded.
3. **Checks** verifies local runner and Omega readiness, Tirion configuration, baseline tests in Docker, GitHub write permission and public SonarCloud analysis for the checked-out commit. The last two are optional for local testing. Private repository names stay out of public analysis lookups. The Omega check executes an offline workflow with a checkpoint. The Tirion check reads CLI authentication and configuration. Neither check spends a model request.
4. **Review** shows the checkout, scope and baseline results. Select **Start 5-minute trial** or **Start 6-hour night shift** to authorize model use. The dashboard opens the live run automatically. Before launch, the prepared checkout expires after 15 minutes of inactivity.

### Follow a repository run

The trial and night shift use the same Omega workflow. The trial allows three requests across both providers. The night shift allows six. A shift may finish early. Neither preset guarantees exhaustive mutation coverage.

1. The runner prepares dependencies and checks the selected baseline in Docker. Omega’s planner asks Muse Ember 1.1 for a ranking focus. The scanner tests comparison changes in disposable offline containers.
2. Omega’s investigator selects from surviving changes with a matching test import. Muse Ember receives repository and mutation metadata. A surviving mutation means the existing tests still pass after the change. Some changes are equivalent for valid inputs.
3. For an eligible survivor, Omega delegates a proposed regression case to Tirion. **Only start a run if you can share the relevant source and test files with Tirion and its configured provider.** Oversized or credential-like context can prevent generation. The CLI has tools disabled and returns structured data. Nibbles renders a test using an existing imported binding and JSON arguments.
4. The verifier requires one additional passing test on the original and a failure at that test’s assertion on the changed copy. A failed proposal can receive one repair if the remaining budget allows. The publisher exposes only verified snippets. Review and download them locally. No repository changes or pull requests are made.
5. Open **Omega workflow** for handoffs and checkpoints. Expand a **Model usage** row for the provider receipt. Missing counts suspend further model calls while local checks continue. Older reports retain their original evidence. They cannot supply missing receipts or new verification records.

You can close the browser or dashboard. Keep Docker running and the computer awake. On runner restart, an unfinished job with a valid checkpoint and time remaining rebuilds its baseline, restores Omega and skips recorded mutations. Time spent offline still counts. An interrupted provider request without a receipt is held. Choose **End shift** to stop the run permanently.

Reopen **Shifts** to view the report or select **Export report** after completion. From the project root, `bun --no-env-file dist/nibbles.js project-report <run-id>` reads the same saved JSON.

### Advanced date-fns agent presets

The agent presets use the prepared date-fns fork. Choose **Advanced date-fns agent presets** in Step 2 to configure a model-backed shift. If necessary, start Docker, run `bun run nibbles prepare` and select **Recheck checkout**.

![Run setup with the pinned fork, trial scope and request limits](setup.png)

| Preset | Scope in UTC | Time limit | Model request limit | Token limit |
| --- | --- | --- | --- | --- |
| Trial | Either function, initially `isWithinInterval` | 5 minutes | 3 | 256,000 |
| Night shift | `isWithinInterval` and `differenceInDays` | 6 hours | 6 | 512,000 |

Both presets save local patches with a zero pull request limit. A shift ends as soon as the queue finishes or a limit stops it. These two short queues cannot establish six hours of work. Use the [CLI plan workflow](../../README.md#rank-more-than-one-module) for a larger screened queue or regional cases.

**Checks** verifies the runner, model configuration, Tirion and baseline. A night shift also needs SonarQube data at the pinned fork revision. Open **Fix** for instructions and **Retry** after correcting a problem. **Save and exit** keeps the current choices in the private runner home.

Review the scope and limits, then confirm the launch in the dialog. Changing a setting requires a fresh check. Live requests can incur charges. Request and token limits do not establish a dollar price. If the connection drops during launch, check **Shifts** or run `status` before retrying.

## Check the result

Open **Shift details** for the full ID. Use **CLI** to copy a command for the selected shift. In a shell with `id` set to that ID, these reads follow the same work.

```sh
bun --no-env-file dist/nibbles.js logs "$id" --follow
bun --no-env-file dist/nibbles.js report "$id" --markdown
bun --no-env-file dist/nibbles.js export "$id" > "$id.jsonl"
```

Use **Export log** for the complete JSONL, including pages outside the visible timeline. **View report** shows the before and after results for the same mutations. **View findings** opens the exact assertion, original and changed-code tests, and downloadable patch. A local verification makes no claim about remote checks.

![A separate live trial that verified the one-millisecond boundary and improved detection from 19 of 20 to 20 of 20](report.png)

The runner keeps each original study under `runs/<id>/<fingerprint>/study.json` in its private home. [Replay the matching study](../../README.md#replay-without-api-keys) in Docker and compare the downloaded patch with the adjacent `test.patch`. Preserve these files and review exports before sharing.

### Read the result after a service failure

An optional [local CLI plan](../../deploy/publishing.md#if-a-model-receipt-goes-missing) can keep running the existing suite after it disables model requests. The report lists how many caught mutations and survivors were rechecked. An unconfirmed result needs review. A missing receipt holds the full allowance for that request. A failed fork read before billing leaves no new reservation.

The screenshot below comes from a separate Docker test with a deliberately missing receipt and both model services disabled. Omega completed 34 local studies. All 54 rechecks agreed with the initial scan, so the original detection score stayed at 89.68%. This test contributes no time to an unattended run.

![Test report showing one reserved request, 34 controls, 20 survivors and no unconfirmed rechecks](local-checks.png)

## Check the interface locally

With Playwright Chromium installed, use `bun run test:dashboard` for paired journeys and `bun run test:preview` for the offline interface. Set `NIBBLES_TEST_CHROME=chrome` to use an installed Chrome. Both suites run against local fixtures. They never launch paid work.

### Repository reports and backups

For repository runs, “verified” describes a comparison of two reports produced by the repository’s own test framework. Repository code and configuration can influence those reports. Review the downloaded test and reproduce it independently before relying on it.

The CLI backup and restore commands cover only the vault. Stop the runner and preserve the private `project-*` directories under `NIBBLES_HOME` separately. They contain repository reports, usage evidence, and, for unfinished work, source snapshots and checkpoints. Starting a runner with unfinished checkpoints can resume paid work.
