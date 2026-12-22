# Nibbles handoff for the next Codex session

## Update for December 22, 2026

**The overnight run has already finished.** Treat the December 21 instructions below as historical. Do not repeat a launch when resuming this checkout. Read the [review guide](../docs/review.md) and [original run record](../runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0/README.md) first.

The [fork repair](https://github.com/tutankhAman/nibbles/pull/6), [dashboard](https://github.com/tutankhAman/nibbles/pull/7), [rehearsal](https://github.com/tutankhAman/nibbles/pull/8), [read retries](https://github.com/tutankhAman/nibbles/pull/9) and [local continuation](https://github.com/tutankhAman/nibbles/pull/10) landed before the run. One uninterrupted controller session reached 6h 45m on `f908107`. A missing Meta receipt put the request on hold. Omega continued with local work. The shift closed as `failed` at the deadline because cleanup could not be confirmed. [PR #11](https://github.com/tutankhAman/nibbles/pull/11) addresses a later reproduction of delayed worker removal.

The [separate restart trial](../examples/restart/README.md) and early attempts add no time to that shift. Preserve the original files and outstanding reservations. Check the current Nibbles main gate, tool disclosures and final video against the [submission checklist below](#demo-and-submission). Leave the generated draft open for its maintainer.

## Original handoff from December 21

**Paused 21 December 2026 · about 64% of the pre-run build.** The last implemented [Nibbles main revision](https://github.com/tutankhAman/nibbles/commit/109a0912e478719c05a8b0207655ac555f3a861a) is `109a091`. This handoff follows it as a documentation-only commit. Start from current `origin/main`. The runner, CLI, independent verification and draft publisher exist. The dashboard and release rehearsal remain ahead.

**Do the qualifying six-hour run on the new machine.** Capture short, periodic clips there for the three-minute demo. No qualifying shift has started. No fresh-machine credential, capture or overnight task is running. Set up the new host first. Resolve the fork revision blocker below before a full shift.

[Fork blocker](#fork-revision-blocker) · [Machine setup](#bring-up-a-fresh-machine) · [Development](#resume-development-after-setup) · [Real run and clips](#real-run-and-periodic-clips) · [Video](#demo-and-submission)

### Paste this into Codex after cloning

> Read `context/handoff.md`, `context/problem.md`, `context/implementation plan.md`, `context/architecture and technicalities.md` and `context/ui-and-ux flow.md`. Resume Nibbles on this machine. Check Git state, tool versions and the latest remote revisions first. Set up the private integrations here and verify offline replay. Fix the fork revision mismatch with tests before building the dashboard and CLI reports. Keep the original draft open and the historical evidence immutable. Use Pstack, small sequential commits, descriptive phase PRs, Codex review and local Playwright. Report substantial milestones with an estimated percentage. Rehearse, freeze a tested build, then run the real qualifying shift here with prearranged passive clips and a complete timestamped log. Keep the recovery demo separate. Stop before any unauthorised publication or submission.

### Read in this order

1. [Problem and official links](problem.md) and [implementation plan](<implementation plan.md>) for acceptance criteria. The plan is a checklist written before implementation. The commit and evidence table below records actual progress.
2. [Architecture](<architecture and technicalities.md>), [UI journey](<ui-and-ux flow.md>) and [README](../README.md). Use the implemented commands in `--help` for today's CLI.
3. [Local service setup](../deploy/runner.md), [draft controls](../deploy/publishing.md) and the three evidence bundles below.

| Merged work | What the next machine inherits |
|---|---|
| [#1 · Context](https://github.com/tutankhAman/nibbles/pull/1) · `9143f8f` | Project scope, evaluation rubric, UI, architecture and execution plan |
| [#2 · Workspace and handoff](https://github.com/tutankhAman/nibbles/pull/2) · `4619083` | Bun workspace, Omega handoff, Actions, LCOV and SonarQube Cloud |
| [#3 · Mutation proof](https://github.com/tutankhAman/nibbles/pull/3) · `c0710a3` | [A real interval gap](../examples/interval/README.md), test-only patch, evidence and offline replay |
| [#4 · Durable shifts](https://github.com/tutankhAman/nibbles/pull/4) · `6a297b5` | [A real process kill and restart](../examples/recovery/README.md), SQLite checkpoints, budget reservations, backup and restore |
| [#5 · Publishing and checks](https://github.com/tutankhAman/nibbles/pull/5) · `109a091` | [Original draft evidence](../examples/draft/README.md), Sonar-informed ordering, guarded publication, revision checks, bounded repair and reconciliation |

The [last implementation main run](https://github.com/tutankhAman/nibbles/actions/runs/50791902553) and [Nibbles analysis](https://sonarcloud.io/dashboard?id=tutankhAman_nibbles) passed. New-code coverage on that main analysis was 99.2%. Before the merge, SonarQube flagged S7727 and S7737 in the [ranking job](https://github.com/tutankhAman/nibbles/actions/runs/50790711995/job/156740594823). The [small fix](https://github.com/tutankhAman/nibbles/commit/5b54c4b161feed0412234fef03e9817bd6cf604e) passed [reanalysis](https://github.com/tutankhAman/nibbles/actions/runs/50791394961). This is a useful development example for the demo.

## Fork revision blocker

[The controlled repository](https://github.com/tutankhAman/date-fns) is a personal fork. Never publish to upstream `date-fns/date-fns`. No generated PR is approved for merge.

| What | Immutable Git revision |
|---|---|
| Original source and study base S | `a9739fb3e5384a810e90d7376446f6d84ecc5029` |
| [First draft commit](https://github.com/tutankhAman/date-fns/commit/898f5ab37c7282cf3f70aa6a878aaa82981d3e54) | `898f5ab37c7282cf3f70aa6a878aaa82981d3e54` |
| [Maintenance PR #2](https://github.com/tutankhAman/date-fns/pull/2) | `0330d116bdf69ec058e6d2f37a6e15d8a6379aa6` |
| [New fork main B](https://github.com/tutankhAman/date-fns/commit/bc035107682cc34165ac243c7851834c92256c8c) | `bc035107682cc34165ac243c7851834c92256c8c` |
| [Updated draft #1](https://github.com/tutankhAman/date-fns/pull/1) · open and unmerged | `d7e2c36a4791333f7df9867954e4306c6792500c` |

The [original browser job](https://github.com/tutankhAman/date-fns/actions/runs/50787004701/job/156727477273) stopped during Chromium installation on Ubuntu 26.04. PR #2 changed only `.github/workflows/browser_tests.yaml` from `ubuntu-latest` to `ubuntu-24.04`. After the approved merge, main was brought into the draft without rewriting history. The draft still adds exactly four lines in `pkgs/core/src/isWithinInterval/test.ts`. Git comparisons verified that the test diff is byte-identical. A separate local Chromium run on the new base and updated draft passed 253 files each, 3,149 and 3,150 tests respectively, with 18 skips on each.

**Rechecked on 21 December 2026.** All ten GitHub jobs across the push and PR events passed at `d7e2c36`. The PR runs were [Browser tests](https://github.com/tutankhAman/date-fns/actions/runs/50793992333/job/156751065687), [Code quality](https://github.com/tutankhAman/date-fns/actions/runs/50793992594), [Node.js](https://github.com/tutankhAman/date-fns/actions/runs/50793992432), [Smoke](https://github.com/tutankhAman/date-fns/actions/runs/50793992496) and [Time zones](https://github.com/tutankhAman/date-fns/actions/runs/50793992339). [SonarQube](https://sonarcloud.io/dashboard?id=tutankhAman_date-fns&pullRequest=1) reported OK for the exact new head. The synthetic merge had parents B and `d7e2c36`, with the same tree as the updated draft. The fork's main workflows and gate also passed. These are later external observations of the approved CI update. Leave the draft open.

**Observed blocker.** At `109a091`, both `readSignals("isWithinInterval")` and `readTree(["isWithinInterval"])` returned `stale` for B. The public SonarQube project now analyzes B. The old code strictly expects S. Full-shift scheduling rejects the stale result, and publication checks also bind the old base. A successful GitHub check on the updated draft cannot change the frozen outcome of the original run. Both interval and draft replays against S still passed after the fork moved. A restored development backup reproduced all 63 draft events, and another reproduced all 88 events of the two-module run.

### First engineering task

1. Confirm `gh api repos/tutankhAman/date-fns/branches/main --jq .commit.sha` and the latest [fork analysis](https://sonarcloud.io/dashboard?id=tutankhAman_date-fns). If either has moved again, inspect the actual diff before updating any pin.
2. Preserve S for legacy studies, mutation IDs, immutable bundles and prior vault records. Pin B for current analysis and new publication after checking B's first parent, file mode and exact one-line workflow delta against S. A broad substitution would invalidate existing fingerprints. Keep historical payloads byte-stable and fail closed on any other change.
3. Start with failing regressions under [signals](../packages/adapters/src/signals.ts), [ranking](../packages/adapters/src/ranking/tree.ts) and [schedule validation](../apps/runner/src/schedule.ts). Require a stable current analysis across reads. Preserve the measured revision. Test stale, missing and changed analyses and replay of S.
4. Bind the publication base to each new plan and its branch key, push lease, initial parent, repair ancestry, PR comparison, merge parents and exact-head gate. Inspect [contracts](../packages/contracts/src/identity.ts), [the pinned clone](../packages/adapters/src/host/git.ts), [change verification](../packages/workflows/src/change/), [fork transport](../packages/adapters/src/fork/), [journal](../packages/storage/src/shifts/publications.ts), [publisher](../apps/runner/src/publish/) and [gate matching](../packages/adapters/src/gate/snapshot.ts). Verify the new base before model spend or external writes.
5. Use the historical [study](../examples/draft/study.json), [recorded checks](../examples/draft/recorded.json) and [later observation](../examples/draft/observed.json) as frozen evidence. Test the human-authorized branch update separately. Its merge commit has two parents. Keep automatic repairs subject to the usual ancestry rules.
6. Exit with green old and new tests, clean offline replay and a bounded real **local** two-module shift with aligned Sonar signals and zero pushes. Recheck the existing PR read-only. Keep draft publishing off until its new-base path is independently verified. No new fork PR is needed to test the UI.

## Bring up a fresh machine

These instructions target a regular account on glibc Linux, including Debian, or macOS. Use a local filesystem with an awake desktop session for the recording. On Linux both UID and GID must be positive. Use a trusted Docker daemon with bind-mount access to the private data directory. Leave the old machine's Docker cache, environment, SQLite files and worker identities behind. This is a clean start from Git.

### 1. Get the checkout and pinned tools

Install Git, GitHub CLI, curl, CA certificates, jq, GnuPG, less, an editor and [Docker Engine on Debian](https://docs.docker.com/engine/install/debian/) or [Docker Desktop on macOS](https://docs.docker.com/desktop/setup/install/mac-install/). Check [Docker's access guidance](https://docs.docker.com/engine/install/linux-postinstall/) before choosing group membership. Use [nvm](https://github.com/nvm-sh/nvm#installing-and-updating) or another Node manager. The following commands assume nvm and a user-owned npm prefix. [Bun installation](https://bun.com/docs/installation)

```sh
umask 077
nvm install 26.15.1
nvm use 26.15.1
npm install --global bun@1.5.0
node --version
bun --version
git --version
docker version
gh auth login --hostname github.com --web
gh api user --jq .login
gh repo clone tutankhAman/nibbles
cd nibbles
git fetch origin main
git switch main
git pull --ff-only origin main
git status -sb
git merge-base --is-ancestor 109a0912e478719c05a8b0207655ac555f3a861a HEAD
```

Expect `v26.15.1` and `1.5.0`. Check `command -v bun` if another Bun wins on PATH. Check that `docker context inspect --format '{{.Endpoints.docker.Host}}'` shows a local `unix:///` endpoint. Use the GitHub account that owns the controlled fork for publication. Ensure the same user can run `gh api user`, `git`, `docker info` and Tirion from a fresh terminal. Check the Git identity before committing. GitHub CLI [login instructions](https://cli.github.com/manual/gh_auth_login) cover browser authentication. Do not put tokens into a clone URL.

Open **this checkout** in Codex. Install the Pstack plugin and check that its Architect, TDD, Babysit, Fix CI, Get PR Comments and Fix Merge Conflicts skills are visible. Check that `codex exec --help` and `codex exec review --help` work if using the CLI review path. Prefer the built-in Codex review surface. A separately installed global Omega CLI is optional.

### 2. Verify the build without spending anything

```sh
bun install --frozen-lockfile
bun run format:check
bun run lint
bun run typecheck
bun test --coverage --coverage-reporter=lcov --coverage-reporter=text
grep -q '^DA:[0-9]' coverage/lcov.info
bun run test:integration
bun run build
bun --no-env-file dist/nibbles.js --help
```

The last implementation head passed **967 tests** plus a separate **54-test integration rerun** on macOS and non-root Linux ARM64. The integration suite is a subset. Host and architecture changes need their own check. Keep installed workspace dependencies alongside `dist`. The provider tests use controlled responses. No browser job belongs in Nibbles Actions.

Choose a fresh private path without symlinks, spaces, commas or quotes. Use the **same absolute path** in every terminal, including after a restart. Keep your signing and model credentials outside Git.

```sh
umask 077
export NIBBLES_HOME="$HOME/.local/share/nibbles-nightshift"
mkdir -p "$NIBBLES_HOME"
chmod 700 "$NIBBLES_HOME"
chmod go-w examples/interval/study.json examples/draft/study.json
bun --no-env-file dist/nibbles.js prepare
bun --no-env-file dist/nibbles.js replay examples/interval/study.json
bun --no-env-file dist/nibbles.js replay examples/draft/study.json --json
```

Preparation needs network, a working container runtime and several GB of disk. It checks the frozen target and mutation dependencies. Replays run offline, using Stryker, the Vitest project and independent tests in isolated containers. Expect the interval gap to move from 19/20 to 20/20. The failure on the changed implementation is intentional. A passing clean rerun and the intended changed-code failure are both required. If preparation or replay fails, resolve that before using any model. [Replay evidence](../examples/interval/README.md) · [Runner and restoration guide](../deploy/runner.md)

### 3. Set up Tirion for test generation

Use the [official installer](https://www.tirioncode.com/docs/platforms/) and [provider guide](https://www.tirioncode.com/docs/providers/). The original machine used Tirion `0.5.0.983+a793bae22837`, the [0.5.0.983 release](https://github.com/tirioncode/tirion/releases/tag/v0.5.0.983). This is a terminal-only install example for Debian. Inspect the tagged script before executing it. The checksum below was measured from that tag. Stop if it differs. On macOS use `shasum -a 256` for the check.

```sh
installer="$(mktemp)" &&
curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/v0.5.0.983/install.sh -o "$installer" &&
printf '%s  %s\n' 1ea60f9dd00cc6401eb2dc081fb68b575a24ca1bbd54aabc2fa09ffa2220700f "$installer" | sha256sum -c - &&
less "$installer" &&
sh "$installer" --no-app --version 0.5.0.983
```

After a successful install, use a new terminal, return to the repository root, reselect the pinned Node and Bun versions and confirm Tirion is on PATH.

```sh
export PATH="$HOME/.local/bin:$PATH"
tirion --version
tirion auth login --setup
```

Do this off camera. Choose the **ChatGPT** subscription profile, sign in to the account with model access, choose **GPT-6.3 Astra**, and set **medium** reasoning. For a headless login, use `tirion auth login --setup --device` if required. Check the effective user configuration even if Codex already works. The runner launches Tirion from a fresh temporary directory with a restricted environment. A workspace-only profile cannot reliably supply it.

```sh
tirion config validate
tirion config show roles.build
tirion config show model_profiles.gpt-6-3-astra.provider_profile
tirion config show model_profiles.gpt-6-3-astra.base_model
tirion config show model_profiles.gpt-6-3-astra.reasoning_effort
tirion auth status chatgpt --json | jq '.data.statuses[] | {profile,provider,status,oauth_configured}'
tirion doctor
```

Expected values in order are `gpt-6-3-astra`, `chatgpt`, `gpt-6.3-astra` and `medium`. The authenticated profile returned `status=ok` and `oauth_configured=true`. Use the profile name actually created on the new host. The source machine's nonsecret settings in `~/.tirion/config/user-settings.toml` had this shape. Merge only the relevant fields if setup needs correction. Keep existing tables and credentials intact.

```toml
[model_profiles.gpt-6-3-astra]
provider_profile = "chatgpt"
base_model = "gpt-6.3-astra"
reasoning_effort = "medium"

[roles]
build = "gpt-6-3-astra"
```

The [Tirion adapter](../packages/adapters/src/engineer/propose.ts) uses ephemeral ask mode, a required shell sandbox, no tools, one model call, fail-on-ask and a structured result. It checks the effective provider `openai_codex` and exact model `gpt-6.3-astra`. A different model, unexpected prompt or degraded sandbox must be investigated. Do not relax the checks to get through onboarding.

### 4. Set up Omega and Meta

The frozen install already brings in `@future-agi/omega-core`, `@future-agi/omega-sdk` and `@future-agi/omega-memory` at **1.9.0**. [Omega installation](https://docs.futureagi.com/docs/omega/get-started/installation) and [quickstart](https://docs.futureagi.com/docs/omega/get-started/quickstart) cover the optional CLI. To match the SDK, use `npm install --global @future-agi/omega@1.9.0` and verify `omega --version` if you want the CLI. Skip `omega init` inside Nibbles. The existing workflows are already defined.

1. Sign in to the [Meta Model API](https://dev.meta.ai/) and obtain a private API key with **Muse Ember 1.1** access. Confirm the quota for the planned workload.
2. The [provider adapter](../packages/workflows/src/meta.ts) configures `https://api.meta.ai/v1` and model `muse-ember-1.1`. It reads `OMEGA_MODEL_API_KEY` through the Nibbles process. A global Omega login alone does not populate this variable.
3. Create the file outside the repository under the same account that will run the service. Enter just `OMEGA_MODEL_API_KEY=` followed by the actual key in the editor, with recording disabled. Keep it out of shell history, screen captures and chat.

```sh
umask 077
mkdir -p "$HOME/.config/nibbles"
chmod 700 "$HOME/.config/nibbles"
export NIBBLES_ENV="$HOME/.config/nibbles/runner.env"
touch "$NIBBLES_ENV"
chmod 600 "$NIBBLES_ENV"
vi "$NIBBLES_ENV"
```

The first live connectivity check permits two Meta calls and may incur charges. Run from the built repository with this environment. It should print `baseline`, `planner`, `investigator` in order and `result.ok=true`. It exercises the Omega handoff without invoking Tirion or publishing.

```sh
bun --no-install --no-env-file --env-file="$NIBBLES_ENV" dist/handoff.js --live
```

### 5. Connect the existing services and run one short trial

[Nibbles](https://sonarcloud.io/dashboard?id=tutankhAman_nibbles) uses CI-based SonarQube Cloud analysis, the repository secret `SONAR_TOKEN` and Bun LCOV. [The fork](https://sonarcloud.io/dashboard?id=tutankhAman_date-fns) uses automatic analysis. Keep those project keys and the quality gate unchanged. The GitHub secret stays in GitHub. No local copy is required. Check its expiry in SonarQube before future CI work. Preserve strict branch protection on fork main.

Verify the tools under the **actual service login**. Child commands inherit a minimal PATH, HOME, LANG and TMPDIR plus fixed flags. Shell-only tokens, a custom Docker environment or an unavailable desktop keyring can behave differently under a service. Docker context inspection must resolve to a local Unix socket. On Linux check that bind mounts preserve the service user’s numeric UID and GID. A remapped daemon can pass `docker info` yet lack write access for dependency installation. Use the same daemon for restarts.

After the credential checks, run one short real local trial on the new host. This can spend model quota. A short trial can tolerate unavailable Sonar signals. A full shift must pass the revision check first. Use one foreground runner per home.

**Terminal A** keeps the controller alive. Use the same exports as above.

```sh
export NIBBLES_HOME="$HOME/.local/share/nibbles-nightshift"
export NIBBLES_ENV="$HOME/.config/nibbles/runner.env"
bun --no-install --no-env-file --env-file="$NIBBLES_ENV" dist/nibbles.js runner
```

**Terminal B** starts one bounded trial. Keep the same request key for retries of this exact launch. Use a new key for an intentionally separate attempt.

```sh
export NIBBLES_HOME="$HOME/.local/share/nibbles-nightshift"
bun --no-env-file dist/nibbles.js health --json
bun --no-env-file dist/nibbles.js status --json
```

Check for a ready controller and either `null` or a completed status with a non-null `ended`. If an active shift exists, inspect it before starting new work.

```sh
bun --no-env-file dist/nibbles.js start --live --module isWithinInterval --key new-host-trial-01 --json
bun --no-env-file dist/nibbles.js status --json
```

Check the receipt. A fresh start returns `kind` equal to `accepted`. An identical active plan can return `existing` with exit code zero. Reusing a key can return an earlier receipt. Confirm its ID against current status before assuming a new launch. Copy the returned shift ID into `SHIFT_ID`. Use the actual ID even when switching terminals. Inspect, then export after completion while the runner is still online.

```sh
export SHIFT_ID='replace-with-the-returned-shift-id'
bun --no-env-file dist/nibbles.js status "$SHIFT_ID"
bun --no-env-file dist/nibbles.js events "$SHIFT_ID" --after 0 --limit 100
bun --no-env-file dist/nibbles.js checks "$SHIFT_ID" --json
bun --no-env-file dist/nibbles.js export "$SHIFT_ID" > "$NIBBLES_HOME/$SHIFT_ID.jsonl"
```

`health` checks controller availability. Inspect the study, assertion, events, model usage and unresolved charges separately. A trial has one module, one zone, at most 300 seconds and three requests. A fully covered module may never need Tirion. A second `start` is unnecessary for recovery. Restart the same binary with the same home. Run `backup`, `restore` and `reconcile` only after stopping the controller. [Restore](../README.md#backup-and-restore) into a fresh path, prepare the cache again and retain original exported files separately. Follow [recovery instructions](../deploy/runner.md) and keep that demonstration outside the qualifying run.

## Resume development after setup

### Delivery rules

- Branch off accepted, green `origin/main`. Make the revision repair a focused prerequisite. Follow the phase order for the remaining work. The direct push of **this handoff only** is an exception.
- Use Pstack Architect for boundaries, then TDD. Write a failing test, implement one behavior, run focused checks, stage explicit paths, inspect `git diff --cached` and run `git diff --cached --check`. Commit each independently passing change promptly. Use multiple agents for independent work in isolated clones, then integrate and retest their changes sequentially.
- Open one Nibbles PR per implementation phase with a descriptive title. Omit phase numbers and the word “Codex” from the title. Include atomic commit order, exact tested head, evidence, limitations, screenshots for UI, and rollback. Use Codex's built-in review against the accepted base. One working CLI form was `codex exec --sandbox read-only --ephemeral review --base "$(git rev-parse origin/main)"`. Run tests separately.
- Run Pstack Babysit after opening and after every push. Address actual failures, unresolved review threads and conflicts. Do not request CodeRabbit reviews. An automatically installed check can still appear. Check **Tests and build**, **SonarQube quality gate**, **SonarCloud Code Analysis**, all other applicable checks, mergeability and current SHA. Merge approved green Nibbles PRs sequentially using merge commits to retain atomic history. Confirm main is green before the dependent phase.
- Keep **Playwright local**. Use a separate script and test pattern outside Bun's default discovery, for example `e2e/*.pw.ts`. The fork already triggers checks on push and PR. Do not send it test pushes, change required checks or rerun hosted browsers for UI testing. No generated draft merges.
- Send concise milestone updates with an approximate completion percentage, substantive result and next step. Flag blockers promptly. Keep user recording requests to the few moments that need them.

### Phase 4 · next unbuilt product surface

`apps/web` currently contains only its workspace manifest. There is no dashboard server, onboarding, browser suite, `logs --follow` or `report` command yet. The CLI, live runner and historical evidence are the starting point. The following design decisions are proposals for implementation.

| Area | Where to start and what to verify |
|---|---|
| Shared state | Reuse [runner dispatch](../apps/runner/src/service.ts), [authenticated RPC](../apps/runner/src/rpc/), [the queue](../packages/storage/src/shifts/queue.ts) and [existing CLI](../apps/cli/src/remote.ts). A separate web process can survive runner restarts. Use one run ID across both clients. Check idempotency, revision conflicts and simultaneous starts. |
| Secure local API | Elysia and Eden, loopback only, same-origin assets, short-lived single-use terminal pairing code and an HttpOnly, SameSite=Strict session. Check Host, Origin and CSRF. No secrets in URLs or browser storage. Stream committed events over SSE with bounded replay, Last-Event-ID, gap resync and slow-client limits. Test browser disconnect independently of worker death. |
| Report | Project committed slot results and validated studies into a single versioned report for web, CLI and Markdown. Deduplicate mutation IDs and test IDs separately across retries and zones. Compare the same mutation population. Show partial runs, unknowns, timeouts, actual cost coverage, interventions and held operations. Keep late remote observations separate. Page findings and load proof on demand. The private RPC response limit is 2 MiB. |
| Home | Match the Radarix [visual specification](<ui-and-ux flow.md>). Light canvas, DM Sans, Geist Mono for code, original hamster, Lucide icons, 1,240 px shell, 60 px rail, 16 px gaps, dawn gradient, four translucent metrics and a two-column body. One state-dependent primary action. Hand-build controls. |
| Journey | Detect real CLI work first. Otherwise allow a clearly marked, read-only sample from reviewed evidence. Isolate samples from exports, spending and writes. Guide GitHub → Repository → Checks → Review. Default to a local five-minute trial. Only offer supported targets and allowlisted commands. Include live progress, filters, pause, resume, confirmed stop, proof, patch download, report and settings. |
| Browser checks | Exercise keyboard, reduced motion, chart table alternatives, long diffs, history restoration and 375/680/800/875/1,023 px breakpoints. Test both directions between browser and CLI. Capture the real walkthrough. Compare an exported report and local patch to CLI evidence. |

[React Compiler with Vite](https://react.dev/learn/react-compiler/installation) and [Eden Treaty](https://elysiajs.com/eden/treaty/overview) were probed outside the repository. The probe used React 19.3.1, Vite 8.4.5, Tailwind 4.3.5, Elysia 1.4.34, Eden 1.4.9, TanStack Query 5.108.9, Virtual 3.15.4, modular D3, Lucide React 1.94.0 and Playwright 1.66.1. None of these are installed by the current web manifest. Recheck compatibility, pin exact versions, commit the lockfile and keep the application free of third-party UI kits. Radarix source trees and the reference screenshot are external. Use the private visual reference from the transfer pack if available. Otherwise the checked-in UI document contains the palette, layout, paths and interaction rules.

### Phase 5 · rehearse and freeze

1. Rehearse on **this new run machine** with the exact service account, Docker daemon, model access, planned output and capture setup. Exercise a local smoke trial through both clients. Separately kill the foreground runner during a job, restart and prove the same ID, no duplicated completed work and no duplicate charges. Test dropped responses, blocked checks, expired access, storage pressure, unavailable Docker, budgets, rate limits and recovery from backup.
2. Run the planned **30–45 minute** multi-module load rehearsal. Start with two test workers, one Tirion process and one publisher as ceilings. Confirm actual concurrency. Measure peak memory, disk growth, token and request consumption, retries, throughput, latency and interruptions. Target p95 Home under one second, committed event visible under 250 ms, healthy local recovery under ten seconds and initial JavaScript under 200 KiB gzip.
3. A previous two-module local probe finished in 85.665 seconds with six model requests, 22,254 reported tokens and zero remote writes. It verified `differenceInDays` and `isWithinInterval`. An inventory found 245 testable source modules. These figures do **not** establish six hours of work. At that short sample's pace even all 245 single-zone modules would finish too early.
4. Size the fresh queue from the fastest sustained rehearsal rate times the chosen duration, plus 25% reserve. Exclude processed work, unsupported inputs, wrappers and known secret-like source text. Add regional cases only where time zones change actual behavior. Restrict `regionalModules` to those functions. Estimate high-end cost and allow for held requests. Validate every scope and the deadline against [the plan schema](../packages/contracts/src/index.ts). Use [the fallback decision](<implementation plan.md>) if the workload cannot support the required window.
5. Verify a clean install, then freeze the **merged** Nibbles SHA, lockfiles, Docker image, fork revisions, service binary, provider models, workflow version, output mode and limits. Recheck main and write a release decision. No qualifying run until the capacity and recovery evidence supports it.

## Real run and periodic clips

**Run phase 6 on the new machine and capture the recordings there.** The earlier machine is paused. Use [the official rules](https://www.wemakedevs.org/hackathons/nightshift/rules) and [FAQ](https://www.wemakedevs.org/hackathons/nightshift#faq). The log must establish at least **six consecutive hours of genuine unattended work** during the event. The [submission deadline](https://www.wemakedevs.org/hackathons/nightshift/schedule) is **23 December 2026 at 23:59 IST**, or **18:29 UTC**. Leave time for a fresh attempt, analysis, editing and upload.

### Before launch

- Plug in, sync the clock, ensure disk, model quota and reliable network, disable system sleep for the session, and prevent host restarts. Verify capture still works when the display sleeps or locks. A headless SSH connection alone has no desktop to capture. Use a dedicated app window in a graphical session or a tested isolated browser capture.
- Choose the frozen plan. Prefer `output: "local"`, `prLimit: 0` for local verified patches unless publication is explicitly enabled and verified. Full shifts still require fresh Sonar signals. Specify `mode: "shift"`, a duration above 21,600 seconds, enough meaningful work, safe request and token caps, and a unique launch key. For example 22,500 seconds allows 15 minutes of margin. A deadline is a ceiling. Nibbles stops when the queue finishes.
- **Neither the default trial nor [deploy/local-plan.json](../deploy/local-plan.json) qualifies.** That example has two UTC modules and a 600-second cap. There is no frozen overnight plan at this checkpoint.
- Prepare the passive capture before launch. Test the whole setup in the rehearsal. Confirm the foreground runner or the [chosen supervisor](../deploy/runner.md) has the same private environment, that `health` reports ready, and that `status --json` has no active shift.

### Capture plan

Record **silent 5–8 second clips** of the real dashboard or a dedicated read-only status terminal. Prearrange capture at launch, around each elapsed hour, just after six hours and at completion. Keep the same shift ID, UTC time, actual progress and checkpoint visible. A local recorder may observe the display only. Keep it independent of the runner and make a failed capture harmless to the agents. No manual scrolling, reloads, clicks, approvals or restarts during the qualifying window.

On Debian, confirm local capture permissions for the actual X11 or Wayland session ahead of time. A separate monitor terminal can use `watch -n 5 'date -u && bun --no-env-file dist/nibbles.js status'` from the frozen checkout with the correct `NIBBLES_HOME`. Start it before the shift. This reads the current state without issuing a command. Keep the monitor off the service console, which can contain unrelated output. Do not expose tokens, account prompts, browser tabs, notifications or other apps. Save timestamped clips outside Git. Keep a private index of filenames, UTC times and corresponding event sequences. No continuous six-hour recording is necessary.

### Launch once, after the release decision

The following is a future command template. Supply the absolute path of the validated private plan and a fresh request key. Use separate private output files per attempt. Keep the CLI and controller on the same release.

```sh
test -s "$APPROVED_PLAN" && test -n "$LAUNCH_KEY" &&
  bun --no-env-file dist/nibbles.js start --live --plan "$APPROVED_PLAN" --key "$LAUNCH_KEY" --json
```

Check for `kind` equal to `accepted` and capture the fresh shift ID at launch and leave the agents alone. No human inputs, deployments, manual retries, pauses, simulated clocks, padding or staged events. Automatic bounded retries belong in the log. A crash, manual intervention, early finish or unexplained heartbeat gap requires a fresh assessment. Never combine separate attempts into qualifying time. The recovery clip is a separate demonstration.

After completion, while the runner is available, export the complete log by the accepted shift ID. The `events` command alone returns one page. Preserve raw evidence privately and check it before publishing.

```sh
umask 077
: "${SHIFT_ID:?Set SHIFT_ID to the accepted run ID first}"
proof="$NIBBLES_HOME/export-$SHIFT_ID"
mkdir -m 700 "$proof" &&
  bun --no-env-file dist/nibbles.js export "$SHIFT_ID" > "$proof/events.jsonl" &&
  bun --no-env-file dist/nibbles.js status "$SHIFT_ID" --json > "$proof/status.json" &&
  bun --no-env-file dist/nibbles.js checks "$SHIFT_ID" --json > "$proof/checks.json"
```

Also retain each replayable `$NIBBLES_HOME/runs/$SHIFT_ID/<fingerprint>/study.json` and any verified `test.patch`. The three exports above do not contain those files. The runner saves a study before it settles a scope. Match each committed `scope` event’s `resultRef` to `fingerprint(bundle.study)` using [the canonical helper](../packages/contracts/src/identity.ts), independently of the outer bundle directory name. Exclude orphaned files from result counts.

Validate ID, sequence continuity, UTC bounds, heartbeats, actual activity, interruptions, budgets, checks, image and input pins, artifact references, unique mutation and test counts, assertion proof and replay. Check both the full and longest uninterrupted intervals. Keep original and refreshed checks distinct. Share only reviewed, sanitized evidence under `runs/<shift-id>/` with a manifest and report in its evidence PR. Never publish the live vault, cache, credentials, raw provider transcripts or sample rows.

## Demo and submission

For phase 7, the user already recorded a Tirion development clip and will provide the workflow walkthrough and voiceover. Existing private process clips are `01-omega-handoff.mp4`, `02-verified-interval.mp4` and `03-live-recovery.mp4`, about 20 seconds combined. They live outside this repository. Transfer those files together with the user's Tirion footage. The recovery excerpt cuts waiting time. Keep the actual event timestamps and the separate restart evidence visible.

| Suggested cut | What the viewer should see |
|---|---|
| 0:00–0:15 | A green suite misses a timestamp just past an interval's end |
| 0:15–0:35 | Genuine Tirion build footage, one SonarQube finding and the fix |
| 0:35–1:20 | The user's dashboard walkthrough, scope, budgets, launch and Omega agent handoff |
| 1:20–1:40 | Two or three brief excerpts from the real overnight run, labeled with actual UTC times and the same ID |
| 1:40–2:05 | Separate pull-the-plug demonstration, saved checkpoint and resumed work |
| 2:05–2:45 | Morning report, exact assertion, before/after proof, diff and revision-matched checks or local replay |
| 2:45–2:55 | Result and next decision, leaving five seconds below the cap |

Verify the public README, license, install path, sanitized run log, replay and recovery instructions, passing **Nibbles** main gate, video visibility and feedback form. Use the [organizer's checklist](https://www.wemakedevs.org/hackathons/nightshift#judging) and [tool-use FAQ](https://www.wemakedevs.org/hackathons/nightshift#faq). Keep every claim consistent with the actual build and run. Confirm the final links from a signed-out session. Registration was confirmed. No submission has been made.
