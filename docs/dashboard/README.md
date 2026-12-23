# Follow a shift from the browser

From the checkout root on macOS or Linux, run these commands in a terminal.

```sh
bun install --frozen-lockfile
bun run dashboard
```

The command builds the dashboard and opens a connected browser tab. The first launch opens setup. Returning users see their workspace. Connecting does not start a shift.

| Goal | Action |
| --- | --- |
| Browse recorded reports | Open [the local dashboard](http://127.0.0.1:4318/) without pairing, or select **Shifts** after pairing. |
| Connect manually | Open [the pairing page](http://127.0.0.1:4318/pair) and follow the steps below. |
| Skip automatic browser launch | Run `NIBBLES_NO_OPEN=1 bun run dashboard`. |
| Choose a browser on macOS | Run `NIBBLES_BROWSER=Safari bun run dashboard`. |
| Use a free port | Run `bun run dashboard --port 0` and use the address printed in the terminal. |

The default address `http://localhost:4318/` redirects to `http://127.0.0.1:4318/` so both use the same paired session.

## Archived shifts

The dashboard verifies the overnight, held-request and restart exports during the build. Each archive opens a read-only report with findings and a timeline. The dashboard reads the separate cleanup receipt without changing the original status, duration or runner database.

## Connect to the dashboard

1. Use the same private `NIBBLES_HOME` for the terminal, dashboard and runner. Pairing and setup work before the runner starts.
2. Use the automatically opened tab. If you are using an unpaired browser or automatic connection failed, open `/pair`. Press Enter in the dashboard terminal for a fresh **Pairing code**. Paste the line and select **Pair dashboard**. Each code works once for two minutes. Keep codes out of links, screenshots and recordings.
3. If a shift is running, select **View live shift**. Otherwise choose **Connect repository** or open the repository menu to edit setup. Stopping the dashboard with Ctrl+C leaves the runner working.

The launcher opens a private temporary HTML file. It submits a single-use ticket directly to the local dashboard. The ticket expires after two minutes and never appears in the URL. Reloads and new tabs in the same browser profile resume a valid session using an HttpOnly cookie and a separate origin-specific CSRF value in local storage. Both are required. On a fixed port, each paired browser profile reconnects after restarts using the same `NIBBLES_HOME`. The dashboard keeps only hashed browser credentials in a private file, remembers up to 32 profiles per port and renews trust for a year on return. Sign out to revoke the current profile. Clearing site data, switching profiles or changing ports requires a new connection. Temporary ports (`--port 0`) keep sessions in memory for at most 12 hours. Browsers that block storage may require pairing after a refresh. Your saved provider key stays in the OS keychain.

![A completed two-function shift with six gaps, two verified tests and four remaining items](home.png)

## Choose the work

First-time users enter setup after pairing. Reopen it through **Settings** or run `bun run setup`. Both interfaces share provider settings and the last repository. Returning to an unfinished verification requires a fresh checkout and checks. You can exit to the dashboard without launching.

1. **Environment** checks Git, Bun, Node.js, Docker, GitHub CLI, the selected provider and the runner. `bun run nibbles doctor` reports the same diagnostics. Download the pinned Docker image if necessary. Other system installations remain under your control.
2. **AI provider** accepts a provider, API key and exact model ID. Select **Save and test connection** to make a small, potentially billable JSON request. The model must return usable text and token counts. Start the local runner when ready. Starting it can resume unfinished work and model requests.
3. **Repository** accepts a GitHub URL, a recent repository, the suggested date-fns project or an absolute path to a local Git checkout. Local runs use committed HEAD. Commit changes before testing them. Custom GitHub projects use the default branch. Projects need a root package manifest with Vitest or Jest and compatible public npm dependencies. The install disables lifecycle scripts. Browser and example folders are excluded. The default includes all eligible test files. The dashboard can narrow the scope to one file.
4. **Verification** checks runner health, an offline Omega handoff, credentials for tested agent models (or the legacy Tirion CLI), baseline tests in Docker, GitHub write permission and public SonarQube analysis. The last two are optional and skipped for local repositories. Private repositories are excluded from public analysis lookups.
5. **First run** reviews the checkout, model assignments, baseline and budget. Select **Start 5-minute trial** or **Start 6-hour night shift** to authorize model use and open live progress. Checkout and verification are temporary. Refresh the checkout after expiry or settings changes.

### Manage models

Use **Settings → AI providers** or these commands. The list shows profile IDs. Leave out the ID for interactive selection.

```sh
bun run nibbles config
bun run nibbles providers
bun run nibbles providers add
bun run nibbles providers test
bun run nibbles providers use
bun run nibbles providers edit
bun run nibbles providers assign
bun run nibbles providers remove
bun run nibbles run
```

One default model covers planning, investigation, engineering and repair. **Agent configuration** can assign any tested profile to each role. To use two models from one vendor, add two profiles. Changing defaults affects future runs. A private checkpoint preserves the original assignments through restarts. End work using a credential before deleting or replacing it. Verification and publishing run locally.

| Preset | Optional environment source |
| --- | --- |
| OpenAI | `OPENAI_API_KEY` |
| Anthropic (Claude) | `ANTHROPIC_API_KEY` |
| Google Gemini | `GEMINI_API_KEY` |
| Meta | `OMEGA_MODEL_API_KEY` |
| OpenRouter | `OPENROUTER_API_KEY` |
| Groq | `GROQ_API_KEY` |
| Mistral | `MISTRAL_API_KEY` |
| Ollama | Local server on port 11434, optional key |
| Custom endpoint | Enter a key directly or choose no authentication |

Enter each provider key once. The dashboard and CLI reuse it from the OS keychain after restarts under the same OS account and `NIBBLES_HOME`. Changing the endpoint or authentication method requires a new credential. Each browser profile needs its own initial connection for live controls. If the keychain is unavailable, unlock it or use a preset environment variable. Leave the key field empty to use a preset variable on a new profile. Keep `.env.local` private. Start both processes with the same environment and restart the runner when idle after changing environment variables. With only the legacy Meta variable and no saved profiles, Nibbles keeps the original Meta and Tirion workflow.

Custom endpoints accept Chat Completions, OpenAI Responses or Anthropic Messages. Supply a base URL without the operation suffix, for example `https://gateway.example/v1` for Chat Completions. Choose bearer, `x-api-key` or no authentication. HTTPS is required except for loopback HTTP. Redirects are refused. An endpoint change requires a new credential when using authentication. Keep secrets out of model names, URLs and display names.

### Follow a repository run

The trial and night shift use the same Omega workflow. The trial allows three requests across all roles. The night shift allows six. A shift may finish early. Neither preset guarantees exhaustive mutation coverage.

1. The runner prepares dependencies and checks the selected baseline in Docker. Omega’s planner asks its model for a ranking focus. The scanner tests comparison changes in disposable offline containers.
2. Omega’s investigator selects from surviving changes with a matching test import. The selected models receive repository and mutation metadata. A surviving mutation means the existing tests still pass after the change. Some changes are equivalent for valid inputs.
3. For an eligible survivor, Omega requests a regression case from the engineer. **Only start a run if you can share the relevant source and tests with the assigned engineering and repair providers.** Oversized or credential-like context can prevent generation. Nibbles accepts only structured proposal data. Nibbles renders a test using an existing imported binding and JSON arguments.
4. The verifier requires one additional passing test on the original and a failure at that test’s assertion on the changed copy. A failed proposal can receive one repair if the remaining budget allows. The publisher exposes only verified snippets. Review and download them locally. No repository changes or pull requests are made.
5. Open **Omega workflow** for handoffs and checkpoints. Expand a **Model usage** row for the provider receipt. Missing counts suspend further model calls while local checks continue. Older reports retain their original evidence. They cannot supply missing receipts or new verification records.

You can close the browser or dashboard. Keep Docker running and the computer awake. On runner restart, an unfinished job with a valid checkpoint and time remaining rebuilds its baseline, restores Omega and skips recorded mutations. Time spent offline still counts. An interrupted provider request without a receipt is held. Choose **End shift** to stop the run permanently.

Reopen **Shifts** to view the report or select **Export report** after completion. From the project root, `bun --no-env-file dist/nibbles.js project-report <run-id>` reads the same saved JSON.

### Advanced date-fns agent presets

The agent presets use the prepared date-fns fork. Choose **Advanced date-fns agent presets** in the repository step to configure a model-backed shift. If necessary, start Docker, run `bun run nibbles prepare` and select **Recheck checkout**.

![Run setup with the pinned fork, trial scope and request limits](setup.png)

| Preset | Scope in UTC | Time limit | Model request limit | Token limit |
| --- | --- | --- | --- | --- |
| Trial | Either function, initially `isWithinInterval` | 5 minutes | 3 | 256,000 |
| Night shift | `isWithinInterval` and `differenceInDays` | 6 hours | 6 | 512,000 |

Both presets save local patches with a zero pull request limit. A shift ends as soon as the queue finishes or a limit stops it. These two short queues cannot establish six hours of work. Use the [CLI plan workflow](../usage.md#rank-more-than-one-module) for a larger screened queue or regional cases.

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
