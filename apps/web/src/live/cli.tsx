import { useEffect, useId, useRef, useState } from "react";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const prefix = "bun --no-env-file dist/nibbles.js";

type Props = {
  runId?: string;
  id?: string;
  onClose: () => void;
};

export function CliDialog({ runId, id, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [selection, setSelection] = useState("status");
  const [feedback, setFeedback] = useState("");
  const [copying, setCopying] = useState(false);
  const validId = id !== undefined && uuid.test(id) ? id : undefined;
  const operation = validId ? selection : "status";
  const command =
    runId && uuid.test(runId)
      ? `${prefix} project-report ${runId}`
      : !validId
        ? `${prefix} status`
        : operation === "logs"
          ? `${prefix} logs ${validId} --follow`
          : operation === "report"
            ? `${prefix} report ${validId} --markdown`
            : `${prefix} status ${validId}`;

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    setFeedback("");
  }, [command]);

  async function copy() {
    setCopying(true);
    setFeedback("");
    try {
      await navigator.clipboard.writeText(command);
      setFeedback("Command copied.");
    } catch {
      setFeedback("Could not copy the command. Select and copy it manually.");
    } finally {
      setCopying(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="live-cli"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id={titleId}>CLI command</h2>
      <div className="live-tools">
        <label>
          Command
          <select
            value={operation}
            disabled={!validId || copying}
            onChange={(event) => setSelection(event.currentTarget.value)}
          >
            <option value="status">
              {runId ? "Repository report (JSON)" : "Status"}
            </option>
            {validId && <option value="logs">Follow logs</option>}
            {validId && <option value="report">Markdown report</option>}
          </select>
        </label>
      </div>
      <pre>
        <code>{command}</code>
      </pre>
      <div className="live-tools">
        <button type="button" disabled={copying} onClick={() => void copy()}>
          Copy command
        </button>
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
      <p role="status" aria-live="polite">
        {feedback}
      </p>
    </dialog>
  );
}
