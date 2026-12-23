import { lstatSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  acquireOwner,
  ensureDirectory,
  location,
  persist,
  privateDirectory,
  readPrivate,
  syncDirectory,
} from "../../storage/src/owner";
import {
  credentials,
  fromEnvironment,
  type Binding,
  type KeyStore,
} from "../../credentials/src";
import { generate, type Request } from "../../providers/src";
import { presets } from "../../providers/src/presets";
import type {
  ProviderInput,
  Profile,
  Role,
  SetupCommand,
  SetupInfo,
} from "../../setup/src/types";
import { command, endpoint, profile, state, type State } from "./schema";
import { referenced } from "./references";
export type { Binding };
export { ProviderRejection } from "../../providers/src";

export type Bindings = Record<Role, Binding>;
const initial = "00000000-0000-0000-0000-000000000000";
const empty = (): State => ({
  version: 1,
  revision: initial,
  step: 1,
  profiles: [],
  overrides: {},
});
function directory(home: string) {
  const root = location(home);
  ensureDirectory(root);
  const path = join(root, "setup");
  ensureDirectory(path);
  return path;
}
function read(home: string): State {
  const root = location(home),
    dir = join(root, "setup");
  if (!lstatSync(dir, { throwIfNoEntry: false })) return empty();
  privateDirectory(root);
  privateDirectory(dir);
  return load(dir);
}
function load(dir: string): State {
  const path = join(dir, "providers.json");
  if (!lstatSync(path, { throwIfNoEntry: false })) return empty();
  const data = state.safeParse(JSON.parse(readPrivate(path, 1048576)));
  if (!data.success) throw Error("Invalid provider settings");
  return data.data;
}
function store(dir: string, value: State) {
  const staged = join(dir, "settings-" + randomUUID());
  try {
    persist(staged, JSON.stringify(state.parse(value)));
    renameSync(staged, join(dir, "providers.json"));
    syncDirectory(dir);
  } finally {
    rmSync(staged, { force: true });
  }
}
function summary(value: State): SetupInfo {
  const { profiles, overrides, revision, step, repository, defaultId } = value;
  return {
    profiles: profiles.map(({ credential: _, ...p }) => p),
    overrides,
    revision,
    step,
    repository,
    defaultId,
    legacy: !defaultId && !!process.env.OMEGA_MODEL_API_KEY?.trim(),
  };
}
export function info(home: string): SetupInfo {
  try {
    return summary(read(home));
  } catch {
    return {
      ...summary(empty()),
      legacy: false,
      error:
        "Cannot read private provider settings. Check the Nibbles home and file permissions.",
    };
  }
}
class InputError extends Error {}
function find(data: State, id: string) {
  const p = data.profiles.find((p) => p.id === id);
  if (!p) throw new InputError("Provider not found.");
  return p;
}
function tested(data: State, id: string) {
  const p = find(data, id);
  if (!p.tested)
    throw new InputError("Test the provider connection before using it.");
  return p;
}
export function bindings(
  home: string,
  expectedRevision?: string,
): Bindings | undefined {
  const data = read(home);
  if (expectedRevision !== undefined && expectedRevision !== data.revision)
    throw Error("Provider settings changed. Run setup checks again.");
  if (!data.defaultId) return;
  const primary = tested(data, data.defaultId);
  const resolve = (role: Role) =>
    data.overrides[role] ? tested(data, data.overrides[role]!) : primary;
  return {
    planner: resolve("planner"),
    investigator: resolve("investigator"),
    engineer: resolve("engineer"),
    repair: resolve("repair"),
  };
}

// Publish the private checkpoint synchronously while credential changes are excluded.
export function withLaunchBindings<T>(
  home: string,
  revision: string,
  publish: (routes: Bindings) => T,
): T {
  const owner = acquireOwner(directory(home));
  try {
    const routes = bindings(home, revision);
    if (!routes) throw Error("Missing provider configuration");
    return publish(routes);
  } finally {
    owner.close();
  }
}

function assertUnused(home: string, binding: Binding) {
  let inUse: boolean;
  try {
    inUse = referenced(home, binding);
  } catch {
    throw new InputError(
      "Could not verify active repository checkpoints. The credential was kept.",
    );
  }
  if (inUse)
    throw new InputError(
      "A running or paused shift uses this credential. Finish or stop it before changing the key.",
    );
}

