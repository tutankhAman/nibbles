# Nibbles

Nibbles helps maintainers find behavior their tests would miss. The first target is a [personal fork of date-fns](https://github.com/tutankhAman/date-fns). The planned workflow proposes a test and checks it on both the original code and a temporary mutation. A human decides what to merge.

## Start here

This revision implements the preflight guard and a two-agent Omega handoff. It does not edit the fork or start an unattended shift.

Use Bun 1.5.0 and Node 26 for the TypeScript toolchain. Run the following from the repository root.

```sh
bun --version
bun install --frozen-lockfile
bun run format:check
bun run lint
bun run typecheck
bun test --coverage --coverage-reporter=lcov --coverage-reporter=text
bun run test:integration
bun run build
```

The offline tests exercise the actual Omega SDK with injected responses. They require no API keys. The CLI entry point is also available as `bun dist/handoff.js` after building. Keep the installed workspace dependencies beside it.

## Check the live handoff

Copy [.env.example](.env.example) to a new, private `.env.local` and set `OMEGA_MODEL_API_KEY` to a [Meta Model API](https://dev.meta.ai/) key. Alternatively, export that variable in your shell. This explicit command can incur model charges.

```sh
bun run handoff --live
```

The planner chooses a date function. The investigator receives its name and suggests one boundary case. Look for the ordered stages, real timestamps and `result.ok`. The function and dates vary. This development check tests the local runtime and provider connection. Its suggestion still needs independent testing.

Each invocation permits two requests to Muse Ember 1.1 with minimal reasoning, at most 256 output tokens per request and a 15-second timeout per call. A failed or malformed response stops the handoff. If the command fails, check the Bun version, the opt-in flag and your local key before making another paid attempt. The standalone Omega CLI is optional. This workspace pins the 1.9.0 SDK.

## Checks and tools

[GitHub Actions](https://github.com/tutankhAman/nibbles/actions/workflows/checks.yml) tests and builds the checked-out revision. A separate job uses the repository's `SONAR_TOKEN` secret and LCOV to run [SonarQube Cloud](https://sonarcloud.io/dashboard?id=tutankhAman_nibbles) for main and same-repository pull requests. External forks receive no analysis token.

Tirion is the primary coding agent, using GPT-6.3 Astra at medium effort through the Codex provider. Omega runs the agents with Muse Ember 1.1. Codex coordinates implementation, configuration, reviews, verification and fixes. Pstack guides the delivery process. CodeRabbit reviews PRs when available.

Read the [problem](context/problem.md), [design](<context/architecture and technicalities.md>), [user journey](<context/ui-and-ux flow.md>) and [delivery plan](<context/implementation plan.md>) for the intended scope. See the [MIT license](LICENSE).
