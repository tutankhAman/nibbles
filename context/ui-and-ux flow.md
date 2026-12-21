# Nibbles · UI direction and user flow

Nibbles helps a developer answer two questions. **Before bed, can I leave this running? In the morning, which tests can I trust enough to merge?** The dashboard changes with the shift. The same repository, progress and results are available in the browser and CLI.

**First visit** → Explore a sample or connect a repository → Check setup → Run a short trial → Review evidence → Start a night shift

**Returning visit** → Dashboard → Start or follow a shift → Morning report → Inspect a test → Review on GitHub

## 1. Visual direction

Use the supplied Radarix dashboard as the visual reference. Keep the light, warm canvas, generous rounded surfaces, compact navigation rail and soft wash of color behind the main action. Give Nibbles its own small hamster mark and a dawn gradient that moves from pale mint through blue to peach and lilac. Keep the left side pale enough to read the headline.

| Element | Design specification |
|---|---|
| Canvas and surfaces | Warm white `#F8FAF6`, white panels, 1 px borders in `#E5E9EC`. Use spacing and dividers to group rows. Reserve shadows for floating controls. |
| Typography | DM Sans. Body 16 px, labels 14 px, section headings 19 px, metric values 31 px, main heading 29–46 px. Use tabular numbers for changing values and monospace for code, paths and logs. |
| Ink and accents | Text `#142329`, secondary text `#52616D`, primary button `#10191D` with white text. Lime `#E2F59E` marks the active destination. Pair every status color with an icon and text. |
| Layout | Center a 1,240 px maximum-width shell with 40 px desktop gutters. Use an 80 px header, 60 px sticky rail and 16 px gaps. Under the banner, split the workspace roughly 2:1. |
| Shape | Banner radius 26 px, panels and rail 24 px, metric tiles 19 px, form fields 9 px. Use 20–24 px panel padding. Pill buttons, 48 px primary action, 44 px minimum hit areas. |
| Illustration and motion | Use a small, original hamster beside the wordmark. At shift start it can turn its wheel once. During work, keep the status readable and the layout still. Respect reduced motion. |

### Dashboard composition

Illustrative morning view. The numbers below describe an example shift.

```text
Nibbles                                           [date-fns ▾]  [CLI]

Home     Tue, 22 Dec · date-fns · 6 h 08 min
Shifts   8 new tests are ready for review.             [View report ↗]
Findings 2 findings need a decision. CI and SonarQube passed.
Reports
Settings [Mutations tested] [Gaps found] [Tests verified] [Needs review]
                164              12              8               2

         Shift activity              Last 7 days ▾   Needs attention
         Tested · Gaps found · Tests verified        Ambiguous date boundary
         ─────────────────────────────────────────   Test timed out
         Recent shifts                     View all  ────────────────────
         Date · Repository · Duration · Outcome      Pull requests
                                                     Review 1 PR on GitHub ↗
```

- **Header** keeps the repository selector and CLI shortcut visible. The selector also offers **Add repository**. The CLI shortcut shows a copyable command for the current view or shift.
- **Rail** uses five Lucide-style outline icons with tooltips and accessible names. Home opens the dashboard. Shifts contains history, live agents, logs and recovery. Findings opens the mutation list. Reports contains completed and partial reports. Settings contains connections and defaults.
- **Banner** holds one prominent action, a concise status and four translucent metric tiles in white, mint, lilac and cream. Each tile opens its filtered list for the displayed shift. The repository and time range stay visible.
- **Main column** shows activity and the five latest shifts. Selecting a chart date filters the history. During a live shift, the agent timeline takes the chart’s place. With one shift, show its timeline until a trend is meaningful.
- **Side column** prioritizes blockers, then pull requests. Hide empty queues. On a fresh connected repository, replace the history and chart with a short readiness checklist and the next action.

**Counting rules.** Count each completed mutation once across retries. A test gap is a valid temporary change that existing tests missed. A verified test passes on the original code and fails for the intended reason on the changed copy. Count tests separately from gaps because one test can catch several changes. Keep timeouts and invalid runs separate. Show “—” while a result is unknown and “0” after a measured zero.

## 2. First visit and onboarding

