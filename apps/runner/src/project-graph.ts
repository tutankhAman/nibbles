import {
  complete,
  ProviderRejection,
  type Bindings,
} from "../../../packages/config/src";
import { presets } from "../../../packages/providers/src/presets";
import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { join } from "node:path";
import { digest } from "../../../packages/contracts/src/identity";
import {
  modelReserve,
  modelWindows,
} from "../../../packages/contracts/src/model-window";
import { AccountedRejection } from "../../../packages/contracts/src/rejection";
import { runTrialGraph } from "../../../packages/workflows/src/trial-graph";
import {
  metaTokens,
  type createMetaProvider,
} from "../../../packages/workflows/src/meta";
import { prepareRepositoryProposal } from "../../../packages/adapters/src/engineer/propose";
import {
  projectLimits,
  type AgentCall,
  type ProjectRun,
} from "../../web/src/setup/project";
import {
  saveFailures,
  runDirectory,
  saveRun,
} from "../../web/server/run-store";
import type { RepositoryLab, Change, DraftTest } from "../../web/server/quick";

type Options = NonNullable<Parameters<typeof runTrialGraph>[4]>;
type Cycle = {
  number: number;
  checkpoint?: Options["checkpoint"];
  candidates: number[];
  draft?: DraftTest & { index: number };
  verdict?: string;
  repaired?: boolean;
  replies: Record<string, string>;
  done?: boolean;
};
type State = {
  bindings?: Bindings;
  run: ProjectRun;
  changes: Change[];
  cycle: Cycle;
};
export type AgentDependencies = {
  complete?: typeof complete;
  provider: (
    key: string,
  ) => Pick<ReturnType<typeof createMetaProvider>, "generate">;
  prepare?: typeof prepareRepositoryProposal;
};
const fresh = (number: number): Cycle => ({
  number,
  candidates: [],
  replies: {},
});
const path = (home: string, id: string) =>
  join(runDirectory(home, id), "workflow.json");
