import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Only the private file path reaches the OS opener. A form POST keeps the
// short-lived ticket out of URLs, browser history entries and request logs.
export function launchFile(port: number, ticket: string) {
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !/^[a-f0-9]{32}$/.test(ticket)
  )
    throw Error("Invalid dashboard launch");

  const origin = "http://127.0.0.1:" + port;
  const html = `<!doctype html>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action ${origin}; script-src 'unsafe-inline'">
<title>Opening Nibbles</title>
<form method="post" action="${origin}/launch" autocomplete="off">
<input type="hidden" name="ticket" value="${ticket}">
<button>Connect to Nibbles</button>
</form>
<script>document.forms[0].submit()</script>`;

  const dir = mkdtempSync(join(tmpdir(), "nibbles-launch-"));
  const path = join(dir, "dashboard.html");
  let timer: ReturnType<typeof setTimeout> | undefined;
  function close() {
    clearTimeout(timer);
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Cleanup is best effort. The dashboard expires the ticket independently.
    }
  }
  try {
    writeFileSync(path, html, { mode: 0o600, flag: "wx" });
    timer = setTimeout(close, 120_000);
    timer.unref();
    return { path, close };
  } catch (error) {
    close();
    throw error;
  }
}