Open directly on Home. First check for a workspace or active run created through the CLI. When one exists, show it immediately. Otherwise, show a clearly labeled **Sample workspace** with the primary action **Connect repository** and the text link **Explore sample report**.

The sample opens a read-only example with a test diff and its evidence. **Exit sample** restores the last real view or setup draft. On a fresh install it opens the GitHub step. Sample history stays separate from real shifts, logs, reports and exports. Exploring it requires no sign-in or model call.

### Guided setup

**Connect repository** opens a full-page flow modeled on Radarix. Use a pale left panel, 290–370 px wide, with the wordmark, numbered steps, short descriptions and a subtle gradient at the bottom. The active step has a dark filled circle. Completed steps show a check. Center one form, at most 480 px wide, in the right panel.

| Step | What the user sees and does | Continue when |
|---|---|---|
| 1 · GitHub | Show the detected account with **Use this account** and **Switch account**. Offer **Connect GitHub** when needed. | The account can list accessible repositories. |
| 2 · Repository | Search by owner and name. Show the selected fork, base branch and where PRs will open. Detect the test command and allow edits. | The selected checkout is available and the target is explicit. |
| 3 · Checks | Verify the local runner, Omega model, Tirion, baseline tests, GitHub permissions and SonarQube project. Show progress per check, with **Fix** and **Retry** beside failures. | Only checks needed for the selected mode block launch. A local trial can proceed without PR write access or a connected SonarQube project. |
| 4 · Review | Summarize repository, branch, scope, time limit, model budget and write permissions. Offer **Edit** beside each section. Default to a five-minute trial on one module with local results only. | The user selects **Run 5-minute trial** or **Save and go to dashboard**. |

Back, refresh and sign-in return preserve the draft and current step. Editing a section returns to Review and reruns affected checks. **Save and exit** leaves a **Resume setup** action on Home. Keep credentials out of the draft, logs and CLI snippets.

**Trial result.** Show the baseline, one attempted mutation, the actual outcome and the saved checkpoint. If every mutation was caught, explain that existing tests caught all changes tried. If a check failed, link directly to the failed step. Offer **Configure night shift** after a successful trial. The trial is optional and has a separate run history entry.

## 3. The dashboard follows the shift

| Current state | Example headline | Primary action |
|---|---|---|
| Sample | See how Nibbles catches a missing test. | Connect repository |
| Incomplete setup | SonarQube still needs a project. | Resume setup |
| Ready | What should we test tonight? | Configure night shift |
| Running | Testing date boundaries in date-fns. | View live shift |
| Connection lost | Last update received at 2:14 AM. | Reconnect |
| Paused or interrupted | Progress saved after 84 mutations. | Resume shift |
| Completed or partial | 8 tests verified. 2 findings need review. | View report |

Use the most recent real state for the selected repository. A running or interrupted shift takes priority over an older report. Keep the previous report accessible in Reports. Selecting **Done reviewing** restores **Configure night shift** as the primary action.

### Start a shift

1. Open a compact configuration sheet from Home. Prefill the last successful settings. Show the repository, branch, scope, duration, budget and output mode. Keep exclusions, concurrency and retry limits under **Advanced**.
2. Offer **Trial** and **Night shift** presets. Night shift defaults to six hours. Show the expected local finish time, where the runner lives and what happens if it sleeps. Let users choose between local patches and draft PRs on the selected fork. Merging stays with the developer.
3. Recheck changed settings and show any blocking issue inline. Require SonarQube for a full night shift and verify write access before enabling draft PRs. **Start night shift** creates one run and opens its live view. Repeated clicks or a simultaneous CLI start attach to the same active shift for that repository. Closing the browser leaves the runner working.

### Monitor and recover

The live view shows elapsed time, last heartbeat, completed work, budget used and the latest checkpoint. The timeline groups events by function and shows what the **Investigator**, **Tirion** and **Verifier** did. Expand a row for the mutation, test output and timestamped logs. Keep automatic scrolling off while the user reads older entries.

