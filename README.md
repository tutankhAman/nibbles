# Nibbles

**3,148 tests passed. A one-character change still slipped through.**

Nibbles finds gaps in your test suite overnight. It makes small changes to a copy of your code and asks Tirion to write tests for the changes your suite misses. Omega coordinates the work and verifies each test.

[Morning report](runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/report.md) · [Run log](https://raw.githubusercontent.com/tutankhAman/nibbles/b34f3b513c572fb7f299d74519c73d78032dc2ad/runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/events.jsonl) · [Crash recovery](examples/restart/README.md) · [Draft PR](https://github.com/tutankhAman/date-fns/pull/1) · [SonarQube Cloud](https://sonarcloud.io/dashboard?id=tutankhAman_nibbles) · [Quick start](#setup)

## Overnight results

**date-fns · December 22, 2026 · 6h 45m unattended**

| Studies | Distinct tests verified | Additional mutations caught | Human interventions |
| ---: | ---: | ---: | ---: |
| 1,234 | 16 | 4 | 0 |

### What the suite missed

In `date-fns`, `closestIndexTo` breaks ties by returning the first index. Nibbles changed `<` to `<=` in a disposable copy. The second date won the tie, and every existing test still passed.

Tirion wrote [a regression test](runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/findings/ecd8e45909fe504c44d21da5f128ce5efe363ee577d7f47da3a30b6a4a5815c2/test.patch) with one assertion.

```ts
expect(closestIndexTo(10000, [9000, 11000])).toBe(0);
```

The new test passed twice on the original code and failed on the altered copy.

| `closestIndexTo` replay | Before | After |
| --- | ---: | ---: |
| Passing tests across date-fns | 3,148 | 3,149 |
| Mutations caught in this function | 18/20 | 19/20 |

[See all six checks](runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/replays/slot-0.txt) · [Trace the decision through Omega](docs/review.md#trace-one-decision-through-omega)

### Morning report

<img width="1451" height="866" alt="Nibbles morning report for the date-fns shift" src="https://github.com/user-attachments/assets/a47142cc-5943-498a-bd0a-c10c0f5bb8f0" />

> [!NOTE]
> **The spending safeguard stopped model calls.** After 3h 26m, a Meta request had no receipt. The controller kept the request reserved and blocked further model calls to avoid a possible duplicate charge. Omega continued local checks until the deadline.
>
> **Final status was `failed`.** The controller couldn’t confirm worker cleanup at the deadline. A [later restart](docs/review.md#cleanup-after-closure) confirmed cleanup. [View the timeline](runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/README.md)

## How a test earns its patch

Omega coordinates five roles. The planner uses SonarQube signals to prioritize modules. Stryker then checks which changes the existing tests miss.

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

## Recovery and publishing

These two trials ran separately from the overnight shift.

- **[Pull-the-plug test](examples/restart/README.md)**. We killed the controller mid-scan. Omega reused two completed checks and retried the interrupted scan. The planner ran once across both attempts.
- **[Draft PR on the date-fns fork](https://github.com/tutankhAman/date-fns/pull/1)**. A boundary test raised detection from 19/20 to 20/20 for `isWithinInterval`. [SonarQube passed on the exact PR commit](examples/draft/README.md).

## Setup

### Explore recorded reports

You need Git and Bun 1.5.0 on macOS or glibc Linux. Recorded reports work without Docker or API keys.

```sh
git clone https://github.com/tutankhAman/nibbles.git
cd nibbles
bun install --frozen-lockfile
bun run dashboard
```

Open **Shifts** in the dashboard to explore saved reports. If the browser doesn’t open automatically, follow the live controls link in the terminal and press Enter in the terminal for a pairing code.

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

## Replay without API keys

After installing dependencies, verify the overnight log offline or [reproduce the restart](docs/recovery.md).

```sh
bun --no-env-file apps/cli/src/verify-run.ts runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0
```

Expect 32,800 events and `requiresReview: true`. [Trace the evidence](docs/review.md) or [replay a finding in Docker](docs/usage.md#replay-without-api-keys).

## Who built and ran it

- **Tirion** built the [initial workflow](https://github.com/tutankhAman/nibbles/pull/2), [retry helper](https://github.com/tutankhAman/nibbles/pull/9) and [scheduling logic](https://github.com/tutankhAman/nibbles/pull/10). It also proposed tests during the overnight run.
- **Omega** coordinated the agents. The planner and investigator used Muse Ember 1.1 via Meta. **SonarQube** supplied ranking signals and [flagged an issue in the runner](examples/draft/README.md#how-a-sonarqube-finding-changed-nibbles) that the team fixed.
- **Codex** contributed the evidence verifier, reviews and documentation. **Pstack** guided planning, testing and review.

[Architecture](docs/architecture.md) · [CLI guide](docs/usage.md) · [Development checks](docs/usage.md#verify-the-workspace) · [MIT license](LICENSE)
