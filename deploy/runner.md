# Optional runner supervision

Choose **one** supervisor per data directory. These examples launch only the controller. It recovers pending work on restart. A new trial always requires an explicit command.

## Prepare the account

1. Use a trusted checkout and a non-root login that can reach Docker, Git and an authenticated Tirion CLI. Check that `/ABS/PATH/bun --version` prints `1.5.0`. Keep the machine awake and the user session active.
2. Replace every example path in your local copy and the commands below. Use literal absolute paths without spaces or shell variables. Set `HOME` to the actual login home. Each tool path in `PATH` points to a trusted directory containing its executable.
3. Outside the checkout, create `/absolute/private` with mode `0700`. Use a private editor to create `runner.env` there with mode `0600` and just the `OMEGA_MODEL_API_KEY` assignment. Keep the key out of commands, service definitions, logs and recordings. The service clears inherited variables and skips automatic dotenv loading.
4. From the checkout, use the same paths in each client terminal. Prepare the cache once per device.

```sh
export PATH=/ABS/PATH:/absolute/docker/bin:/absolute/git/bin:/absolute/tirion/bin:/usr/bin:/bin
export NIBBLES_HOME=/absolute/private/nibbles
bun install --frozen-lockfile
bun run nibbles prepare
```

## Linux

Save a private, edited copy of [the user unit](nibbles.service.example) at `~/.config/systemd/user/nibbles.service`. Validate it before opting in.

```sh
systemd-analyze --user verify "$HOME/.config/systemd/user/nibbles.service"
systemctl --user daemon-reload
systemctl --user enable --now nibbles.service
```

Failed starts retry after 30 seconds, with three starts allowed per five minutes. After fixing the cause, use `systemctl --user reset-failed nibbles.service` and `systemctl --user start nibbles.service`. **Before the manual demo**, run `systemctl --user disable --now nibbles.service` and confirm `systemctl --user is-active nibbles.service` reports inactive.

## macOS

Save a private, edited copy of [the LaunchAgent](dev.nibbles.runner.plist.example) at `~/Library/LaunchAgents/dev.nibbles.runner.plist`. In the logged-in GUI session, validate it and opt in.

```sh
plutil -lint "$HOME/Library/LaunchAgents/dev.nibbles.runner.plist"
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/dev.nibbles.runner.plist"
```

Launchd throttles rapid failure restarts to 30 seconds. **Before the manual demo** or to stop recurring failures, run `launchctl bootout "gui/$(id -u)/dev.nibbles.runner"`. Confirm `launchctl print "gui/$(id -u)/dev.nibbles.runner"` can no longer find the job. Move the plist out of LaunchAgents to keep it unloaded across logins.

## Upgrading the runner

Keep the CLI and runner on the same revision. The current runner uses protocol 4 for zone selection and local rechecks. A mismatched CLI reports an unavailable runner without contacting the old port. Use the matching CLI to inspect the old runner until you stop its supervisor.

1. Before replacing a build that used the original source as its plan base, check `status --json` with that build. Finish the shift or explicitly `end <id>` and wait for a non-null `ended`. Pausing preserves the original plan and deadline. It does not make the shift eligible to continue on a different base.
2. Stop the supervisor. Use the original CLI to reconcile pending writes and create a [restorable backup](../docs/usage.md#backup-and-restore). Preserve the original checkout and backup. The new runner, backup and reconciliation commands refuse to upgrade an unfinished original-base shift, leaving the old build able to read it.
3. Restart from the updated checkout with the same private directory. Confirm `health`, `status` and `history`. The first upgrade saves a snapshot before moving to vault schema 16. Schema 14 separated the fork revision from the study source. Schema 15 indexes held model requests and blocked slots. Schema 16 extends the index to cover unpaid fork outages. Completed records retain their original fingerprints.

**Rollback.** Keep the upgraded home intact. To read old work with an earlier release, restore the pre-upgrade backup into a fresh home with its original CLI. Older releases reject schema 16. A development build that recorded fork-based plans under schema 13 also needs the new reader. Check for later activity and reconcile external writes before any change of home. Never run two controllers against the same work.

Use the original local Docker context and home during recovery. The runner pins the Docker daemon before launching workers and checks it again before claiming cleanup. Connect the original daemon if a context switch prevents recovery. For shifts started before the daemon was recorded, select the original context before the first restart. An old snapshot cannot identify an unrecorded daemon. Keep the private `worker-daemons` directory with the vault.

If the controller stops while writing the final backup, its successor retries before accepting another shift. A crash just after publication can leave two valid archives. The completed shift and its model calls stay committed.

## Readiness and manual recovery

Use `bun run nibbles health` to check readiness and the runner PID. Use `bun run nibbles status` to inspect the shift. Both services discard process output. A normal stop sends SIGTERM and preserves active work for recovery.

For the demo, stop the supervisor as above and wait for health to report no active runner. In **both** terminals, run `export NIBBLES_HOME=/absolute/private/demo` to isolate the demonstration. Prepare that cache once with `bun run nibbles prepare`. In terminal A, run the controller from the checkout.

```sh
/usr/bin/env -i HOME="$HOME" PATH="$PATH" NIBBLES_HOME="$NIBBLES_HOME" /ABS/PATH/bun --no-install --no-env-file --env-file=/absolute/private/runner.env apps/cli/src/nibbles.ts runner
```

In terminal B, check health and status again using the same data directory. Once ready and idle, deliberately start one five-minute trial. This uses live providers and may incur charges.

```sh
bun run nibbles start --live --module isWithinInterval
```

Wait for a completed job and another in progress. Note the shift ID and completed work. Recheck the PID against terminal A and send SIGKILL only to that runner. Repeat the terminal A command without issuing another start. Confirm health shows a new PID and status retains the same shift and completed work. Stop the manual runner with SIGTERM before enabling supervision again.
