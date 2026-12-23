import { createHash } from "node:crypto";
import { presets } from "../../providers/src/presets";
import type { Profile } from "../../setup/src/types";

export type KeyStore = Pick<typeof Bun.secrets, "set" | "delete" | "get">;
// Credential is an opaque keychain account version, "env", or "none".
export type Binding = Profile & { credential: string };

function account(profile: Binding) {
  // Endpoint, format and authentication changes can never reuse a stored secret,
  // even after hand-editing the private profile or an interrupted job file.
  const { kind, id, credential, baseUrl, auth, format } = profile;
  const name = createHash("sha256")
    .update(JSON.stringify([kind, id, credential, baseUrl, auth, format]))
    .digest("hex");
  return { service: "ai.nibbles.provider", name };
}

export function fromEnvironment(profile: Profile) {
  const preset = presets[profile.kind];
  if (
    !preset.env ||
    profile.baseUrl !== preset.baseUrl ||
    profile.auth !== preset.auth ||
    profile.format !== preset.format
  )
    return;
  return process.env[preset.env]?.trim() || undefined;
}

export function credentials(store: KeyStore = Bun.secrets) {
  return {
    async put(profile: Binding, value: string) {
      await store.set({ ...account(profile), value });
    },
    async remove(profile: Binding) {
      if (profile.credential !== "env" && profile.credential !== "none")
        await store.delete(account(profile));
    },
    async read(profile: Binding) {
      if (profile.credential === "none" && profile.auth === "none") return;
      const value =
        profile.credential === "env"
          ? fromEnvironment(profile)
          : await store.get(account(profile));
      if (!value) throw Error("Missing provider credential");
      return value;
    },
  };
}