function makeBinding(input: ProviderInput, old?: Binding): Binding {
  const { kind, model, key } = input;
  const preset = presets[kind];
  const custom = kind === "custom";
  const baseUrl = custom ? endpoint(input.baseUrl ?? "") : preset.baseUrl;
  if (!baseUrl)
    throw new InputError(
      "Use an HTTPS endpoint or a local HTTP server. Omit credentials, query and fragment.",
    );
  if (!custom && input.baseUrl && endpoint(input.baseUrl) !== preset.baseUrl)
    throw new InputError("Use Custom endpoint for a different URL.");
  const name = custom ? input.name || preset.name : preset.name;
  const format = custom ? (input.format ?? preset.format) : preset.format;
  const auth = custom
    ? (input.auth ?? preset.auth)
    : kind === "ollama" && (key || (old?.kind === "ollama" && old.hasKey))
      ? "bearer"
      : preset.auth;
  const same =
    old &&
    old.kind === kind &&
    old.baseUrl === baseUrl &&
    old.auth === auth &&
    old.format === format;
  const p: Profile = {
    id: old?.id ?? randomUUID(),
    kind,
    model,
    name,
    format,
    auth,
    baseUrl,
    tested: false,
    hasKey: auth !== "none",
  };
  if (key && auth === "none")
    throw new InputError(
      "Choose an authentication method or clear the API key.",
    );
  const env = fromEnvironment(p);
  const credential =
    auth === "none"
      ? "none"
      : key
        ? randomUUID()
        : same
          ? old.credential
          : env
            ? "env"
            : undefined;
  if (!credential)
    throw new InputError("Enter a new API key for this endpoint.");
  const secret = key || (credential === "env" ? env : undefined);
  if (secret && [name, model, baseUrl].some((s) => s.includes(secret)))
    throw new InputError("Keep credentials out of provider details.");
  const checked = profile.safeParse({ ...p, credential });
  if (!checked.success)
    throw new InputError(
      "Check the API format, model, authentication and endpoint.",
    );
  return checked.data;
}

export function configuration(
  keyStore: KeyStore,
  transport?: Parameters<typeof generate>[3],
) {
  const vault = credentials(keyStore);
  async function complete(binding: Binding, req: Request, guard?: () => void) {
    const valid = profile.safeParse(binding);
    if (!valid.success) throw Error("Invalid provider profile");
    req.signal.throwIfAborted();
    const key = await vault.read(valid.data).catch(() => {
      throw Error("Provider credential unavailable");
    });
    guard?.();
    return generate(valid.data, key, req, transport);
  }
  async function configure(
    home: string,
    cmd: SetupCommand,
    signal: AbortSignal,
    active: () => boolean,
  ): Promise<SetupInfo> {
    const guard = () => {
      if (signal.aborted || !active())
        throw new InputError("Setup session expired. Reconnect and try again.");
    };
    let owner: ReturnType<typeof acquireOwner> | undefined;
    let fresh: Binding | undefined;
    try {
      guard();
      const parsed = command.safeParse(cmd);
      if (!parsed.success)
        throw new InputError(
          "Invalid setup request. Check the fields and remove secrets from provider labels and model names.",
        );
      const action = parsed.data;
      if (action.command === "read") return info(home);
      const path = directory(home);
      owner = acquireOwner(path);
      const data = load(path);
      let discard: Binding | undefined;
      let error: string | undefined;
      switch (action.command) {
        case "advance":
          data.step = action.step;
          if (action.repository !== undefined)
            data.repository = action.repository;
          break;
        case "save": {
          const { input } = action;
          const old = input.id ? find(data, input.id) : undefined;
          const updated = makeBinding(input, old);
          if (old && old.credential !== updated.credential) {
            assertUnused(home, old);
            discard = old;
          }
          if (input.key) {
            fresh = updated;
            try {
              await vault.put(updated, input.key);
            } catch {
              throw new InputError(
                "Cannot save the API key. Unlock your OS keychain or use the preset’s environment variable.",
              );
            }
          }
          if (old) {
            data.profiles[data.profiles.indexOf(old)] = updated;
          } else data.profiles.push(updated);
          data.defaultId ??= updated.id;
          break;
        }
        case "use":
          data.defaultId = tested(data, action.id).id;
          break;
        case "remove": {
          discard = find(data, action.id);
          assertUnused(home, discard);
          data.profiles = data.profiles.filter((p) => p.id !== action.id);
          if (data.defaultId === action.id)
            data.defaultId = (
              data.profiles.find((p) => p.tested) ?? data.profiles[0]
            )?.id;
          for (const [role, id] of Object.entries(data.overrides))
            if (id === action.id) delete data.overrides[role as Role];
          if (!data.defaultId) data.step = 2;
          break;
        }
        case "assign":
          for (const id of Object.values(action.overrides)) tested(data, id!);
          data.overrides = action.overrides;
          break;
        case "test": {
          const p = find(data, action.id);
          p.tested = false;
          try {
            const result = await complete(
              p,
              {
                system:
                  "Return only the exact JSON object requested, with no explanation.",
                prompt: 'Return {"ok":true}',
                maxOutputTokens: 512,
                signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
              },
              guard,
            );
            const output = JSON.parse(result.content);
            if (output?.ok !== true) throw Error();
            if (result.usage?.totalTokens === undefined)
              error =
                "The model responded without token usage. Choose a model that reports usage.";
            else p.tested = true;
          } catch {
            error =
              "Connection test failed. Check your API key, endpoint, model and JSON response support.";
          }
          break;
        }
      }
      guard();
      if (action.command !== "advance") data.revision = randomUUID();
      store(path, data);
      fresh = undefined;
      if (discard) {
        try {
          await vault.remove(discard);
        } catch {
          error =
            "Settings saved. Your OS keychain could not remove the previous credential.";
        }
      }
      return { ...summary(data), ...(error ? { error } : {}) };
    } catch (error) {
      if (fresh) await vault.remove(fresh).catch(() => {});
      return {
        ...info(home),
        error:
          error instanceof InputError
            ? error.message
            : "Could not update private settings. Check permissions or retry when setup is idle.",
      };
    } finally {
      owner?.close();
    }
  }
  return { configure, complete };
}
export const { configure, complete } = configuration(Bun.secrets);
