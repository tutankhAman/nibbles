# Nibbles · Problem statement

A test suite can pass even when the code would accept an invalid input. Developers rarely have time to check which behavioral mistakes their tests would catch. Nibbles takes that recurring job overnight and gives the maintainer a test they can inspect, reproduce and decide whether to merge.

## What to build

Build a local CLI and dashboard backed by one persistent Omega workflow. The user chooses a repository, a test scope, spending limits and an output mode. The agents must discover real test gaps, propose targeted tests, verify them independently and leave a morning report. Start with a personal fork of date-fns and its Vitest suite.

For example, a function accepts timestamps inside an inclusive interval. Temporarily remove its upper-bound check in an isolated copy. If existing tests still pass, ask Tirion for a test just beyond the end. Accept the test only if it passes on the original implementation and fails at the intended assertion on the changed copy. If existing tests already catch the change, preserve that outcome and move on.

## Required technologies

| Tool | Development and runtime responsibilities | Evidence |
|---|---|---|
| Tirion | Use it as the primary coding agent to build Nibbles. During a shift, Omega delegates test edits and repairs to Tirion. | Real build footage, linked changes and redacted task outcomes. Disclose other coding assistants in the README. |
| Omega | Run the planner, investigator, test engineer, verifier and publisher. Persist handoffs, checkpoints, completed operations and restart state. | Ordered run log and a live interruption that resumes without repeating committed work. |
| SonarQube Cloud | Keep the event gate unchanged and passing on Nibbles’ main branch. Use real target findings to prioritize work and check the generated revision before review. | Public Nibbles analysis link, issue and fix evidence, and separate check links for target PRs. |

## What a developer must be able to trust

- The original suite and the patch both pass on clean code. The new test detects the specific mistake that the existing tests missed. Timeouts, flaky behavior and ambiguous failures stay visible and unverified.
- Temporary production changes stay in isolated workspaces. Only approved test files can enter a patch. A draft PR targets the selected fork. CI and SonarQube must pass for its current revision before it is labeled ready. A developer decides what to merge.
- The CLI and browser see the same run. Closing either client leaves the runner working. After a crash, resume unfinished work, reconcile uncertain writes and avoid duplicate PRs or repeated completed steps.
- The report links to evidence for each claim and names failures, exclusions, costs and decisions. Keep examples separate from real runs.

## Night Shift submission requirements

The event runs December 17–23, 2026. Submissions close December 23 at 11:59 PM IST. Create the project, agents and SonarQube project during the event. Every participant must register. Use authorized personal or open-source material and keep employer code, data and credentials out of the project.

- Publish a new public GitHub repository with an open-source license, setup and run instructions, tool disclosures and no secrets.
- Supply a passing SonarQube Cloud project link for the submission repository’s main branch.
- Record **at least six consecutive hours of genuine unattended work** during the event. Preserve timestamped evidence. Answering an agent counts as intervention. Keep separate attempts distinct.
- Submit a video of **three minutes or less** showing Tirion building the project, Omega agents working, the log, the quality gate and a genuine stop and restart. Keep the crash demonstration separate from the qualifying interval. Judges may reproduce it.
- Complete the Tirion and Omega feedback form. Fabricated logs, staged demonstrations and recycled projects disqualify a submission.

The organizers award 25 points for Tirion and SonarQube, 25 for Omega, 20 for integration, 20 for real-world trust and 10 for the video. Integration breaks ties. The morning report is a separate bonus.

## Where to continue

Read the [architecture](<architecture and technicalities.md>) for technical boundaries, the [UI and UX flow](<ui-and-ux flow.md>) for the journeys and the [implementation plan](<implementation plan.md>) for phase deliverables, tests and PR requirements.

Official sources · [Challenge](https://www.wemakedevs.org/hackathons/nightshift#challenge) · [Rules](https://www.wemakedevs.org/hackathons/nightshift/rules) · [Schedule](https://www.wemakedevs.org/hackathons/nightshift/schedule) · [Judging](https://www.wemakedevs.org/hackathons/nightshift#judging) · [FAQ](https://www.wemakedevs.org/hackathons/nightshift#faq)
