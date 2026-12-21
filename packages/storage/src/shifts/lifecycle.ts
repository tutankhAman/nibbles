export type State =
  | "preparing"
  | "running"
  | "pausing"
  | "paused"
  | "recovering"
  | "draining"
  | "completed"
  | "partial"
  | "failed";
export type Stop =
  | "user"
  | "deadline"
  | "budget"
  | "storage"
  | "preflight"
  | "scope"
  | "worker"
  | "clock";
export type Action = "pause" | "resume" | "end";
export type Transition =
  | Action
  | Stop
  | "incompatible"
  | "prepared"
  | "boundary"
  | "restart"
  | "finish";
export type Lifecycle = {
  state: State;
  desired: "run" | "pause" | "end";
  reason: Stop | null;
};
export const initial: Lifecycle = {
  state: "preparing",
  desired: "run",
  reason: null,
};
const paused: Lifecycle = { state: "paused", desired: "pause", reason: null };

export function isFinal(state: State) {
  return state === "completed" || state === "partial" || state === "failed";
}

export class TransitionError extends Error {
  constructor() {
    super("Shift state changed");
  }
}

function requested(current: Lifecycle, action: Transition): Lifecycle {
  switch (action) {
    case "prepared":
      if (current.state !== "preparing" && current.state !== "recovering")
        throw new TransitionError();
      return { ...initial, state: "running" };
    case "incompatible":
      if (current.desired !== "run") throw new TransitionError();
      return { ...paused };
    case "pause":
      if (current.desired !== "run") throw new TransitionError();
      return { ...paused, state: "pausing" };
    case "resume":
      if (current.state !== "paused") throw new TransitionError();
      return { ...initial, state: "recovering" };
    case "boundary":
      if (current.state !== "pausing") throw new TransitionError();
      return { ...paused };
    case "restart":
      if (current.desired === "pause") return { ...paused };
      return current.state === "preparing"
        ? { ...initial }
        : { ...initial, state: "recovering" };
    case "finish":
      throw new TransitionError();
    default:
      return {
        state: "draining",
        desired: "end",
        reason: action === "end" ? "user" : action,
      };
  }
}

type Totals = { accepted: number; blocked: number; cleanupFailed?: boolean };
function verdict(
  reason: Stop | null,
  { accepted, blocked, cleanupFailed }: Totals,
): State {
  if (cleanupFailed) return "failed";
  if (!accepted && !blocked && (reason === "user" || reason === "deadline"))
    return "partial";
  if (!accepted) return "failed";
  if (reason === "scope" && !blocked) return "completed";
  return "partial";
}

export function advance(
  current: Lifecycle,
  action: Transition,
  totals?: Totals,
): Lifecycle {
  if (isFinal(current.state)) throw new TransitionError();
  if (current.state !== "draining") return requested(current, action);
  if (action === "restart" || action === "deadline") return current;
  if (action !== "finish" || !totals) throw new TransitionError();
  return { ...current, state: verdict(current.reason, totals) };
}
