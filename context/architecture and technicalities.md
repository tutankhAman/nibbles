# Nibbles · Architecture and technicalities

**Design status** · Proposed for the first production release on a single developer machine. The runtime experiments below are feasibility checks. The release criteria in [section 10](#10-release-criteria) still need to pass.

Nibbles finds changes to production code that an existing test suite would miss. It asks Tirion to write a test, proves that the test detects the change, then returns a local patch or a draft pull request on the developer’s fork. The developer decides what to merge.

**The governing rule** is simple. If Nibbles loses track of a result, it reconstructs the evidence or marks the item for review. It never treats an unknown result as a pass.

| Decision | Contract |
|---|---|
| Deployment | One local service, one SQLite writer, isolated workers. The CLI and dashboard share the same run. |
| Durability | A completed step has a committed result and recoverable evidence. Restart can repeat unfinished computation. |
| Publication | Only verified test changes may leave the workspace. Reconcile ambiguous GitHub writes before another attempt. |
| Autonomy | Each shift has a deadline, spending limits, allowed paths, target repository and output mode. Agents cannot expand them. |
| Trust | Every reported improvement links to a reproducible before-and-after test. Every reviewable PR has passing checks for its current revision. |

## 1. System layout

A user-level service owns each shift from start to finish. The browser and terminal can disconnect independently. A single service gives the two clients one place to start work, reserve budget and decide whether a result is current.

```mermaid
flowchart TB
    UI["React dashboard"] -->|Commands and queries| API
    CLI["Bun CLI"] -->|Commands and queries| API
    subgraph Host["Developer machine"]
        API["Elysia API on Bun"] --> Control["Shift controller"]
        Control --> Store["Single SQLite writer"]
        Store --> DB[("SQLite WAL")]
        DB --> Stream["Read model and event stream"]
        Control --> Omega["Omega workflow runner"]
        Omega -->|Await checkpoint commit| Control
        Pool -->|Attempt results| Control
        Omega -->|Bounded tasks| Pool["Worker supervisor"]
        Pool --> Tests["Isolated Stryker and Vitest jobs"]
        Pool --> Code["Restricted Tirion process"]
        Tests --> Files["Evidence and test patches"]
        Code --> Files
        Files -->|Verified references| Control
        Control -->|Committed intents| Publish["GitHub publisher"]
    end
    Stream -->|SSE| UI
    Stream -->|SSE| CLI
    Publish --> GH["Selected GitHub fork"]
    GH --> CI["GitHub Actions"]
    CI --> Sonar["SonarQube Cloud"]
    CI -->|Check results| Control
    Sonar -->|Issues and gate| Control
```

**Failure boundary.** A stalled test, model call or subprocess can be terminated independently. The controller keeps serving status while workers run. If the service dies, its supervisor restarts it and runs reconciliation before dispatching work. A Mac that is asleep or powered off cannot advance a shift. Local recovery depends on intact storage or a verified backup.

### Module ownership

| Proposed workspace | Owns |
|---|---|
| `apps/web` | Dashboard, guided setup, mutation explorer, report and accessible charts. Reads snapshots and events. |
| `apps/cli` | Terminal commands, text output, machine-readable JSON and links to the same shift in the browser. |
| `apps/runner` | Local service lifecycle, API, admission, cancellation, recovery, event delivery and publisher. |
| `packages/contracts` | Versioned request, event, evidence and agent output schemas. Both clients consume these types. |
| `packages/workflows` | Omega agent definitions, handoffs, bounded retry decisions and checkpoint adapter. |
| `packages/storage` | SQL migrations, transactions, work claims, event cursors, artifact references and backups. |
| `packages/adapters` | Git, container, Stryker, Vitest, Tirion, GitHub and SonarQube integrations. Each exposes typed results and explicit failure categories. |

The runner alone commits state and holds publication credentials. Each agent receives the minimum context and tools for its assignment. Module boundaries are TypeScript packages within one Bun workspace. The test and coding subprocesses are the main units of isolation.

On macOS, run the controller as a per-user LaunchAgent with restart throttling. Handle a normal shutdown by stopping claims, flushing evidence and leaving a restartable state. After repeated startup failures, stop the restart loop and surface the last error through the CLI. A user can restart the service manually after fixing the cause.

## 2. Technology stack

Pin exact dependencies in `bun.lock`, declare the Bun release in the workspace and record actual tool versions in every run. The versions below form the initial compatibility baseline.

| Layer | Selection | Use in Nibbles |
|---|---|---|
| Runtime and language | **Bun 1.5.0**, TypeScript 7, Bun workspaces | Runner, CLI, package management, native subprocesses and shared types. Use Bun lint and fmt. Run TypeScript checks in CI. |
| Web | React 19.3, React Compiler, Vite 8 with Rolldown | Client-rendered dashboard. The local service serves the production build on the same origin as the API. |
| UI | Tailwind CSS 4, CSS custom properties, semantic HTML, native dialogs and popovers | Hand-built controls. Light Radarix-inspired layout, DM Sans, Geist Mono, Lucide and original SVGs. CSS and Web Animations API for motion. |
| Visualization | Modular D3, SVG and Canvas | Use scales, shapes and arrays for timelines, mutation matrices and score comparisons. React owns SVG elements. Switch dense layers to Canvas when profiling warrants it. |
| Client data | TanStack Query and TanStack Virtual | Cache server snapshots and virtualize long event lists. Render the markup and accessibility affordances in-house. |
| API | Elysia, Eden, HTTP commands and Server-Sent Events (SSE) | Typed clients, command validation, ordered updates and reconnect support. Use Elysia schemas at the API boundary and Zod 4 for external payloads where necessary. |
| Storage | Native `bun:sqlite`, WAL, prepared statements, versioned SQL | One authoritative shift record, persistent work queue, operation journal and event history. Store large artifacts on disk. |
| Orchestration | Omega 1.9, `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory` | Durable workflows, specialist agents, handoffs and tool journal. Use the published Future AGI package scope. |
| Coding and quality | Tirion CLI, SonarQube Cloud, read-only SonarQube MCP tools and API | Tirion builds the project and writes generated tests. The controller retrieves independent gate results. |
| Mutation and test execution | StrykerJS 10.2, matching Vitest plugin, Vitest 5, fast-check 5 | Mutate the target’s source, measure test effectiveness and check selected properties. Use the target’s compatible test versions. |
| Nibbles tests | Bun Test, Playwright and GitHub Actions | Unit, integration, crash and browser tests. Publish LCOV to SonarQube through CI. |
| Repository and isolation | Git worktrees, resource-limited Docker, GitHub CLI and GitHub Actions | Disposable checkouts, constrained execution, controlled draft PRs and independent verification. |
| Operations | Structured JSON events, exportable JSONL, optional OpenTelemetry | Replay and diagnose runs locally. Telemetry export can fail without stopping work. |

### Compatibility policy

Bun 1.5.0 is the default. An isolated probe on Apple M4 passed Omega’s scripted crash-and-resume example and a Stryker 10.2.0 run with Vitest 5.0.1. Bun 1.4.4 failed to load the Vitest plugin. Omega documents Node.js 22.18+ as its runtime requirement. Keep a pinned Node 26 LTS worker available for incompatible tools. Choose the runtime per adapter during preflight, record it and rerun the baseline after any change. Never switch silently halfway through a comparison.

Use the target repository’s package manager and frozen lockfile inside its sandbox. Restrict the initial mutation pass to the Node-compatible Vitest project. Run required browser suites separately in CI. The [Vitest plugin](https://stryker-mutator.io/docs/stryker-js/vitest-runner/) documents its browser limitation. See also [Bun 1.5](https://bun.com/blog/release-notes/bun-v1.5.0) and [Omega installation requirements](https://github.com/future-agi/omega/blob/main/docs/public-docs/help/troubleshooting/install-and-build.md).

## 3. Shift lifecycle

### Entry and preflight

| Mode | Behavior |
|---|---|
| Sample | Read-only example, visibly labeled and isolated from live data. Excluded from evidence exports. |
| Trial | Five minutes by default, one module, local patches only. Exercise the baseline, mutation runner and checkpoint path. Report the actual outcome even if every mutation is caught. |
| Night shift | Six hours by default. Require a mapped SonarQube project. Offer local patches or draft PRs on the selected fork. Require outbound write access only for PR mode. |

Resolve the repository to a stable GitHub ID and a full base commit. Capture the branch, fork, allowed test paths, test command, image digest, lockfile digest, model, tool versions, timezone, random seed, cost and time limits. Store the normalized configuration and its digest on the shift. Later edits apply to a new shift.

Check free disk, database writes, container limits, credential scope, model access, Tirion’s noninteractive permissions and the target’s test configuration. Run a clean baseline before mutation. If it fails, retain the log and block that scope. A broken baseline cannot demonstrate a new regression.

### State transitions

```mermaid
stateDiagram-v2
    [*] --> Preparing
    Preparing --> Running: Preflight passes
    Preparing --> Failed: Required check fails
    Preparing --> Draining: Deadline or stop
    Running --> Pausing: Pause requested
    Pausing --> Paused: Work reaches a safe boundary
    Pausing --> Draining: Deadline or stop
    Paused --> Recovering: Resume requested
    Running --> Recovering: Runner restarted
    Recovering --> Running: Ownership and evidence verified
    Recovering --> Paused: User action required
    Running --> Draining: Finished, stopped or limit reached
    Paused --> Draining: End shift
    Recovering --> Draining: Deadline or stop
    Draining --> Completed: Scope complete
    Draining --> Partial: Unresolved or skipped work
    Draining --> Failed: No trustworthy outcome
    Completed --> [*]
    Partial --> [*]
    Failed --> [*]
```

Persist the requested action before acknowledging it. On restart, reconcile every nonterminal shift. Preserve a pause, finish a pending stop, restart incomplete preflight and continue draining without accepting new jobs. A disconnected browser changes only client connectivity. A completed shift can have zero findings.

If a stop or deadline occurs during preflight, persist the reason and enter Draining. Cancel the active check, terminate its process tree after the configured grace period, release its workspace and ignore late results. A restart must finish cleanup before any new work. Close as Partial with the untested scope listed if cleanup succeeds, or Failed if cleanup cannot be verified.

Stop dispatching work at the deadline. Allow a short, bounded drain for recording evidence and terminating workers. Count unresolved CI checks as pending. A later check can update a PR’s live status while the original report remains a timestamped snapshot.

## 4. How a finding becomes a verified test

Omega owns the handoff sequence. A deterministic check decides whether the next step is allowed. A model’s assertion of success carries no authority over publication.

| Stage | Inputs and decision | Durable output |
|---|---|---|
| **1 · Planner** | Rank in-scope functions by coverage gaps, SonarQube issues, complexity, recent changes and prior survivors. Record missing signals explicitly. | Ordered queue with a reason and estimated cost per target. |
| **2 · Investigator** | Run Stryker in bounded batches. Compare the original suite with temporary mutations. Separate surviving, killed, uncovered, timed-out and invalid mutations. | Source location, operator, replacement, affected tests, baseline and report digest. |
| **3 · Test engineer** | Group related survivors. Invoke Tirion on a clean copy with the API contract, examples and failure evidence. Require a narrowly scoped test-only patch. | Patch, rationale, tool outcome, model usage and attempt ID. |
| **4 · Verifier** | Apply the patch to a fresh checkout. Run the evidence checks below and reject weakened assertions, test skips, changed production files or configuration edits. | Reproducible results tied to the base, patch, environment and exact mutation. |
| **5 · Publisher** | Group compatible patches by module. Reverify the combined diff. Save locally or create a draft PR, then monitor CI and SonarQube. | Local artifact or PR URL, current head SHA, check references and review status. |

### Evidence required per claim

| Run | Expected observation |
|---|---|
| Original suite on clean code | Pass |
| Original suite on the temporary change | Pass. A survivor is a candidate gap. |
| New test on clean code | Pass repeatedly, including alongside the existing suite. |
| New test on the exact temporary change | Fail on the intended assertion. A timeout, import error or unrelated failure is inconclusive. |
| Combined test patch | Pass the regression suite on clean code. Recheck every claimed detection after combining patches. |
| Published revision | Required CI and the SonarQube quality gate both pass for the current revision before Nibbles shows **Ready for review**. |

If a change may be behaviorally equivalent or the intended behavior is ambiguous, mark it **Needs review**. When a documented invariant exists, use fast-check to explore additional inputs and retain its seed and smallest counterexample. Keep related mutations hidden from the generator for a separate generalization check. Report that result independently from the primary proof.

**Worked example.** In an isolated copy of the date-fns `isWithinInterval` suite, 13 tests caught 19 of 20 generated changes. Replacing the upper-bound comparison with `true` survived. A test rejecting a timestamp one millisecond past the end caught the last change. This result covers that function and fixture only. [Implementation](https://github.com/date-fns/date-fns/blob/main/pkgs/core/src/isWithinInterval/index.ts) · [Tests](https://github.com/date-fns/date-fns/blob/main/pkgs/core/src/isWithinInterval/test.ts)

Record before and after against the same mutation IDs. Display the raw counts and scope beside any percentage. Label Stryker’s native score separately from confirmed assertion failures. Count a given mutation once across retries and count distinct tests separately. A timeout never earns a verified-test badge.

## 5. Persistence and crash recovery

### One owner per write

Run one controller per local data directory under an exclusive OS lock. SQLite enforces one nonterminal shift per repository with a partial unique index. A start request carries an idempotency key and a configuration digest. Repeating an identical request returns the original shift. A conflicting start returns the active shift and explains the difference. Paused shifts retain their slot.

Use local storage with WAL, `synchronous=FULL`, foreign keys, a bounded busy timeout and short write transactions. Keep the synchronous SQLite writer off the HTTP event loop. Readers use indexed, paged snapshots. Never hold a transaction open during a model call, subprocess or network request. [SQLite WAL](https://www.sqlite.org/wal.html) · [SQLite pragmas](https://www.sqlite.org/pragma.html#pragma_synchronous)

| Record | Identity and purpose |
|---|---|
| `shifts` | Shift ID, repository ID, immutable configuration, base SHA, state, desired action, revision, absolute deadline and budget totals. |
| `jobs` and `attempts` | Unique shift, logical task and stage. Each claim creates an attempt with a monotonically increasing generation, lease expiry and heartbeat. |
| `checkpoints` | Workflow ID, workflow version, checkpoint sequence, serialized Omega state and input digest. Retain the previous known-good checkpoint. |
| `artifacts` and `findings` | Content digest, length, scope, relative path, mutation identity, patch and evidence references. |
| `operations` | Unique external action key, request digest, state, attempt, provider reference and result. Covers chargeable model calls, pushes and PR creation. |
| `events` | Ordered, immutable per-shift sequence, UTC timestamp, actor, job, attempt, kind and redacted payload. Index by shift and sequence. |
| `commands` | Unique client request key, payload digest and recorded response. Deduplicate retried UI and CLI commands. |

### Commit protocol

1. Claim a queued job and reserve its budget in one transaction. Pass the worker a scoped attempt directory, deadline and generation.
2. Write outputs to temporary files. Validate size and content, flush the files, rename on the same filesystem and sync the directory before referencing the artifacts.
3. In one writer transaction, check the claim generation and expected state, persist the result and evidence references, settle usage, append an event and enqueue the next eligible job. Reject a late worker’s result after its claim expires. Count any real provider charge separately.
4. Persist every Omega checkpoint through its awaited callback. A checkpoint can advance only past committed results. If it lags after a crash, replay the stored result for each completed logical job. Persist the Omega tool journal across restarts as well.
5. Deliver events after commit. Remove unreferenced temporary artifacts only after checking for active claims and retained evidence.

This protocol allows a worker to finish before its checkpoint is saved. The result ledger prevents the same completed task from running again. An incomplete mutation batch can repeat its unfinished work. Bound batch size to limit recovery cost. [Omega recovery](https://github.com/future-agi/omega/blob/main/docs/public-docs/how-to/workflows/resume-after-a-crash.md) · [Omega tool journal](https://docs.futureagi.com/docs/omega/orchestration/workflows-options/)

### Restart sequence

Acquire the lock → check schema and database integrity → load requested actions and deadlines → inspect worker ownership → reconcile pending external operations → validate evidence and the checkpoint version → requeue safe unfinished work → emit a recovery event.

- Use a new generation on reassignment. Stop an abandoned container only after confirming its Nibbles ownership labels. Quarantine a workspace with an unknown owner.
- Resume the pinned workflow version. When the current binary cannot read a checkpoint, pause for a compatible version or an explicitly tested migration.
- On integrity failure, stop writes and preserve the damaged store. Restore the latest validated backup into a separate directory, check all referenced files and reconcile external state before enabling publication.
- Take a consistent SQLite backup before migrations and after each shift. Include the referenced artifacts, manifest and workflow version. Test a restore independently. Backups on the same disk protect against some software failures. Surviving disk loss requires a separate backup location. [SQLite backup API](https://www.sqlite.org/backup.html)

## 6. Publishing safely

An external service and SQLite cannot share a transaction. Nibbles records an intent before every external write and checks remote state after an uncertain outcome. This protects against the most consequential failure window.

```mermaid
sequenceDiagram
    participant R as Runner
    participant D as SQLite
    participant G as GitHub
    R->>D: Commit intent, fork, branch, base and expected head
    R->>G: Create draft PR
    G--xR: Response lost after acceptance
    Note over R,D: Runner restarts with an unresolved intent
    R->>G: Look up head, base and operation marker across all states
    alt Matching PR exists
        G-->>R: PR number, state and revision
        R->>D: Attach existing PR and record result
    else Outcome remains uncertain
        R->>D: Hold publication for reconciliation
    end
```

- **Identity.** Derive the publication key from the target repository ID, base SHA and sorted finding identities. Keep a stable branch and marker across patch revisions. Record the expected commit before pushing. Only the publisher can perform these actions.
- **Reconciliation.** Look up the branch and PRs including closed and merged ones. Adopt a matching result. Respect an intentional closure. Stop on unexpected human commits or conflicting matches. Retry creation only after a definitive rejection or confirmed absence with no request still in flight. Ambiguity goes to manual review.
- **Verification.** Match GitHub check identities and the SonarQube analysis revision to the expected PR head. For CI on a synthetic merge commit, verify its parent and base mapping. Invalidate old results on any new commit or base drift. Rebase in an isolated checkout and rerun evidence checks before further publication.
- **Repair.** Route a relevant quality finding back to Tirion with a bounded repair budget. Recompute the proof and recheck the new revision. Keep the draft blocked when the result is pending, stale, missing or failed. Require the checks through branch protection. A human merges.
- **Local mode.** Write a test-only patch and proof bundle. Mark it **Verified locally**. Publishing later requires a fresh base and permission check.

Use the GitHub CLI for authenticated API calls. Run SonarQube analysis through GitHub Actions with LCOV for JavaScript and TypeScript coverage. Configure the submitted Nibbles project and the target fork separately. Keep the event gate unchanged on Nibbles’ main branch. The fork’s PR checks establish the quality of generated work. [GitHub PR API](https://docs.github.com/en/rest/pulls/pulls) · [SonarQube coverage](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/test-coverage/javascript-typescript-test-coverage) · [PR protection](https://docs.sonarsource.com/sonarqube-cloud/managing-your-projects/administering-your-projects/devops-platform-integration/github)

## 7. Client contract and isolation

### Dashboard and CLI

| Interface | Semantics |
|---|---|
| `POST /v1/shifts` | Validate the typed start request and idempotency key. Return the shift ID, state, revision and dashboard URL. |
| `GET /v1/shifts/{id}` | Read a consistent snapshot including counters, heartbeat, last checkpoint and event cursor. |
| `POST /v1/shifts/{id}/commands` | Accept pause, resume or end with a request key and expected revision. Return a conflict with current state if the client is stale. |
| `GET /v1/shifts/{id}/events` | Replay events after the snapshot cursor, then follow the live stream. Respect `Last-Event-ID` on reconnect. |
| `GET /v1/shifts/{id}/findings` | Page and filter by module, outcome and review state. Load diffs and large logs on demand. |
| `GET /v1/shifts/{id}/report` | Return a versioned report with evidence, PRs, unresolved work and runtime intervals. |

A snapshot includes the highest committed event sequence it reflects. Subscribe from that cursor, discard repeated sequence numbers and refetch on gaps or expired history. Bound the stream buffer for slow clients. A reconnect reads missing events from storage. The UI shows the last known heartbeat until the runner responds. A page refresh never starts a shift. [SSE reconnection](https://html.spec.whatwg.org/multipage/server-sent-events.html#the-last-event-id-header)

The CLI maps `nibbles start`, `status`, `logs --follow`, `pause`, `resume`, `end` and `report` to these contracts. Keep progress on stderr and structured output on stdout with `--json`. Errors carry a stable code, a retryable flag and a safe next action. Interactive prompts are limited to setup or an explicit operator command.

### Trust boundaries

- Bind the API to loopback for the local release. Serve the UI on the same origin. Use a short-lived bootstrap exchange and an authenticated, same-site, HttpOnly session. Validate host, origin and CSRF protection for browser writes. Keep CLI credentials in a permission-restricted local file or OS credential store. Keep secrets out of URLs.
- Treat repository content, issue text, model output and generated tests as untrusted input. The controller chooses commands and validates structured arguments. Agents receive a narrow allowlist. Disable target-supplied hooks, extensions and agent configurations.
- Use a Nibbles-owned clone with disposable worktrees. Mount a sanitized copy into a non-root container with bounded CPU, memory, processes and writable scratch space. Keep the Docker socket, host home, Git metadata, credentials and unrelated repositories outside it. Disable test network access. Prepare dependencies separately with a frozen lockfile and reviewed install scripts.
- Give the isolated Tirion process only the model access it needs. Use headless structured output, explicit tool permissions and fail-on-ask behavior. Scope network access to approved providers. Restrict SonarQube tools to reads. A missing sandbox or required permission blocks that task.
- Inspect the actual Git diff outside the sandbox. Reject symlink escapes, binary patches, unexpected renames, production edits, workflow changes, disabled tests and weakened assertions. Run generated code in unprivileged CI. Keep publishing rights and secrets in trusted jobs.
- Redact logs before storage, bound output size and escape untrusted text in the browser. Export only reviewed, sanitized artifacts. Keep local samples and secrets out of public run logs.

Implementation references include [Tirion scripting](https://www.tirioncode.com/docs/automation/), [SonarQube’s unattended integration guidance](https://github.com/tirioncode/tirion/discussions/4), [Docker execution controls](https://docs.docker.com/engine/containers/run/) and [GitHub Actions secure use](https://docs.github.com/en/actions/reference/security/secure-use).

## 8. Performance and failure policy

### Scheduling on the initial 10-core, 16 GB machine

Start with **two concurrent test workers, one Tirion request and one publisher** across all active shifts. Split the test budget between Stryker and Vitest so nested pools cannot multiply the worker count. Cap each test container initially at two CPUs and 2 GiB RAM. Adjust from measured throughput, memory pressure, event lag and timeout rates during rehearsal.

- Schedule small batches of related functions. Use per-test coverage to reduce work. Give each repository a fair share of capacity and reserve time for verification before accepting new investigations.
- Reuse incremental results only when the source, dependent code, tests, configuration, lockfile, runtime and sandbox match. Force a fresh run for final proof. Stryker documents cache limitations for changes outside mutated files and tests. [Incremental testing](https://stryker-mutator.io/docs/stryker-js/incremental/)
- Keep queues bounded. Coalesce dashboard updates into 100 ms batches, summarize older chart samples and virtualize logs. Persist important events individually. Support a tabular chart alternative.
- Reserve estimated maximum cost before each model call, including concurrent calls. Reconcile actual usage afterward. Keep uncertain charges reserved. If the provider cannot enforce or report a hard monetary limit, expose request and token caps and label cost as estimated.
- Record absolute deadlines in UTC and use monotonic time for live durations. Restart retains consumed limits. Finish early when the eligible queue is exhausted and report the actual duration.

### Initial operating limits

These are tuning defaults. Persist effective values in the run manifest.

| Failure | Automatic response | When to stop or ask for review |
|---|---|---|
| Worker stops responding | Heartbeat every 5 seconds. After 30 seconds of silence, inspect ownership, terminate the stale process and reclaim safe work. | Quarantine on ambiguous ownership. Keep worker heartbeats independent of long test calls. |
| Transient API error | For safe reads, allow two retries with exponential backoff and jitter. Honor provider retry times. | Open the circuit after repeated failures. Continue independent local work until a bounded probe succeeds. |
| Lost response to an external write | Reconcile using the operation key and remote state. | Hold the item while the result is uncertain. |
| Agent hangs or exceeds scope | Enforce a per-attempt timeout bounded by remaining shift time. Stop its process group and inspect the workspace. | Limit each finding to two repair attempts total. Reject out-of-scope patches. |
| Flaky test or inconsistent result | Repeat the clean and changed cases in fresh sandboxes with the recorded seed. | Quarantine on disagreement. Exclude it from verified counts. |
| Budget exhausted or cost unknown | Stop admitting chargeable work. Complete safe local checks within remaining limits. | Report spent, reserved and unknown amounts separately. |
| Disk pressure or write failure | Stop dispatch, preserve evidence and attempt a clean drain. Stop external writes immediately if intent persistence fails. | Resume after a storage check and reconciliation. Preserve unresolved operations for inspection. |
| Missing gate, expired token or provider outage | Show the failed dependency and last successful contact. Keep independent checks moving. | Leave affected PRs blocked. Emit a partial report at the deadline. |
| Host sleep or process loss | Detect heartbeat gaps, reconcile and resume eligible work within the original limits. | Record gaps and actual interventions. Never count unobserved time as verified activity. |

### Measurable targets

| Metric | Initial target | How to measure |
|---|---|---|
| Dashboard readiness | Under 1 s at p95 | Cold browser navigation to usable local Home with seeded history, runner already online |
| Event delivery | Under 250 ms at p95 | Committed event to visible update while two workers are busy |
| Initial JavaScript | Under 200 KiB gzip | Production entry plus eagerly loaded chunks. Load diff and dense chart tools on demand. |
| Interaction | Smooth at 60 Hz | Profile chart scrubbing and scrolling with a six-hour event log. Investigate frames over 16.7 ms. |
| Recovery | Under 10 s at p95 | Service start to restored local queue on healthy storage. Record provider reconciliation and detection delays separately. |
| Correctness | Zero duplicate PRs, zero lost committed steps, full evidence for every verified claim | Automated fault injection and a review of the operation ledger against GitHub |

The small M4 probe measured median wall times of 1.327 s on Bun 1.5.0 and 1.859 s on Node 26.13 across four runs each of a 20-mutation fixture. Measure the full workload again inside Docker. Track confirmed gaps per compute hour and verified improvements per model dollar alongside throughput.

## 9. Operations and evidence

Every event includes a shift ID, monotonic sequence, UTC time, source, stage, attempt and outcome. Record heartbeat, job and queue latency, worker memory, mutation outcomes, model usage, retries, checkpoint lag, pending operations and gate status. Derive counters from committed results so retries cannot inflate the report. Expose lightweight liveness and readiness endpoints. Readiness includes database writability and the state of required workers.

**Morning report.** Lead with verified changes, blocked decisions and links to the exact commit and CI checks. Show before-and-after counts, timeouts and exclusions, run duration, cost, interventions and recovery events. Link each claim to the diff, test output, mutation identifier and replay settings. Preserve the sanitized JSONL log, manifest and summary under `runs/<shift-id>/` for explicit export. Keep the live database, raw worker output and credentials outside the repository.

**Overnight rehearsal.** Run a five-minute local trial, a separate crash-and-restart exercise and a 30–45 minute load rehearsal. Estimate remaining eligible work from observed throughput and validate power, network, storage and model capacity. For the event, allow enough work and time for at least six consecutive unattended hours. Keep the recovery demonstration separate. Report real timestamps and breaks. [Night Shift rules](https://www.wemakedevs.org/hackathons/nightshift/rules)

## 10. Release criteria

A release candidate must pass these tests on the pinned stack. Keep real provider tests on a disposable fork with a bounded budget.

| Exercise | Required result |
|---|---|
| Start the same shift from CLI and browser concurrently | One active shift and one budget reservation. A different configuration produces a clear conflict. |
| Kill the runner before and after an artifact write, result commit and Omega checkpoint | No missing committed result. An unfinished task can retry. Completed tasks do not incur another model call. |
| Return a late result from a previous worker generation | The controller discards it. The current result and totals remain correct. |
| Drop the response after a push or successful PR creation | Recovery adopts the matching revision or PR. No duplicate branch, PR or overwrite of human changes. |
| Change the PR head while CI is pending | An older passing check cannot approve the replacement revision. |
| Simulate a rate limit, expired token, exhausted budget, unavailable sandbox and full disk | Each condition follows the failure policy. No unrecorded publication or unbounded retries. |
| Replay the date-fns boundary fixture and an equivalent or flaky mutation | The boundary test earns proof. An ambiguous case remains unverified. The production tree is unchanged. |
| Disconnect the UI, create more events, then reconnect both clients | Both clients converge on the same totals, timeline and command state without duplicate rows. |
| Restore a backup and test an incompatible checkpoint | Referenced artifacts validate. Incompatible state pauses safely. Remote writes wait for reconciliation. |
| Run a full overnight workload | Stable resource use, readable logs, independently verifiable results and an accurate report, including any gaps. |

### Delivery order

1. **Prove one finding.** Run one real module through Omega, Stryker, Tirion and the independent verifier. Save a local test patch and replayable evidence.
2. **Prove recovery.** Add persistent checkpoints, operation journal, worker fencing, restart tests and budget enforcement before enabling remote writes.
3. **Prove publication.** Exercise the disposable fork, GitHub Actions, SonarQube feedback and recovery after a lost response.
4. **Expose both clients.** Connect the CLI and custom dashboard to the same API, including trial, live activity, recovery and report views.
5. **Measure and release.** Tune concurrency from rehearsal data, test backup restoration, then run the unattended shift with a pinned build.
