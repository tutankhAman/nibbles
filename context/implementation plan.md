# Nibbles · Implementation plan

Start with the [problem statement](problem.md). Use the [architecture](<architecture and technicalities.md>) for the runner, recovery, security and release criteria. Use the [UI and UX flow](<ui-and-ux flow.md>) for onboarding, the dashboard, accessible controls and the morning report. The sections below define the delivery order.

Build a local tool that finds a real gap in a test suite, asks Tirion for a regression test, verifies it independently and leaves a change for a developer to review. Start with a personal fork of `date-fns` and `pkgs/core/src/isWithinInterval`. Check a task off only when its evidence exists.

## Delivery sequence

Each row represents one implementation PR in Nibbles. Use the proposed title only if it accurately describes the final diff. A change to the target fork belongs to the running product and has its own review history.

| Phase | Proposed PR title | Evidence required before handoff |
|---|---|---|
| 0 | Set up the Bun workspace, Omega handoff and SonarQube CI | Clean install, Tirion build clip, handoff trace and real analysis |
| 1 | Find surviving mutations and verify Tirion-generated tests | Replayable patch and assertion evidence |
| 2 | Resume interrupted shifts without repeating completed work | Restart recording, ledger comparison and restore test |
| 3 | Publish verified test patches with GitHub and SonarQube checks | Fork PR and revision checks, or a replayable local patch with remote writes disabled |
| 4 | Add guided setup, shift monitoring and evidence review across web and CLI | Browser journeys, screenshots, terminal output and report |
| 5 | Add failure-injection tests and a release readiness report | Rehearsal results, measured resource limits and release manifest |
| 6 | Publish the unattended run log and verified mutation results | Sanitized real run bundle and validation summary |
| 7 | Document finding replay, crash recovery and submission evidence | Reproducible judge guide, demo and checked public links |

## Working agreement for every phase

1. **Start from the accepted base.** Fetch the latest `main`, check the prior PR's merge status and use a short-lived branch named for the work. Work in sequence. Keep the documentation PR separate from the eight implementation PRs. Start the next dependent phase after the preceding changes have landed and the main checks pass. Respect repository merge permissions and human review.
2. **Use Pstack and the required tools.** Use Pstack Architect for interface changes and Pstack TDD to express each behavior as a failing test before its implementation. Use Tirion as the primary coding tool for the project and for generated test edits. Run the agent handoffs on Omega. Keep SonarQube Cloud connected to the real project throughout. Use Codex for coordination, review and verification, and disclose its role alongside the other tools.
3. **Commit each independent change as soon as it passes.** Work through one small behavior at a time. Start with the regression test, implement the change, run the focused suite, inspect the staged diff and commit the behavior with its tests. Split independent contracts, migrations, fixes, UI slices and documentation into their own commits. Keep each commit buildable and independently reversible. Stage explicit paths or hunks, run `git diff --cached --check`, inspect `git diff --cached` and use an imperative subject that describes the change. Avoid unrelated edits, bulk staging, history rewrites and bypassed hooks.
4. **Verify the whole phase.** Run the shared checks and the phase-specific tests below. Record the tested SHA, actual commands, results, skipped checks with reasons and evidence paths. Before pushing, review the complete diff against the base for secrets, accidental artifacts and scope drift. Keep fixtures out of real run exports.
5. **Open one PR per completed phase.** Use a short title describing the actual change. Omit phase numbers, phase labels and the word “Codex” from titles. In the body include the outcome, atomic commit sequence, tests, relevant sponsor evidence, screenshots for UI changes, remaining risks and rollback steps. Never open placeholder PRs for future work.
6. **Run Pstack Babysit immediately after opening and after every push.** Track the latest head SHA, mergeability, checks, reviews and unresolved threads. Handle conflicts with Pstack Fix Merge Conflicts, inspect failing logs with Pstack Fix CI, and triage feedback with Pstack Get PR Comments. Fix causes with focused regression tests and new atomic commits. Recheck the replacement head. Never weaken a test, disable a check or alter the SonarQube gate to obtain a pass.
7. **Close the review loop.** Keep watching until the current revision passes all applicable checks, review threads are resolved and the branch merges cleanly. Distinguish pending, cancelled, skipped, failing and unconfigured checks. Report a missing expected check as a blocker. After three unsuccessful fix cycles or a decision requiring the owner, record the blocker, failed check, attempted fixes and next action. Keep the phase open and resume Babysit after resolution. A green PR still requires the repository's normal merge process.
8. **Record the handoff.** Return the PR link, commit SHAs, check results, review disposition and evidence. Verify main after the approved merge. For evidence-only phases, split the sanitized inputs, derived report and judge documentation into independently reviewable commits wherever each stands on its own.

### Shared test policy

