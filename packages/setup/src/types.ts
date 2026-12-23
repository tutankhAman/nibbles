export const kinds = [
  "openai",
  "anthropic",
  "gemini",
  "meta",
  "openrouter",
  "groq",
  "mistral",
  "ollama",
  "custom",
] as const;
export type Kind = (typeof kinds)[number];
export const roles = ["planner", "investigator", "engineer", "repair"] as const;
export type Role = (typeof roles)[number];
export type Profile = {
  id: string;
  kind: Kind;
  model: string;
  name: string;
  baseUrl: string;
  format: "chat" | "responses" | "messages" | "gemini";
  auth: "bearer" | "x-api-key" | "none" | "google";
  tested: boolean;
  hasKey: boolean;
};
export type ProviderInput = Pick<Profile, "kind" | "model"> &
  Partial<Pick<Profile, "id" | "name" | "baseUrl" | "format" | "auth">> & {
    key?: string;
  };
export type Diagnostic = {
  name: string;
  ok: boolean;
  detail: string;
  fix?: string;
};
export type SetupInfo = {
  profiles: Profile[];
  defaultId?: string;
  overrides: Partial<Record<Role, string>>;
  revision: string;
  step: number;
  repository?: string;
  diagnostics?: Diagnostic[];
  error?: string;
  legacy: boolean;
};
export type SetupCommand =
  | { command: "read" | "doctor" | "prepare" | "startRunner" }
  | { command: "save"; input: ProviderInput }
  | { command: "test" | "use" | "remove"; id: string }
  | { command: "assign"; overrides: SetupInfo["overrides"] }
  | { command: "advance"; step: number; repository?: string };
export type Onboarding = (
  command: SetupCommand,
  signal: AbortSignal,
) => Promise<SetupInfo>;
