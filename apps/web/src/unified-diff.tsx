import { useState } from "react";
import { WrapText } from "lucide-react";

export function extractLines(diff: string) {
  const lines: { offset: number; text: string }[] = [];
  let offset = 0;

  while (offset < diff.length) {
    const newline = diff.indexOf("\n", offset);
    const end = newline === -1 ? diff.length : newline + 1;
    lines.push({ offset, text: diff.slice(offset, end) });
    offset = end;
  }

  return lines;
}

function lineClass(line: string) {
  if (line.startsWith("+") && !line.startsWith("+++ ")) return "ev-diff-add";
  if (line.startsWith("-") && !line.startsWith("--- ")) return "ev-diff-remove";
  if (line.startsWith("@@")) return "ev-diff-hunk";
}

export function UnifiedDiff({ diff, path }: { diff: string; path?: string }) {
  const [wrap, setWrap] = useState(true);

  return (
    <div className="unified-diff">
      <div className="diff-tools">
        {path ? (
          <p className="ev-mono ev-subtle">{path}</p>
        ) : (
          <h4>Unified test diff</h4>
        )}
        <button
          className="ev-button"
          type="button"
          aria-pressed={wrap}
          onClick={() => setWrap(!wrap)}
        >
          <WrapText size={16} aria-hidden="true" />
          Wrap lines
        </button>
      </div>
      <pre
        role="region"
        aria-label="Unified test diff"
        className="ev-diff ev-mono"
        data-wrap={wrap}
      >
        <code>
          {extractLines(diff).map(({ offset, text }) => (
            <span key={offset} className={lineClass(text)}>
              {text}
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}
