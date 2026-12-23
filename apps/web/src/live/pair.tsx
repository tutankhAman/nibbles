import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUpRight, KeyRound, Terminal } from "lucide-react";
import { Brand } from "../shell";
import "./pair.css";

type PairProps = {
  onPair: (code: string, signal: AbortSignal) => Promise<void>;
  onSample: () => void;
  expired: boolean;
};

export function Pair({ onPair, onSample, expired }: PairProps) {
  const input = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, []);

  useEffect(() => {
    if (error && !pending) input.current?.focus();
  }, [error, pending]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const field = input.current;
    if (!field || request.current) return;

    const code = field.value.trim().replace(/^Pairing code\s*·\s*/i, "");
    field.value = "";

    if (!/^[0-9a-f]{32}$/.test(code)) {
      setError("Paste the full 32-character code from your terminal.");
      field.focus();
      return;
    }

    const controller = new AbortController();
    request.current = controller;
    setError("");
    setPending(true);

    try {
      await onPair(code, controller.signal);
    } catch {
      if (!controller.signal.aborted) {
        setError(
          "Could not pair. Get a new code from your terminal and try again.",
        );
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(false);
      }
    }
  }

  return (
    <div className="shell pair-page">
      <header className="shell-header">
        <Brand />
      </header>
      <main className="pair-main">
        <section className="pair-panel" aria-labelledby="pair-title">
          <div className="pair-tile" aria-hidden="true">
            <Terminal size={25} strokeWidth={1.8} />
          </div>
          <h1 id="pair-title">Pair your live runner</h1>
          <p className="pair-intro" id="pair-instructions">
            In the terminal running <code>nibbles dashboard</code>, copy the{" "}
            <strong>Pairing code</strong> line and paste it below. Each code
            works once for two minutes.
          </p>
          {expired && (
            <p className="pair-expired" role="status">
              Your session expired. Pair again with a new code.
            </p>
          )}
          <form className="pair-form" onSubmit={submit} noValidate>
            <label className="pair-label" htmlFor="pair-code">
              Pairing code
            </label>
            <div className="pair-field">
              <KeyRound size={18} strokeWidth={1.8} aria-hidden="true" />
              <input
                ref={input}
                id="pair-code"
                type="password"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="Paste the code or the entire line"
                disabled={pending}
                aria-invalid={Boolean(error)}
                aria-describedby={
                  error ? "pair-instructions pair-error" : "pair-instructions"
                }
                onChange={() => {
                  if (error) setError("");
                }}
              />
            </div>
            {error && (
              <p className="pair-error" id="pair-error" role="alert">
                {error}
              </p>
            )}
            <button className="pair-submit" type="submit" disabled={pending}>
              {pending ? "Pairing…" : "Pair dashboard"}
              <ArrowUpRight size={19} strokeWidth={2} aria-hidden="true" />
            </button>
          </form>
          <p className="pair-help">
            Need a new code? Press <kbd>Enter</kbd> in the dashboard terminal.
            Pairing enables live controls. It won’t start a shift.
          </p>
          <div className="pair-footer">
            <button
              className="pair-sample"
              type="button"
              onClick={onSample}
              disabled={pending}
            >
              View archived report
              <ArrowUpRight size={15} strokeWidth={1.8} aria-hidden="true" />
            </button>
            <span className="pair-readonly">No code needed</span>
          </div>
        </section>
      </main>
    </div>
  );
}
