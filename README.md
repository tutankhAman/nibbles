# Nibbles

Nibbles finds gaps in your test suite. It changes one expression in a disposable copy of your code. If the suite still passes, Nibbles tries to write a test that catches the change.

[![Nibbles morning report showing a verified boundary test that raised mutation detection from 95% to 100%](docs/dashboard/report.png)](docs/dashboard/README.md#check-the-result)

*One-minute trial on `isWithinInterval`. Checking one millisecond past the interval caught the only change the original tests missed. [Inspect the test](examples/interval/README.md).*

## Overnight results

On December 22, Nibbles ran unattended on date-fns for **6h 45m**. Across 1,234 studies, it caught **four additional mutations** with zero human interventions.

One change made `closestIndexTo` pick the second of two equally close dates. All 3,148 existing tests passed. [The new test](runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/findings/ecd8e45909fe504c44d21da5f128ce5efe363ee577d7f47da3a30b6a4a5815c2/test.patch) caught the tie-breaking error.

**The shift ended with status `failed`.** A missing Meta receipt stopped further model calls. Local checks continued until the deadline, when the controller couldn't confirm worker cleanup. A [later restart](docs/review.md#cleanup-after-closure) confirmed it.

[Morning report](runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/report.md) · [32,800 events](https://raw.githubusercontent.com/tutankhAman/nibbles/b34f3b513c572fb7f299d74519c73d78032dc2ad/runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/events.jsonl) · [Timing and gaps](runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/README.md) · [SonarQube Cloud](https://sonarcloud.io/dashboard?id=tutankhAman_nibbles)

## Setup

### Install

Use Git and Bun 1.5.0 on macOS or glibc Linux.

```sh
git clone https://github.com/tutankhAman/nibbles.git
cd nibbles
bun install --frozen-lockfile
bun run dashboard
```

The dashboard opens in your browser. If it doesn't, open the live controls link printed in the terminal and press Enter there for a pairing code. To explore recorded reports, open **Shifts**. No Docker or API keys are needed for these reports.

### Run your first trial

Install Node.js 22 or later and start Docker. Use **Settings** in the dashboard or run the terminal wizard from the checkout in a second terminal.

```sh
bun run nibbles doctor
bun run setup
```

1. **Connect a provider.** Enter your API key and exact model ID, then test the connection. The test may incur charges. One model can handle all roles.
2. **Choose a repository.** Enter a GitHub URL or the absolute path to a local Vitest or Jest project. Local runs use the latest commit and require no GitHub login.
3. **Verify the baseline.** Start the runner and pull the pinned Docker image when prompted. Nibbles runs the existing tests before changing anything.
4. **Start a 5-minute trial.** Review the budget and confirm that you can share the relevant source and tests with your provider. Open **Shifts** to inspect the report and download verified patches.

For an overnight run, choose **Night shift** and leave the computer awake, Docker active and the runner online for up to six hours. [Provider settings and troubleshooting](docs/dashboard/README.md#manage-models)

## How a test earns its patch

Omega coordinates five roles. In the overnight workflow, the planner uses SonarQube signals and the engineer asks Tirion for a test.

```mermaid
flowchart TD
    A["Planner sets the ranking focus"] --> B["Stryker tests mutations"]
    B --> C{"Did a mutation survive?"}
    C -->|No| D["Record the scan"]
    C -->|Yes| J["Investigator selects a survivor"]
    J --> E["Engineer asks Tirion for a test"]
    E --> F{"Passes on original code and fails on the mutation?"}
    F -->|No| G["Reject the proposal"]
    F -->|Yes| H{"Regression, type and lint checks pass?"}
    H -->|No| G
    H -->|Yes| I["Publisher saves a test-only patch"]
```

Patches stay local by default. An explicitly authorized shift can open a [draft on the date-fns fork](examples/draft/README.md). A maintainer decides what to merge.

## Crash recovery

In a [separate restart test](docs/recovery.md), the runner stopped mid-scan. It reused the completed checks and made only one planner request across both attempts.

```mermaid
flowchart TD
    A["Restart runner"] --> B["Load checkpoint"]
    B --> C{"Step committed?"}
    C -->|Yes| D["Reuse result"]
    C -->|No| E["Retry interrupted local scan"]
    D --> F["Continue shift"]
    E --> F
```

## Replay without API keys

Verify the overnight log offline after installing dependencies.

```sh
bun --no-env-file apps/cli/src/verify-run.ts runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0
```

Expect 32,800 events and `requiresReview: true`. [Trace the evidence](docs/review.md) or [replay a finding in Docker](docs/usage.md#replay-without-api-keys).

## Who built and ran it

- **Tirion** built the [initial workflow](https://github.com/tutankhAman/nibbles/pull/2), [retry helper](https://github.com/tutankhAman/nibbles/pull/9) and [scheduling logic](https://github.com/tutankhAman/nibbles/pull/10). It proposed tests during the overnight run.
- **Omega** coordinated the agents. The planner and investigator used Muse Ember 1.1 via Meta. **SonarQube** supplied ranking signals and checked code quality.
- **Codex** contributed the CLI, dashboard, reliability fixes, tests, evidence verifier, reviews and documentation. **Pstack** guided planning, testing and review.

[Architecture](docs/architecture.md) · [CLI guide](docs/usage.md) · [Development checks](docs/usage.md#verify-the-workspace) · [MIT license](LICENSE)
