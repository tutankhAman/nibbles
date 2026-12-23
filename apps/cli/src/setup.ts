import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import type { SetupInfo } from "../../../packages/setup/src/types";
import type { SetupReply } from "../../web/server/setup";
import { dashboardService } from "./dashboard-service";
import {
  add,
  assign,
  guided,
  selectProfile,
  SetupProblem,
  showDoctor,
  showProfiles,
  testNotice,
  yes,
  type Wizard,
  type Prompt,
} from "./wizard";

type IO = {
  signal: AbortSignal;
  dataRoot: string;
  out: (message: string) => void;
  progress: (message: string) => void;
};

// Suppress readline's entire echo stream for secrets, including cursor redraws.
// A fresh interface per question keeps provider keys out of command history.
export function terminal(
  signal: AbortSignal,
  {
    stdin,
    stderr,
  }: {
    stdin: NodeJS.ReadableStream & { isTTY?: boolean };
    stderr: NodeJS.WritableStream & { isTTY?: boolean };
  } = process,
): Prompt {
  return async (label, hidden = false) => {
    signal.throwIfAborted();
    if (!stdin.isTTY || !stderr.isTTY)
      throw new SetupProblem("Use an interactive terminal for this command.");
    const output = hidden
      ? new Writable({
          write(_chunk, _enc, next) {
            next();
          },
        })
      : stderr;
    const input = createInterface({
      input: stdin,
      output,
      terminal: true,
      historySize: 0,
    });
    try {
      if (hidden) stderr.write(label + " (hidden) › ");
      const answer = await new Promise<string>((resolve, reject) => {
        const stop = () => input.close();
        signal.addEventListener("abort", stop, { once: true });
        input.once("SIGINT", stop);
        input.once("close", () => {
          signal.removeEventListener("abort", stop);
          reject(new SetupProblem("Cancelled."));
        });
        input.question(hidden ? "" : label + " › ", resolve);
      });
      return answer.trim();
    } finally {
      input.close();
      if (hidden) stderr.write("\n");
    }
  };
}

export async function setupCLI(
  args: string[],
  io: IO,
  ask = terminal(io.signal),
) {
  const json = args.includes("--json");
  const [name, action, id, ...extra] = args.filter((a) => a !== "--json");
  const invalid = () => {
    throw new SetupProblem(
      "Invalid setup arguments. Run bun run nibbles --help.",
    );
  };
  const write = json ? io.progress : io.out;
  try {
    if (
      extra.length ||
      args.indexOf("--json") !== args.lastIndexOf("--json") ||
      (name !== "providers" && action)
    )
      invalid();
    const service = dashboardService({
      ...io,
      toolchain: resolve("tools/mutation"),
    });
    try {
      const send = (body: unknown) =>
        service.dispatch(
          { op: "setup", body },
          io.signal,
          () => !io.signal.aborted,
        );
      const w: Wizard = {
        write,
        ask,
        async setup(command) {
          const state = (await send({
            action: "onboarding",
            ...command,
          })) as SetupInfo;
          if (state.error) throw new SetupProblem(state.error);
          return state;
        },
        request: (body) => send(body) as Promise<SetupReply>,
      };
      if (name === "run" || name === "setup") {
        if (json) invalid();
        await guided(w, name === "run");
        return 0;
      }
      let state = await w.setup({
        command: name === "doctor" ? "doctor" : "read",
      });
      if (name === "providers" && action) {
        if (action === "add" && !id) state = await add(w, state);
        else if (action === "assign" && !id) state = await assign(w, state);
        else if (["use", "remove", "test", "edit"].includes(action)) {
          const selected = await selectProfile(w, state, id);
          if (action === "edit")
            state = await add(
              w,
              state,
              state.profiles.find((p) => p.id === selected),
            );
          else if (action === "use")
            state = await w.setup({ command: "use", id: selected });
          else if (
            await yes(
              w.ask,
              action === "test"
                ? testNotice
                : "Remove the provider and its saved credential?",
            )
          ) {
            state = await w.setup({
              command: action === "test" ? "test" : "remove",
              id: selected,
            });
          } else throw new SetupProblem("Cancelled.");
        } else invalid();
      }
      if (json || name === "config")
        io.out(JSON.stringify(state, null, json ? undefined : 2));
      else if (name === "doctor") showDoctor(state, write);
      else showProfiles(state, write);
      return name === "doctor" &&
        state.diagnostics?.some((d) => !d.ok && d.name !== "GitHub CLI")
        ? 1
        : 0;
    } finally {
      await service.dispose();
    }
  } catch (e) {
    const error =
      e instanceof SetupProblem
        ? e.message
        : "Setup unavailable. Check your private NIBBLES_HOME directory and retry.";
    if (json) io.out(JSON.stringify({ error }));
    else io.progress("Nibbles · " + error);
    return 1;
  }
}
