# Follow a shift from the browser

Build once from the checkout root with Bun 1.5.0. Open a terminal on the same machine as the runner.

```sh
bun install --frozen-lockfile
bun run build
bun --no-env-file dist/nibbles.js dashboard
```

Open the address printed in the terminal. The default is `http://127.0.0.1:4318/`. Use `dashboard --port 0` for a free port. Choose **Explore sample report** to inspect a recorded finding without signing in, making model requests or starting a shift. Sample data stays separate from live results.

## Pair with the local runner

1. [Prepare the checkout and start the runner](../../README.md#run-an-independent-shift) in a separate terminal. Use the same private `NIBBLES_HOME` for both processes. Only the runner needs the model credentials.
2. Enter the terminal code in **Pair dashboard**. It works once for two minutes. Press Enter in the dashboard terminal to issue a fresh code after a reload. Keep codes out of links, screenshots and recordings.
3. If a shift is running, select **View live shift**. Otherwise choose **Connect repository** or open the repository menu to edit setup. Stopping the dashboard with Ctrl+C leaves the runner working.

![A completed two-function shift with six gaps, two verified tests and four remaining items](home.png)

## Choose the work

Confirm the account detected by GitHub CLI. The [mobile setup](mobile.png) uses the same four steps. Switch accounts in the terminal if necessary, then check again. The dashboard supports the pinned `tutankhAman/date-fns` fork and the original Vitest command. Expand **Test command** to inspect it.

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