export function loadWorkflow(home: string, id: string): State | undefined {
  const file = path(home, id);
  if (existsSync(file)) {
    const state = JSON.parse(readFileSync(file, "utf8")) as State;
    if (state.run.id !== id || state.run.ended)
      throw Error("Invalid checkpoint");
    return state;
  }
}
export function interruptPending(run: ProjectRun) {
  for (const call of run.calls ?? [])
    if (call.status === "pending") {
      call.status = "unconfirmed";
      call.reason = "interrupted";
      run.missingReceipt = true;
    }
}
export function projectGraph(
  home: string,
  key: string,
  run: ProjectRun,
  signal: AbortSignal,
  deps: AgentDependencies,
  previous?: State,
  selected?: Bindings,
) {
  const state: State = previous ?? {
    run,
    changes: [],
    cycle: fresh(1),
    bindings: selected,
  };
  const routes = state.bindings;
  const invoke = deps.complete ?? complete;
  const label = (role: AgentCall["role"]) => {
    const binding = routes?.[role];
    if (binding) return presets[binding.kind].name + " · " + binding.model;
    return role === "engineer" || role === "repair"
      ? "Tirion"
      : "Muse Ember 1.1";
  };
  const limits = projectLimits[run.preset];
  const calls = (run.calls ??= []);
  const log = (run.log ??= []);
  const verified = (run.verified ??= []);
  function save() {
    const file = path(home, run.id);
    writeFileSync(file + ".tmp", JSON.stringify(state), { mode: 0o600 });
    renameSync(file + ".tmp", file);
    saveRun(home, run);
  }
  function event(step: string, message: string) {
    run.activity = message;
    log.push({ at: Date.now(), step, message });
    save();
  }
  if (previous) {
    interruptPending(run);
    event("resume", "Runner restarted · restoring saved work");
  }
  function allowed(provider: keyof typeof modelReserve) {
    return (
      !signal.aborted &&
      !run.missingReceipt &&
      run.requests < limits.requests &&
      run.tokens + modelReserve[provider] <= limits.tokens &&
      Date.now() + modelWindows[provider].timeoutMs + 5000 < run.deadline
    );
  }
  async function request<
    T extends {
      usage?: {
        inputTokens?: number;
        outputTokens?: number;
        totalTokens?: number;
      };
    },
  >(
    role: AgentCall["role"],
    send: () => Promise<T>,
    accept: (response: T) => void,
  ) {
    // Preserve the existing reservation windows by task, independent of vendor.
    const provider =
      role === "engineer" || role === "repair" ? "tirion" : "meta";
    const binding = routes?.[role];
    if (!allowed(provider)) {
      event(
        role,
        run.missingReceipt
          ? "Skipped while awaiting usage confirmation"
          : "Skipped to stay within the time or model budget",
      );
      throw Error("Model budget exhausted");
    }
    const call: AgentCall = {
      role,
      provider: binding?.kind ?? provider,
      ...(binding ? { model: binding.model } : {}),
      started: Date.now(),
      status: "pending",
    };
    calls.push(call);
    run.requests++;
    event(
      role,
      provider === "tirion"
        ? label(role) + " is proposing a regression test"
        : "Omega " + role + " is consulting " + label(role),
    );
    let response: T | undefined;
    let usage: T["usage"];
    try {
      response = await send();
      usage = response.usage;
    } catch (error) {
      if (
        (error instanceof AccountedRejection && error.provider === provider) ||
        error instanceof ProviderRejection
      )
        usage = error.usage;
    }
    let counts: ReturnType<typeof metaTokens> = {};
    try {
      counts = metaTokens(usage);
    } catch {
      /* Invalid counts must not unlock the next request. */
    }
    const { inputTokens, outputTokens, totalTokens } = counts;
    const tokens =
      totalTokens ??
      (inputTokens !== undefined && outputTokens !== undefined
        ? inputTokens + outputTokens
        : undefined);
    call.ended = Date.now();
    if (tokens !== undefined && Number.isSafeInteger(tokens)) {
      Object.assign(call, { tokens, inputTokens, outputTokens });
      run.tokens += tokens;
      run.missingReceipt = false;
      call.status = response ? "received" : "rejected";
    } else {
      run.missingReceipt = true;
      call.status = "unconfirmed";
      call.reason = signal.aborted
        ? "interrupted"
        : response
          ? "incomplete counts"
          : "provider error";
    }
    if (response) accept(response);
    event(
      role,
      call.status === "unconfirmed"
        ? "No usage confirmation · model calls paused"
        : response
          ? "Usage recorded"
          : "Response rejected · usage recorded",
    );
    signal.throwIfAborted();
    if (!response) throw Error("Provider could not supply a result");
    return response;
  }
  async function workflow(lab: RepositoryLab) {
    // Rebuild the deterministic source iterator on restart. Never rerun committed mutations.
    for (const prior of state.changes) {
      const entry = await lab.queue.next();
      if (
        entry.done ||
        entry.value.file !== prior.file ||
        entry.value.offset !== prior.offset
      )
        throw Error("Mutation order changed");
    }
    let exhausted = false;
    async function next() {
      if (!exhausted) {
        signal.throwIfAborted();
        const item = await lab.queue.next();
        if (item.done) {
          exhausted = true;
          return;
        }
        return item.value;
      }
    }
    async function check(change: Change) {
      const { failedTests, ...finding } = await lab.test(change);
      const index = run.findings.length;
      if (failedTests?.length) saveFailures(home, run.id, index, failedTests);
      state.changes.push(change);
      run.findings.push(finding);
      return index;
    }
    async function cycle(c: Cycle) {
      const ref = (value: unknown) => digest(JSON.stringify(value));
      const input = JSON.stringify({
        repository: run.name
          .split("/")
          .pop()
          ?.replace(/[^\w.-]/g, ""),
        testFiles: run.tests,
        scope: "comparison boundaries",
        round: c.number,
      });
      const session = run.id + "-" + c.number;
      const provider: Parameters<typeof runTrialGraph>[2] = {
        id: routes ? "configured" : "meta",
        supports: ["text"],
        async generate(req) {
          const role = req.agent.id === "planner" ? "planner" : "investigator";
          if (c.replies[role]) return { content: c.replies[role] };
          const binding = routes?.[role];
          const reply = await request(
            role,
            () =>
              binding
                ? invoke(binding, {
                    system: req.messages
                      .filter((m) => m.role === "system")
                      .map((m) => m.content)
                      .join("\n"),
                    prompt: String(req.messages.at(-1)?.content),
                    signal: AbortSignal.any([
                      signal,
                      AbortSignal.timeout(modelWindows.meta.timeoutMs),
                    ]),
                    maxOutputTokens: 256,
                  })
                : deps
                    .provider(key)
                    .generate({ ...req, signal, maxOutputTokens: 256 }),
            (res) => {
              if (
                typeof res.content === "string" &&
                /^(boundary|comparison|calendar|conversion|NONE|[1-9]|1[0-2])$/.test(
                  res.content.trim(),
                )
              )
                c.replies[role] = res.content.trim();
            },
          );
          if (!c.replies[role]) throw Error("Invalid decision");
          return { content: c.replies[role], usage: reply.usage };
        },
      };
      async function propose(index: number, feedback?: string) {
        const change = state.changes[index];
        const context = await lab.context(change);
        if (!context) throw Error("No test context");
        const { line, before, after } = change;
        const role = feedback && routes ? "repair" : "engineer";
        const binding = routes?.[role];
        const send = (deps.prepare ?? prepareRepositoryProposal)(
          { ...context, line, before, after, feedback },
          {
            signal,
            complete: binding
              ? (prompt, schema) =>
                  invoke(binding, {
                    system:
                      "Return only a JSON object matching this schema. No tools, Markdown or additional content. " +
                      schema,
                    prompt,
                    maxOutputTokens: 2048,
                    signal: AbortSignal.any([
                      signal,
                      AbortSignal.timeout(modelWindows.tirion.timeoutMs),
                    ]),
                  })
              : undefined,
          },
        );
        await request(role, send, ({ title, block }) => {
          c.verdict = undefined;
          if (feedback) c.repaired = true;
          c.draft = { title, block, index, file: context.file };
        });
      }
      await runTrialGraph(
        input,
        session,
        provider,
        {
          async scan(focus) {
            event("scan", "Scanning for surviving mutations · " + focus);
            while (c.candidates.length < 3) {
              const change = await next();
              if (!change) break;
              const index = await check(change);
              if (
                run.findings[index].outcome === "Survived" &&
                (await lab.context(change))
              )
                c.candidates.push(index);
              save();
              if (
                c.candidates.length &&
                (Date.now() + 145000 > run.deadline ||
                  run.findings.length % 8 === 0)
              )
                break;
            }
            const rank = (i: number) => {
              const { before, file } = state.changes[i];
              if (focus === "calendar")
                return /date|time|day|year/i.test(file) ? 0 : 1;
              if (focus === "conversion")
                return /parse|convert|format/i.test(file) ? 0 : 1;
              return /[<>]/.test(before) === (focus === "boundary") ? 0 : 1;
            };
            c.candidates.sort((a, b) => rank(a) - rank(b));
            const candidates = c.candidates.map((i) => {
              const m = state.changes[i];
              return (
                "#" +
                (i + 1) +
                " " +
                m.file.replace(/[^a-zA-Z0-9_./-]/g, "_").slice(-155) +
                ":" +
                m.line +
                " " +
                m.before +
                " to " +
                m.after
              );
            });
            event(
              "scan",
              candidates.length + " eligible survivors for investigation",
            );
            return { ref: ref(candidates), candidates };
          },
          async engineer(choice) {
            if (choice === null) {
              event(
                "engineer",
                "No eligible survivor · " + label("engineer") + " skipped",
              );
              return ref(null);
            }
            const index = c.candidates[choice];
            event(
              "investigator",
              "Selected mutation #" + (index + 1) + " for " + label("engineer"),
            );
            if (!c.draft) {
              await propose(index);
            }
            return ref(c.draft);
          },
          async verify() {
            while (c.draft) {
              if (c.verdict) {
                if (
                  c.verdict === "verified" ||
                  c.repaired ||
                  !allowed("tirion")
                )
                  break;
                event(
                  "engineer",
                  "Returning verification feedback to " +
                    label("repair") +
                    " for one repair",
                );
                await propose(
                  c.draft.index,
                  c.verdict + " on previous proposal: " + c.draft.block,
                );
                continue;
              }
              event(
                "verify",
                "Checking the new assertion on original and changed code",
              );
              c.verdict = await lab.verify(
                state.changes[c.draft.index],
                c.draft,
              );
              event("verify", "Regression test · " + c.verdict);
            }
            return ref(c.verdict ?? "no proposal");
          },
          async publish() {
            if (
              c.draft &&
              c.verdict === "verified" &&
              !verified.some((t) => t.index === c.draft!.index)
            )
              verified.push(c.draft);
            event(
              "publish",
              c.verdict === "verified"
                ? "Verified test saved for review"
                : "Study saved without a verified test",
            );
            return ref(verified);
          },
        },
        {
          signal,
          checkpoint: c.checkpoint,
          onCheckpoint(checkpoint) {
            c.checkpoint = checkpoint;
            run.checkpoint = checkpoint.completedNodeIds.at(-1);
            save();
          },
        },
      );
    }
    while (!state.cycle.done) {
      if (state.cycle.checkpoint?.completedNodeIds.at(-1) === "final") {
        // A shutdown may have happened between Omega completion and advancing the round.
        if (
          run.requests + 3 <= limits.requests &&
          allowed("tirion") &&
          state.cycle.candidates.length
        )
          state.cycle = fresh(state.cycle.number + 1);
        else {
          state.cycle.done = true;
          save();
          break;
        }
      }
      try {
        await cycle(state.cycle);
      } catch {
        signal.throwIfAborted();
        event(
          "hold",
          run.missingReceipt
            ? "Usage unconfirmed · continuing local tests"
            : "Agent stage unavailable or budget reached · continuing local tests",
        );
        state.cycle.done = true;
        save();
        break;
      }
      if (
        !exhausted &&
        state.cycle.candidates.length > 0 &&
        run.requests + 3 <= limits.requests &&
        allowed("tirion")
      )
        state.cycle = fresh(state.cycle.number + 1);
      else state.cycle.done = true;
      save();
    }
    if (!exhausted) event("local", "Checking remaining comparisons locally");
    for (let change = await next(); change; change = await next()) {
      await check(change);
      save();
    }
  }
  return { workflow, event, save };
}

// Exercise the same SDK graph and checkpoint callback without a provider request,
// a repository checkout, or any writes to the user's shift history.
export async function omegaReady(): Promise<boolean> {
  const ref = digest("readiness");
  let saved = false;
  try {
    const result = await runTrialGraph(
      "offline readiness",
      crypto.randomUUID(),
      {
        id: "offline",
        supports: ["text"],
        async generate({ agent }) {
          return { content: agent.id === "planner" ? "comparison" : "NONE" };
        },
      },
      {
        async scan() {
          return { ref, candidates: [] };
        },
        async engineer() {
          return ref;
        },
        async verify() {
          return ref;
        },
        async publish() {
          return ref;
        },
      },
      {
        signal: AbortSignal.timeout(4000),
        onCheckpoint(cp) {
          if (cp.completedNodeIds.includes("publish")) saved = true;
        },
      },
    );
    return result.status === "succeeded" && result.ref === ref && saved;
  } catch {
    return false;
  }
}
