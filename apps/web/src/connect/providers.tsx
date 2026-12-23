import { useState, useRef, type FormEvent } from "react";
import {
  ArrowUpRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Plus,
  ShieldCheck,
} from "lucide-react";
import { presets } from "../../../../packages/providers/src/presets";
import {
  kinds,
  roles,
  type Profile,
  type Kind,
  type ProviderInput,
  type SetupInfo,
} from "../../../../packages/setup/src/types";
import type { SetupControl } from "./onboarding";

type Props = { control: SetupControl };
const charge = "Testing sends a small model request that may incur charges.";
function Editor({
  control,
  profile,
  onDone,
  onCancel,
}: { profile?: Profile; onDone: () => void; onCancel?: () => void } & Props) {
  const [kind, setKind] = useState<Kind>(profile?.kind ?? "openai");
  const [auth, setAuth] = useState<Profile["auth"]>(profile?.auth ?? "bearer");
  const [visible, setVisible] = useState(false);
  const secret = useRef<HTMLInputElement>(null);
  const preset = presets[kind];
  const custom = kind === "custom";
  const { run, info, busy } = control;
  function clearSecret() {
    if (secret.current) secret.current.value = "";
    setVisible(false);
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fields = new FormData(e.currentTarget);
    const field = (key: string) => String(fields.get(key) ?? "").trim();
    const key = secret.current?.value.trim();
    clearSecret();
    const input: ProviderInput = {
      kind,
      model: field("model"),
      ...(profile ? { id: profile.id } : {}),
      ...(key ? { key } : {}),
      ...(custom
        ? {
            name: field("name"),
            baseUrl: field("baseUrl"),
            auth,
            format: field("format") as Profile["format"],
          }
        : {}),
    };
    const shouldTest =
      (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ===
      "test";
    const saved = await run({ command: "save", input });
    if (!saved) return;
    // Only test the record this editor saved, even if another client added
    // a profile since this form was opened.
    const matches = saved.profiles.filter(
      (p) =>
        p.kind === kind &&
        p.model === input.model &&
        (profile
          ? p.id === profile.id
          : !info.profiles.some((old) => old.id === p.id)),
    );
    const id = matches.length === 1 ? matches[0].id : undefined;
    onDone();
    if (shouldTest && id) await run({ command: "test", id });
  }
  return (
    <form className="provider-stack" autoComplete="off" onSubmit={submit}>
      <fieldset className="provider-stack" disabled={!!busy}>
        <label className="setup-field">
          Provider
          <select
            value={kind}
            disabled={!!profile}
            onChange={(e) => {
              clearSecret();
              setKind(e.target.value as Kind);
              setAuth("bearer");
            }}
          >
            {kinds.map((k) => (
              <option key={k} value={k}>
                {presets[k].name}
              </option>
            ))}
          </select>
        </label>
        {custom && (
          <>
            <label className="setup-field">
              Display name
              <input
                required
                name="name"
                defaultValue={profile?.name}
                placeholder="My inference server"
              />
            </label>
            <label className="setup-field">
              Base URL
              <input
                required
                type="url"
                name="baseUrl"
                onChange={clearSecret}
                defaultValue={profile?.baseUrl}
                placeholder="https://inference.example.com/v1"
              />
              <span className="setup-note">
                Use HTTPS for remote servers. A different address requires a new
                key.
              </span>
            </label>
            <div className="provider-columns">
              <label className="setup-field">
                API format
                <select
                  name="format"
                  onChange={clearSecret}
                  defaultValue={profile?.format ?? "chat"}
                >
                  <option value="chat">Chat Completions</option>
                  <option value="responses">OpenAI Responses</option>
                  <option value="messages">Anthropic Messages</option>
                </select>
              </label>
              <label className="setup-field">
                Authentication
                <select
                  value={auth}
                  onChange={(e) => {
                    clearSecret();
                    setAuth(e.target.value as Profile["auth"]);
                  }}
                >
                  <option value="bearer">Bearer token</option>
                  <option value="x-api-key">x-api-key</option>
                  <option value="none">None</option>
                </select>
              </label>
            </div>
          </>
        )}
        {(!custom || auth !== "none") && (
          <div className="setup-field">
            <div className="provider-row">
              <label htmlFor="provider-key">
                {profile?.hasKey ? "Replace API key" : "API key"}
                {kind === "ollama" ? " (optional)" : ""}
              </label>
              {preset.docs && (
                <a href={preset.docs} target="_blank" rel="noreferrer">
                  {kind === "ollama" ? "Ollama docs" : "Get an API key"}{" "}
                  <ArrowUpRight size={14} />
                </a>
              )}
            </div>
            <div className="provider-key">
              <input
                id="provider-key"
                type={visible ? "text" : "password"}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                ref={secret}
                placeholder={
                  profile?.hasKey
                    ? "Leave blank to keep the current key"
                    : "Paste your key"
                }
              />
              <button
                type="button"
                aria-label={visible ? "Hide API key" : "Show API key"}
                onClick={() => setVisible(!visible)}
              >
                {visible ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
            {preset.env && !profile?.hasKey && (
              <span className="setup-note">
                Leave blank to use <code>{preset.env}</code> from your
                environment.
              </span>
            )}
          </div>
        )}
        <label className="setup-field">
          Model name
          <input
            key={kind}
            name="model"
            defaultValue={profile?.model}
            required
            autoCapitalize="none"
            spellCheck={false}
            placeholder="Exact model identifier"
          />
        </label>
        <p className="setup-note">
          {charge} When you save, nibbles stores the key you enter in your OS
          keychain. The dashboard and CLI reuse it for future runs.
        </p>
        <div className="setup-actions">
          <button className="setup-primary" type="submit" value="test">
            Save and test connection
          </button>
          <button className="setup-secondary" type="submit" value="save">
            Save only
          </button>
          {onCancel && (
            <button type="button" onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>
      </fieldset>
    </form>
  );
}
function Assignments({ control }: { control: SetupControl }) {
  const { info, run, busy } = control;
  const current = info.profiles.find((p) => p.id === info.defaultId);
  const [choices, setChoices] = useState(info.overrides);
  return (
    <details className="provider-advanced">
      <summary>Agent configuration</summary>
      <div className="provider-stack">
        <p className="setup-note">
          All agents use the default model unless you choose an override.
          Verification and publishing run locally.
        </p>
        <div className="provider-columns">
          {roles.map((role) => (
            <label key={role} className="setup-field">
              {role[0].toUpperCase() + role.slice(1)}
              <select
                disabled={!!busy}
                value={choices[role] ?? ""}
                onChange={(e) => {
                  const next = { ...choices };
                  if (e.target.value) next[role] = e.target.value;
                  else delete next[role];
                  setChoices(next);
                }}
              >
                <option value="">Default · {current?.model}</option>
                {info.profiles.map((profile) => (
                  <option
                    key={profile.id}
                    value={profile.id}
                    disabled={!profile.tested}
                  >
                    {profile.name} · {profile.model}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
        <button
          className="setup-secondary"
          disabled={
            !!busy ||
            roles.every((role) => choices[role] === info.overrides[role])
          }
          onClick={() => void run({ command: "assign", overrides: choices })}
        >
          Save assignments
        </button>
      </div>
    </details>
  );
}
export function Providers({
  control,
  children,
}: Props & { children?: React.ReactNode }) {
  const { info, busy, run } = control;
  const [edit, setEdit] = useState<string>();
  const [remove, setRemove] = useState<string>();
  const empty = !info.profiles.length && !info.legacy;
  if (empty || edit)
    return (
      <Editor
        control={control}
        profile={info.profiles.find((p) => p.id === edit)}
        onDone={() => setEdit(undefined)}
        onCancel={empty ? undefined : () => setEdit(undefined)}
      />
    );
  return (
    <div className="provider-stack">
      {!info.profiles.length && (
        <div className="provider-card">
          <strong>Existing Meta and Tirion setup</strong>
          <p>
            Keep using your current credentials or add a provider to use one
            model across all agents.
          </p>
        </div>
      )}
      {info.profiles.map((profile) => (
        <div className="provider-card" key={profile.id}>
          <div className="provider-row">
            <strong>
              {profile.name}
              {profile.id === info.defaultId ? " · Default" : ""}
            </strong>
            <span className="provider-badge" data-tested={profile.tested}>
              {profile.tested && <CheckCircle2 size={14} />}{" "}
              {profile.tested ? "Tested" : "Untested"}
            </span>
          </div>
          <p>
            <code>{profile.model}</code> ·{" "}
            {profile.hasKey
              ? "Key configured"
              : profile.auth === "none"
                ? "No key"
                : "Environment key"}
          </p>
          {profile.kind === "custom" && <p>{profile.baseUrl}</p>}
          {remove === profile.id ? (
            <>
              <p>Remove this provider and its stored key?</p>
              <div className="setup-actions">
                <button
                  className="setup-secondary"
                  disabled={!!busy}
                  onClick={async () => {
                    if (await run({ command: "remove", id: profile.id }))
                      setRemove(undefined);
                  }}
                >
                  Confirm removal
                </button>
                <button disabled={!!busy} onClick={() => setRemove(undefined)}>
                  Cancel
                </button>
              </div>
            </>
          ) : (
            <div className="setup-actions">
              <button
                className="setup-secondary"
                disabled={!!busy}
                onClick={() => void run({ command: "test", id: profile.id })}
              >
                Test connection
              </button>
              {profile.id !== info.defaultId && (
                <button
                  disabled={!!busy || !profile.tested}
                  onClick={() => void run({ command: "use", id: profile.id })}
                >
                  Set default
                </button>
              )}
              <button disabled={!!busy} onClick={() => setEdit(profile.id)}>
                {profile.hasKey ? "Edit or replace key" : "Edit"}
              </button>
              <button disabled={!!busy} onClick={() => setRemove(profile.id)}>
                Remove
              </button>
            </div>
          )}
        </div>
      ))}
      {info.profiles.length > 0 && (
        <p className="setup-note">{charge} Changes apply to future runs.</p>
      )}
      <div className="setup-actions">
        <button
          className="setup-secondary"
          disabled={!!busy}
          onClick={() => setEdit("new")}
        >
          <Plus size={15} /> Add provider
        </button>
      </div>
      {info.profiles.length > 0 && (
        <Assignments key={info.revision} control={control} />
      )}
      {children}
    </div>
  );
}
export function ProviderSummary({ info }: { info: SetupInfo }) {
  return (
    <div className="provider-card">
      <strong>
        <ShieldCheck size={16} /> AI agents
      </strong>
      {roles.map((role) => {
        const selected = info.profiles.find(
          (p) => p.id === (info.overrides[role] ?? info.defaultId),
        );
        return (
          <div className="provider-row" key={role}>
            <span>{role[0].toUpperCase() + role.slice(1)}</span>
            <span>
              {selected?.name} · {selected?.model}
            </span>
          </div>
        );
      })}
      <p className="setup-note">
        Omega sends repository and mutation details to the selected models.
        Engineering and repair may share relevant source and test files.
        Continue only if you can share this code. Model usage may incur charges.
      </p>
    </div>
  );
}