| Situation | Behavior |
|---|---|
| User pauses | Finish the current safe step, persist progress and show **Resume shift**. A manual pause ends the current uninterrupted interval. |
| Browser loses contact | Keep the last known values with their timestamp. Reconnect to the runner before offering recovery. |
| Runner exits | Show the last completed step and the item in progress. Resume from disk, check for existing patches and PRs, and retry only unfinished work. |
| A test or integration fails | Retry within the configured limit. Record the reason, move independent work forward and list unresolved items under **Needs attention**. |
| User selects **End shift** | Explain what will be saved, confirm once and generate a partial report. Record actual runtime and remaining scope. |

A CLI launch prints an **Open live shift** link. In the browser, **CLI → Copy command** offers the current shift’s status, logs or report command. The two interfaces use the same run ID and event history. A refresh, page change or status check leaves the run untouched. Record human interventions separately so the report can show the actual uninterrupted duration.

## 4. Morning report and review

Lead with **what changed, what passed and what needs a decision**. List reviewable PRs or local patches first, followed by blocked findings, then run details. Include actual runtime, interruption history, scope, budget used, checks and a link to the timestamped log. Label partial reports and pending checks explicitly.

**Example interaction** · Select **Gaps found** → open `isWithinInterval` → inspect the temporary change → compare the proposed test → open the PR.

| Evidence shown in the finding | Example |
|---|---|
| Temporary change | The interval accepts a timestamp one millisecond past its end. |
| Original suite | Existing tests still pass with the temporary change. |
| New test | Assert that one millisecond past the end falls outside the interval. |
| Verification | The new test passes on the original and fails on the temporary change. |
| Review | Show the test-only diff, GitHub CI and SonarQube status for the same commit. Link to the PR when one exists. |

The temporary mutation stays in an isolated copy. Send only findings the proposed test can fix to Tirion within the retry limit. For expired credentials or provider outages, keep the draft blocked, name the affected service and offer **Reconnect** or **Retry check**. Leave the repair budget unchanged. Label a local-only result **Verified locally**. Only show **Ready for review** on a PR once verification, CI and SonarQube pass. If checks are pending, offer **View checks**. If there are no new tests, summarize the scope actually tested and any exclusions.

Back returns to the same filtered list, scroll position and selected row. A direct link to a finding includes its shift context. The report remains available after the next shift starts.

## 5. Responsive and accessibility checks

- At **1,023 px and below**, move the rail into a labeled horizontal navigation row. At **875 px**, stack the columns with urgent actions first. At **800 px**, collapse the onboarding sidebar into a compact step indicator. At **680 px**, use a 2 × 2 metric grid, stacked actions and 16 px gutters.
- At **375 px**, keep all five destinations reachable. Let long repository names wrap. Confine horizontal scrolling to code diffs and offer a unified diff on small screens.
- Give every control a visible keyboard focus ring. Move focus to the next setup heading, restore it after closing a sheet, and announce important state changes without reading every log line. Provide a table alternative to charts.
- Check the full journey with a keyboard, reduced motion and a narrow viewport. Verify that leaving the sample, refreshing setup, reconnecting after a browser disconnect and resuming a killed runner each preserve the correct state.

## Reference map

Open the [Radarix demo](https://radarix.aamn.dev/) and enter the sample workspace to compare the desktop dashboard. Use the layout dimensions and breakpoints in this document if the live site changes. The paths below are optional references for contributors with local Radarix worktrees under `~/repos`. The Nibbles labels, trial defaults and shift behavior are proposed product decisions.

| Radarix source | Pattern carried into Nibbles |
|---|---|
| `sprout/src/app/style.css` | Palette, DM Sans, shell dimensions, rounding and responsive breakpoints |
| `sprout/src/dashboard/Dashboard.tsx` and `sprout/src/activity/Activity.tsx` | Sample workspace, clickable metrics, chart filters, attention queue and recent history |
| `cw-ui/src/onboarding/Flow.tsx` and `cw-ui/src/onboarding/flow.css` | Split layout, numbered progress, mist treatment and mobile step indicator |
| `cw-ui/src/onboarding/Setup.tsx`, `cw-ui/src/onboarding/index.tsx` and `cw-ui/docs/onboarding.md` | Editable review, explicit launch, saved progress and separate sample path |