- On every applicable PR, verify a frozen install, formatting, lint, TypeScript, unit tests with coverage, integration tests, production build and the unchanged SonarQube quality gate. In the first implementation PR, add repeatable scripts and matching CI jobs. Run tests in a clean checkout and retain failure logs.
- Use Bun Test for Nibbles, the repository’s compatible Vitest project for target tests, Stryker for mutations and Playwright for user journeys. Pin test inputs, timestamps, seeds and environments for reproducible automated checks. Verify real integrations separately on the controlled fork with a bounded budget.
- Include a positive case, a failure case and a retry or restart case for each stateful change. For documentation-only changes check rendered Markdown, relative paths, link access, commands, diagrams and accidental secrets. In evidence PRs validate schemas, event ordering, artifact references and report arithmetic.
- Include a test record in every PR. A skipped test needs a reason, scope and replacement evidence. Any unverified eligibility requirement blocks submission.

**Critical path** · Tool access → real mutation and test → durable recovery → real quality checks → rehearsal → unattended run → public evidence. Capture short development clips and save issue links as each phase passes. Several moments, especially Tirion writing the first implementation, are difficult to recover later.

## What the judges should be able to verify

The [official scorecard](https://www.wemakedevs.org/hackathons/nightshift#judging) assigns 70 points to sponsor use and integration. Integration also decides ties. The highest-value demo follows one finding from the planner’s input through the final check, using the same identifiers throughout.

| Criterion | Points | Implementation priority | Proof a judge can open |
|---|---:|---|---|
| Tirion and SonarQube | 25 | Use Tirion as the primary builder. Capture a real SonarQube finding, its fix and the new analysis. | Development clip, linked diff, issue history and passing Nibbles main gate |
| Omega | 25 | Give agents distinct tools and outputs. Persist handoffs, checkpoints and external operations. | Ordered unattended run log, real restart clip and repeatable kill-and-resume instructions |
| Integration | 20 | Read SonarQube signals, delegate proposed edits to Tirion, independently verify and feed failures back. | One trace linking planning reason, Tirion output, test evidence, PR commit, CI and gate |
| Real-world usefulness and trust | 20 | Limit writes to tests, contain execution and explain every acceptance or rejection. | Reproducible finding, blocked-case evidence, spending and runtime summary |
| Demo | 10 | Show the product, build process, restart, actual run and review decision in under three minutes. | Working video link with readable timestamps and captions |
| Morning report | Separate bonus | Lead with decisions, failures and next actions. | Report from the qualifying run, opened in the demo |

**Two repositories, two responsibilities.** [Nibbles](https://github.com/tutankhAman/nibbles) contains the original application, its tests, public instructions and sanitized evidence. Its own main branch must pass the unchanged event gate. The fork supplies the workload and receives draft PRs. Its gate verifies generated changes. Keep the two project keys, base commits and analysis URLs distinct.

---

## Phase 0 · Establish the build and evidence trail

**Inputs** · The agreed architecture, the Radarix-inspired UI flow, a personal development machine and a public repository.

- [ ] Confirm every member is registered and belongs to one team. Verify project creation dates, repository visibility and the submission form. Use only personal or authorized open-source material.
- [ ] Pin Bun 1.5.0 in the workspace and CI. Keep Node 26 LTS available for incompatible adapters. The inspected Mac has Bun 1.4.4, which failed the earlier Stryker plugin probe. Check the effective runtime inside the worker as well as the shell.
- [ ] Install or locate Tirion and connect its model. Configure Omega’s provider independently. Test a harmless headless Tirion task with structured output, approved access and a bounded timeout. Verify model availability, actual billing mode and limits before scheduling anything.
- [ ] Start recording **before** Tirion creates the first working feature. Use Tirion to plan and implement the workspace, then save the real task, diff, test result and commit reference. Disclose Codex and any other assistants with their roles in the README.
- [ ] Create Bun workspaces for `apps/runner`, `apps/cli`, `apps/web` and shared `contracts`, `workflows`, `storage`, `adapters`. Lock TypeScript 7 and the agreed dependency versions. Install Omega 1.9 from the published `@future-agi` scope. Run an actual two-step Omega handoff.
- [ ] Add the chosen open-source license, prerequisites, setup instructions, redacted environment template and ignore rules for secrets, databases, sandboxes and raw transcripts. Review the first commit for credentials.
- [ ] Import Nibbles into SonarQube Cloud. Configure GitHub Actions for frozen install, lint, format check, type check, Bun Test, LCOV, production build and CI-based SonarQube analysis. Verify the reported branch and revision. Keep the event gate intact.
- [ ] Prepare the controlled date-fns fork, choose an immutable base SHA and confirm that fork CI and SonarQube can analyze PRs against its default branch. Verify Docker execution, available disk and the correct test project.

**Exit test** · From a clean checkout, a documented command runs the scaffold tests and an Omega handoff. The first real analysis is visible. The developer can see which model, repository and branch a shift would use. Keep the Tirion clip and analysis URL.

**If blocked** · Resolve credentials, runtime incompatibility or missing SonarQube access immediately. Continue local proof work while provider enrollment completes. Keep remote publishing disabled until the fork passes preflight.

### Acceptance tests

Install from scratch with the lockfile and confirm the worker's actual runtime. Run the Omega handoff with a real provider. Verify missing credentials, a rejected permission and a failing baseline each produce a specific error without follow-up writes. Test the configuration with a local redaction fixture. Confirm CI publishes nonempty LCOV and that the analysis matches the PR revision. After merge, verify the Nibbles main gate.

### Deliverables and PR handoff

- [ ] Licensed workspace, pinned dependencies, environment example, CI workflow and setup guide.
- [ ] Tirion development recording, successful Omega handoff trace and SonarQube analysis link.
- [ ] Open the Nibbles PR with its actual outcome in the title, attach test evidence and use Pstack Babysit until all checks pass and review threads are resolved. Record the final head and merged main results.

**Suggested atomic commit order** · Workspace and lockfile → configuration checks with tests → handoff with tests → CI and coverage → setup guide.

## Phase 1 · Deliver one defensible finding

**Depends on** · The local toolchain and permitted target from phase 0. Build this path before designing the rest of the dashboard.

### 1A · Define the contracts and sandbox

- [ ] Define versioned schemas for shift configuration, target revision, mutation, finding, patch, proof, operation and event. Give every handoff a shift ID, logical job ID, attempt, input digest and typed outcome.
- [ ] Create a disposable worktree from a Nibbles-owned clone. Run a sanitized copy in a bounded, non-root Docker container with frozen dependencies, a writable scratch directory and no test network or host credentials.
- [ ] Pin the command, timezone, seed, image digest, lockfile and tool versions. Verify the clean baseline. Block a broken scope before any mutation or model call. Preserve the failure reason for onboarding.

### 1B · Implement the Omega workflow

| Role | First implementation | Handoff |
|---|---|---|
| Planner | Select one module. Record real SonarQube coverage or issue data when available, plus the reason for selection. | Target, priority, relevant contract and limits |
| Investigator | Run StrykerJS 10.2 with its matching Vitest plugin against the compatible Vitest 5 project. Parse JSON results by mutation identity. | Reproducible survivors with source span, operator, replacement and existing test results |
| Test engineer | Give Tirion the intended behavior, existing tests and survivor evidence. Permit edits only to approved tests. | Patch, explanation, structured outcome, cost and attempt reference |
| Verifier | Independently apply the patch to a clean checkout and run the proof matrix. Inspect the actual diff. | Verified, rejected or inconclusive with linked evidence |
| Publisher | Initially save a local patch, summary and replay metadata. Enable GitHub writes only after phase 3 safeguards pass. | Local result ID, later a branch, PR and check references |

### 1C · Prove the claim

Use the isolated boundary experiment as a starting hypothesis. The earlier probe caught 19 of 20 mutations with 13 tests. A new test one millisecond beyond the upper bound caught the survivor. Rerun against the pinned fork. If the full suite already catches that mutation, record the result and select another real survivor. Never weaken the suite to reproduce the earlier numbers.

| Check | Expected result |
|---|---|
| Existing tests on the original | Pass |
| Existing tests on the exact mutation | Pass |
| Proposed test on the original | Pass on repeat |
| Proposed test on the same mutation | Fail at the intended assertion |
| Combined patch on the original | Required regression tests pass and production files remain unchanged |

- [ ] Reject skips, weakened assertions, out-of-scope edits, unexpected renames and configuration changes. Quarantine timeouts, unrelated failures, flaky cases and potentially equivalent mutations.
- [ ] Save a replay recipe that reconstructs a finding from the base, mutation, patch and frozen environment without calling a model or touching GitHub. Keep the temporary mutation out of the proposed diff.
- [ ] For the strongest verified finding, add a second check if the core proof is complete. With fast-check, generate ordered finite timestamps within the supported date range. Verify that the end is included and one millisecond later is excluded. Save the seed and smallest counterexample. Evaluate the new test against a related mutation hidden from Tirion, recording whether the original suite already caught it. Report this result separately so a prior detection earns no extra credit.
- [ ] Add a CLI path for a five-minute, one-module trial with local output. A zero-gap run ends honestly and displays what was tested.

**Exit test** · A clean replay reproduces one genuine accepted finding. A deliberately ineffective test in the automated test suite is rejected. The same mutation ID appears in all four proof results. Save the sanitized evidence and a short screen capture.

### Acceptance tests

Run the proof matrix above and replay it from an empty workspace. Assert an ineffective patch fails verification. Reject a test that fails for the wrong reason, a source edit and a skipped assertion. Include flaky, equivalent, uncovered, invalid and zero-survivor cases. Verify no outbound writes, leaked credentials or changes to the target checkout. Reconcile totals by distinct mutation ID.

### Deliverables and PR handoff

- [ ] Runnable local trial, typed handoff contracts, isolated mutation runner and verifier.
- [ ] Real test-only patch, reproducible proof bundle, rejected-case test and sanitized trace.
- [ ] Open the Nibbles PR with its actual outcome in the title, attach test evidence and use Pstack Babysit until all checks pass and review threads are resolved. Record the final head and merged main results.

**Suggested atomic commit order** · Contracts and fixtures → sandbox and baseline → mutation parser → Tirion worker → verifier → trial and replay.

## Phase 2 · Make interruption safe

**Depends on** · Stable job contracts and the local proof path. Use the recovery design in [architecture and technicalities](<architecture and technicalities.md>).

- [ ] Implement one controller per data directory, one SQLite writer and indexed read snapshots. Enable WAL, full synchronization and foreign keys. Add transactional migrations, a backup before migration and a restore test.
- [ ] Enforce one active shift per repository. Deduplicate starts by request key and configuration digest. Introduce attempt leases, heartbeats and monotonically increasing generations. Reject late results from expired claims.
- [ ] Persist desired actions and deadlines. Implement preparing, running, pausing, paused, recovering, draining and terminal outcomes. Preserve a pending pause or stop across a restart.
- [ ] Flush and validate each artifact before committing its reference. Atomically store the result, usage, event and next job. Save Omega checkpoints through an awaited callback. Restore committed results when a checkpoint lags.
- [ ] Enable Omega’s durable tool journal. Record intent before chargeable or external actions. Keep uncertain spend reserved, reconcile ambiguous operations and bound each repair path to two retries.
- [ ] Enforce deadlines, per-shift PR limits and atomic spend reservations before dispatch. Use request and token caps when monetary charges are estimates. Start with 5-second worker heartbeats and investigate silence after 30 seconds. Bound queue depth, back off on safe reads and drain at the deadline without extending the budget on restart.
- [ ] Run the controller independently of the clients. Add a restart-throttled user service, readiness and liveness checks, and a manual restart path for judges. Prevent competing supervisors during the recovery demonstration.
- [ ] Export redacted JSONL events with UTC timestamps, increasing sequence, shift, job, agent, outcome, attempt and checkpoint. Record user interventions and gaps separately from passive observation.

**Exit test** · Kill the runner during a real in-flight job after an earlier job has committed. Restart against the same state. Verify that the shift ID and finished evidence survive, unfinished work resumes, completed model calls are never reissued and the result count stays stable. Repeat around artifact and checkpoint boundaries. Test a corrupted checkpoint and a stale worker. Save the before-and-after trace.

**Judge reproduction path** · Document prerequisites, a small bounded real workload, how to identify the runner process, a reliable point to terminate it, the restart command and the exact counter or event that proves completed work was skipped. Verify those instructions from a fresh checkout.

### Acceptance tests

Race two clients starting the same repository. Expect one shift and one cost reservation. Kill the process before and after artifact flush, result commit and checkpoint save. Restore the prior checkpoint and verify completed jobs are reused. Stop or expire the shift during a slow preflight. Race the stop with a late success and restart mid-cleanup. Verify the child exits, the workspace is released and no agent jobs start. Test stale lease results, a second restart, stop during pause, corrupted storage and backup recovery. Check that an unknown billing result holds its reservation.

### Deliverables and PR handoff

- [ ] Durable shift controller, migrations, backup and restore path, tool journal and restartable service.
- [ ] Automated fault suite, pre-crash and post-restart ledger comparison, real recovery clip and judge instructions.
- [ ] Open the Nibbles PR with its actual outcome in the title, attach test evidence and use Pstack Babysit until all checks pass and review threads are resolved. Record the final head and merged main results.

**Suggested atomic commit order** · Schema and migrations → exclusive claims → atomic evidence writes → checkpoint adapter → operation journal → recovery tests and runbook.

## Phase 3 · Connect SonarQube, Tirion and GitHub

**Depends on** · Durable operations and read access to the target analysis. Require fork write access only for publication. This phase carries the tie-breaker.

1. **Choose work from real signals.** Read the target’s SonarQube issues, complexity and coverage through read-only MCP tools or the API. Combine with recent changes and prior survivors. Record which signals changed the ranking. Treat missing coverage as unknown.
2. **Run the specialist agents.** Send bounded tasks to Tirion through Omega. Reuse a verified test only when its inputs still match. Group compatible tests by module and rerun the combined regression proof.
3. **Publish safely.** Persist a stable publication key, fork, base, deterministic branch and expected commit. Use the authenticated GitHub CLI to push the clean test-only commit and create a draft PR on the chosen fork. Make the PR body link to the proof. Keep merging human-controlled.
4. **Evaluate the right revision.** Resolve required GitHub checks and SonarQube analysis for the current head, including the merge-parent mapping when applicable. Configure branch protection. Pending, missing, stale and failed revisions remain blocked.
5. **Repair or escalate.** Feed genuine findings to Tirion, record the change and rerun verification and analysis. Keep unrelated or persistent issues in **Needs review**. Save a real issue-to-fix example from Nibbles development even if the overnight PR passes the first time.
6. **Reconcile writes.** On a lost response, look up the branch, operation marker and PR across open, closed and merged states. Adopt a match. Respect closures and human commits. Hold ambiguous outcomes for review.

**Publication exit test** · With publishing enabled, open one real draft on the controlled fork. Verify the same commit across diff, test proof, CI and SonarQube. In a disposable test, drop a successful PR response and confirm recovery finds exactly one PR. Advance the head and prove the earlier green check cannot unlock it. Test repair routing with controlled fixtures, clearly separate from submission footage.

**Local exit test** · If fork publishing is unavailable, disable the remote publisher. Apply an exported test-only patch to a fresh checkout of the pinned base and replay the proof. Verify zero remote writes, no PR link and the label **Verified locally**. Preserve real SonarQube planning and feedback and the Nibbles main gate. Keep publication disabled until the publication exit test passes. Name the local delivery PR “Export verified test patches and prioritize work with SonarQube”.

### Acceptance tests

Test revision changes during CI, expired credentials, missing analysis, rate limits and exhausted retry budgets. Verify dependency failures block review without invoking Tirion or consuming a repair attempt. Simulate a successful remote write with a dropped response. Confirm the next attempt adopts the existing PR. Test closed PRs and unexpected human commits. When publication is enabled, verify a real fork PR through the live services and rerun checks after an edit. In local mode, assert that retries and restarts cannot enable publishing.

### Deliverables and PR handoff

- [ ] SonarQube-informed planner, bounded repair path, quality results, trace of a real finding and fix, plus a duplicate-publication regression test.
- [ ] For publication, attach the draft PR, commit and revision-specific checks. For local delivery, attach the patch, base SHA, replay log and proof of zero remote writes. Document why publication is unavailable.
- [ ] Open the Nibbles PR with its actual outcome in the title, attach test evidence and use Pstack Babysit until all checks pass and review threads are resolved. Record the final head and merged main results.

**Suggested atomic commit order** · SonarQube reader → risk ranking → publication journal → fork publisher → check matching → repair logic and integration evidence.

## Phase 4 · Ship the two client journeys

**Depends on** · The runner contract from phase 2. Client work can start against recorded development fixtures while phase 3 finishes. Replace fixtures with the live API before rehearsal. Keep the sample workspace isolated.

### 4A · Shared API and CLI

- [ ] Serve the same-origin dashboard through Elysia on loopback. Use Eden types, authenticated local sessions, origin and CSRF checks, scoped CLI credentials and redacted errors. Validate external payloads at the adapter boundary.
- [ ] Implement launch, snapshot, pause, resume, end, events, findings and report endpoints. Supply repository selection, setup checks, sanitized settings and draft persistence for onboarding. Return a revision and event cursor with each snapshot.
- [ ] Support `nibbles start`, `status`, `logs --follow`, `pause`, `resume`, `end` and `report`. Add `--json`, a dashboard link and a local replay command. Keep stdout machine-readable and human progress on stderr.
- [ ] Stream committed events over SSE. Replay from the last cursor, discard duplicates, resync after gaps and bound slow-client buffers. Verify that two simultaneous starts produce a single run and budget reservation.

### 4B · Radarix-inspired browser experience

Implement the [companion UI flow](<ui-and-ux flow.md>) using React 19.3, React Compiler, Vite 8, Tailwind 4, custom controls, modular D3, TanStack Query and TanStack Virtual. Use the light canvas, DM Sans, rounded white panels, dawn gradient, lime selection and original hamster mark. Keep the dominant action visible above the fold.

| Screen | Build | Verify |
|---|---|---|
| First Home | Detect CLI-created work first. Otherwise offer **Connect repository** and **Explore sample report**. | Sample requires no sign-in, spend or export. Exit restores the prior real view or draft. |
| Setup | Four-step rail for GitHub, Repository, Checks and Review. Show account, fork, base, test command, permissions, budget and output mode. Include Fix, Retry, Back, Edit and Save and exit. | Refresh preserves nonsecret fields. Trial works without PR access or SonarQube. Full shifts check the mapped project. |
| Home and launch | Five destinations, repository picker and CLI shortcut. Use a state-dependent banner, four clickable metrics, activity, recent shifts and attention queue. Prefill a compact launch sheet with scope, duration, cost and destination. | Exactly one primary action per state. Unknown values display “—”. Measured zero remains zero. |
| Shifts | Timeline grouped by function and agent, elapsed time, heartbeat, last checkpoint, cost, worker state and expandable logs. Support pause, resume and confirmed end. | Browser disconnect shows stale status without stopping work. Reconnect preserves the scroll position and run ID. |
| Findings | Filtered list, test-only diff, original and changed runs, intended failure, retry history, commit checks and a link to replay. | Opening a metric preserves its filter. Back restores the list. Every verified claim can be inspected. |
| Reports | Show actionable PRs or local patches first, blockers next, then costs, runtime, recoveries, exclusions and logs. Distinguish pending and partial results. | The report stays accessible after another shift starts. A late gate update leaves the original report snapshot intact. |
| Settings | Provider readiness, repository defaults, limits and safe reauthentication. | Settings edits affect future shifts. Secrets stay out of browser persistence, copied commands and logs. |

### 4C · Make the morning report worth opening

- [ ] Write the lead from measured values. Distinguish tests added, unique changes caught, remaining questions and verified review status. Use the identical mutation population for before-and-after scores.
- [ ] Give the strongest finding a one-click explanation, the exact missed behavior, the assertion that catches it and the test diff. Show a rejected or uncertain case when one exists.
- [ ] Render the same report in the dashboard and terminal. Export a self-contained Markdown summary with links to sanitized evidence. Mention cost uncertainty explicitly.
- [ ] Test a zero-finding run and a partial run. Never display an all-clear based on unavailable checks.

**Exit test** · Run Playwright journeys from first visit to trial, CLI start to browser observation, disconnect to resync, and completed report to finding. Follow the link to the real fork PR when publication is enabled. In local mode, download and replay the patch, verify **Verified locally** and ensure no PR controls appear. Compare the 1,240 px shell, 60 px rail, two-column dashboard and four translucent metric tiles against the Radarix reference. Exercise the 1,023/875/800/680 px breakpoints and 375 px mobile view. Check keyboard focus, reduced motion, accessible status labels, chart table alternatives and long diffs. Capture the real walkthrough.

### Acceptance tests

Exercise every setup step, back and refresh, sample isolation, failure repair and account switching. Launch from each client and observe from the other. Drop and restore the event stream, inject duplicates and expire its cursor. Verify counts, focus, mobile layout, filters, partial reports and exact link destinations. Compare report totals across web, CLI and export. Check browser storage and copied commands for secrets.

### Deliverables and PR handoff

- [ ] Working API, CLI, custom dashboard, guided setup, live shift controls, findings and morning report.
- [ ] Playwright results, desktop and mobile captures, keyboard walkthrough, CLI transcript and matching report exports.
- [ ] Open the Nibbles PR with its actual outcome in the title, attach test evidence and use Pstack Babysit until all checks pass and review threads are resolved. Record the final head and merged main results.

**Suggested atomic commit order** · API and event replay → CLI → shell and setup → live shift → finding details → report → accessibility and end-to-end regressions.

## Phase 5 · Rehearse, measure and freeze

**Depends on** · The integrated build. The release checklist in the architecture document remains the production standard.

| Rehearsal | Procedure | Pass condition |
|---|---|---|
| Smoke test | Launch one local trial and open its proof through both clients. | Clean baseline, real agent handoff, durable events, correct output and no surprise prompts. |
| Recovery test | Kill the runner mid-job, restart, then reconnect the dashboard. Exercise a dropped response and stale result. | Same shift, completed steps preserved, at most one PR, no duplicate charge and correct terminal state. Record the real interruption separately. |
| Load rehearsal | Use multiple real modules, real providers and the intended sandbox. Start with two test workers, one Tirion process and one publisher. | Stable resource and cost trends, active queue, successful checkpointing, bounded retries and enough remaining eligible work. |
| Failure tests | Inject rate limits, expired access, blocked network, unavailable Docker, exhausted budget, disk write failure, an incompatible checkpoint and a failed gate in isolated tests. | Stop unsafe actions, keep independent work moving, preserve evidence and explain the next action. |
| Clean-machine check | Install the pinned build in an empty directory, restore a backup and follow the README. | Setup, replay, recovery and report paths work with documented prerequisites. Secrets and sample rows are absent from exports. |

**Size the workload from the rehearsal.** Measure throughput in unique eligible modules or batches, peak memory, model usage and retries. Multiply the fastest sustained rate by the [required uninterrupted duration](problem.md) in matching units and add a 25% workload margin. Estimate spend from the observed high-cost interval. Fit both inside the chosen limits. Generate a fresh queue from authorized, unprocessed modules and keep a reserve of additional eligible modules.

**Target decision** · Keep the date-fns fork if the pinned baseline passes, an independent replay proves a gap and the full workflow meets the workload and cost checks above. The [interval test suite](https://github.com/date-fns/date-fns/blob/a9739fb3e5384a810e90d7376446f6d84ecc5029/pkgs/core/src/isWithinInterval/test.ts) is a useful rehearsal case. Reserve fresh modules for the qualifying run. Count timeouts separately from surviving mutations.

If the forecast is short, broaden the real scope in advance to calendar arithmetic, month boundaries and time zone transitions in date-fns. Exclude generated wrappers and vendor files unless they supply distinct behavior. If that scope still falls short, evaluate a personal fork of [Remeda](https://github.com/remeda/remeda/blob/main/packages/remeda/package.json) as a separate candidate. Repeat setup, baseline, independent proof, applicable CI and SonarQube checks, and the measured rehearsal before switching. Freeze one target per run and keep evidence separate.

A fast early finish is a short run. Keep the log and reassess the workload. Never pad it with idle waits, repeated identical tasks or simulated timestamps.

**Measure the interface.** Check p95 time to usable Home under 1 s, p95 commit-to-screen latency under 250 ms and p95 local queue restoration under 10 s on healthy storage. Target an initial JS bundle under 200 KiB gzip. Profile long logs and chart scrolling. Record sample counts and conditions. Separate provider delays from local recovery.

### Release readiness decision

- [ ] A real target produces independently verified evidence. The preflight and proper gate mappings are visible. The Nibbles main analysis passes.
- [ ] Recovery, command deduplication, budget enforcement, data isolation and publication reconciliation pass for enabled features. No intervention prompt remains in the unattended path.
- [ ] The workload forecast, time, disk, power, network, sandbox, credentials and model headroom support the run. Disable system sleep for the session while preserving normal display sleep.
- [ ] Freeze the release commit, lockfiles, image, target SHA, model configuration, workflow version and output mode. Record the manifest and build ID. Keep the candidate free of sample data.
- [ ] Save the genuine crash clip, a Tirion development clip and a successful evidence walkthrough. Prepare the final video outline and feedback notes.

**If scope must shrink**, cut the optional chart matrix, mascot motion, generalized integrations, advanced analytics and telemetry export first. Keep the custom Home, setup, live timeline, proof view, report and core CLI. Use the local-patch fallback if publication safety is unproven. Protect the qualifying run and allow for a second attempt. Hold a run if the evidence path, sandbox or durable recovery is unsafe.

### Acceptance tests

Run the complete rehearsal table and repeat every failed scenario after its fix. Check that fewer resources produce bounded slowdown, stalled jobs release capacity and retries stay within policy. Compare measured results with the architecture targets. Test restoration on a separate data directory and verify that pending operations stay blocked until reconciled.

### Deliverables and PR handoff

- [ ] Repeatable fault and load tests, clean-install results, resource profile, rollback instructions and documented go or hold decision.
- [ ] Release candidate manifest with immutable inputs and rehearsal evidence. After merge, pin the actual main SHA and rerun preflight on that exact revision before starting.
- [ ] Open the Nibbles PR with its actual outcome in the title, attach test evidence and use Pstack Babysit until all checks pass and review threads are resolved. Record the final head and merged main results.

**Suggested atomic commit order** · Fault suite → load harness → confirmed fixes with regressions → rehearsal results and release checklist.

## Phase 6 · Complete the qualifying shift

**Prerequisite** · The release candidate passed rehearsal and its PR landed. Configure a run longer than the [official minimum](problem.md) with enough real work and a reserve for another attempt.

1. Start the frozen release once. Record the launch time, shift ID, commit, selected fork, queued scope and effective caps. Let Omega run unattended. The runner owns scheduling, retries, checkpoints, monitoring and export.
2. Keep all manual commands, configuration changes, deployments, test crashes and prompt responses out of the qualifying interval. Leave any additional editing or video work isolated from the running build and its data.
3. Automatically save the manifest, redacted event log, proof references, intervention history and report. Verify the timestamps from the actual records, including time spent on work, worker recovery, idle intervals and any missing heartbeats.
4. At the morning check, reconcile unique task totals against the evidence and GitHub. Preserve the original log. Confirm a single continuous unattended interval that meets the organizer’s minimum using the recorded evidence.
5. If the first run falls short or requires intervention, retain its honest partial report. Correct the specific issue, rerun the affected smoke check and start a fresh qualifying attempt. Keep the two run IDs separate. Submit evidence from one independently qualifying interval.

**Exit test** · The log supports a start and end time, agent-to-agent handoffs, real work across the interval, outcomes, failures and interventions. The report, CLI and activity timeline agree. Review the public export for secrets, personal data and private paths.

### Acceptance tests

Validate the exported run independently. Check a single shift ID, ordered event sequences, genuine activity, missing heartbeats, recorded interventions and elapsed time against the official minimum. Recompute unique findings and tests, replay a sampled proof and verify all referenced artifacts exist. Check missing, truncated and duplicate event fixtures fail validation. Inspect the sanitized bundle before publishing.

### Deliverables and PR handoff

- [ ] One qualifying manifest, event log, findings, human-readable report and linked revision-specific checks.
- [ ] Validation summary explaining runtime, activity gaps, costs and exclusions. Preserve failed attempts separately. Create this evidence PR only after the run ends.
- [ ] Open the Nibbles PR with its actual outcome in the title, attach test evidence and use Pstack Babysit until all checks pass and review threads are resolved. Record the final head and merged main results.

**Suggested atomic commit order** · Evidence validator and tests if needed → sanitized run and proof artifacts → derived report and validation summary.

## Phase 7 · Make the submission easy to judge

### Evidence package

Use a short **Start here** section at the top of the public README. Link to the exact release, the video, SonarQube main analysis, one representative finding, the run log, morning report and recovery instructions. Keep each principal claim within two clicks of supporting evidence.

| Proposed location | Contents |
|---|---|
| `README.md` | Product purpose, real agent responsibilities, installation, model setup and cost, trial, recovery, output modes, limitations and tool disclosures |
| `runs/<shift-id>/manifest.json` | Sanitized versions, commits, scope, clock, effective limits and mode |
| `runs/<shift-id>/events.jsonl` | Immutable ordered event export with UTC timestamps, identities and outcomes |
| `runs/<shift-id>/report.md` | Actual morning summary, blockers, gate links, verified improvements and honest exclusions |
| `runs/<shift-id>/findings/<finding-id>/` | Safe test patch, mutation specification, result matrix, replay inputs and links to checks |
| `docs/recovery.md` | Exact commands tested from a fresh checkout, expected checkpoints and a separate crash-run reference |

Retain the release commit used for the run. If adding evidence creates a new main commit, rerun analysis and verify the final main gate. Publish only sanitized artifacts. Keep the live database, credential material, raw prompts, private host paths and unrestricted logs local.

### Demo storyboard

| Scene | Show on screen | What the judge learns |
|---|---|---|
| 1 | A real missed behavior and the failing assertion that exposes it | Why a green test suite still needs Nibbles |
| 2 | Tirion building a core feature, the actual diff and a SonarQube issue resolved | How the project was built and checked |
| 3 | Select the fork, start a shift, follow Omega handoffs into Tirion and verification | How work moves between agents and tools |
| 4 | Terminate a running process and restart. Keep the shift ID, checkpoint and completed counts readable. | Recovery preserves completed work |
| 5 | Open the real overnight log, show its first and last events, intermediate work and any interruptions | The unattended interval is auditable |
| 6 | Open the proof, test-only diff, actual CI and SonarQube results and the Nibbles main gate | The review decision is independently verifiable |
| 7 | Morning report, what needs attention and the next human action | What a developer receives the next day |

Label separate runs and time compression clearly. Use real footage and values throughout. Replace any unavailable scene with an honest demonstration of the shipped behavior. Keep the final video at or below three minutes.

### Acceptance tests

Have a fresh checkout follow the README, replay a finding and complete the real restart procedure. From a signed-out browser open the repo, gate, log, proof, report and video. Check the video duration, readable evidence and feedback form. Confirm the final merged main revision passes SonarQube. Run the final checklist after the submission-guide PR clears review and lands.

### Deliverables and PR handoff

- [ ] Judge-ready README, recovery guide, evidence index, verified demo link and final public main analysis.
- [ ] A reviewed checklist for recording the submission confirmation and feedback receipt privately after merge. Keep optional entries separate.
- [ ] Open the Nibbles PR with its actual outcome in the title, attach test evidence and use Pstack Babysit until all checks pass and review threads are resolved. Record the final head and merged main results.

**Suggested atomic commit order** · Install and replay guide → recovery instructions → evidence index and demo link → any verified documentation corrections.

### Final checklist after the last merge

- [ ] Confirm the qualifying log, feedback notes, real report and release revision. Keep a record of the actual workflow, limitations and any fallback used.
- [ ] Verify the public licensed repo, final main gate, clean checkout, README commands, proof links and replay instructions. Resolve any real analysis failures through Tirion.
- [ ] Play the final uploaded video in a signed-out browser. Check duration, sound, captions, readable evidence and viewing permissions.
- [ ] Submit the repository, SonarQube project URL, log, demo and completed Tirion/Omega feedback form. Save confirmation and reopen the submitted links. Record what worked, what broke and specific improvements for both sponsors.
- [ ] **Optional bonus entries** · Include the morning report in the video. If entering the social bonus, use both X and LinkedIn, tag Sonar, Future AGI and WeMakeDevs, mention Night Shift and include both links in the submission before closing. The Omega GitHub star draw is separate.
- [ ] Verify the recorded submission and correct any upload or access problem before the [official deadline](https://www.wemakedevs.org/hackathons/nightshift/schedule).

## Definition of done

A judge can install Nibbles, run a bounded trial, observe Omega handoffs, terminate and resume the runner, inspect the exact test change and reproduce its proof. The public submission also demonstrates genuine Tirion-led development, an unchanged passing main gate and a separate qualifying run.

**After submission** · Close any remaining architecture release checks before calling the product production-ready. Expand repository support, additional property-based checks, unseen-mutation evaluation, historical analytics and optional telemetry only after the core recovery and evidence path is dependable.

**Official references** · [Challenge and required deliverables](https://www.wemakedevs.org/hackathons/nightshift#challenge) · [Scoring](https://www.wemakedevs.org/hackathons/nightshift#judging) · [Rules](https://www.wemakedevs.org/hackathons/nightshift/rules) · [FAQ](https://www.wemakedevs.org/hackathons/nightshift#faq) · [Resources and Omega recipes](https://www.wemakedevs.org/hackathons/nightshift/resources)
