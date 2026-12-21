import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { markdown, projectReport } from "../../runner/src/report";
import { recording } from "../../runner/src/report/recordings";
import { serveRunner, type RequestData } from "../../runner/src/rpc";

test("CLI reads reports and follows a committed log through the authenticated runner only", async () => {
  const home = mkdtempSync(join(import.meta.dir, ".reader-"));
  const { status, events, input } = recording();
  const { shiftId } = status;
  const { report } = projectReport(input);
  const requests: RequestData[] = [];
  const server = serveRunner(home, (req) => {
    requests.push(req);
    if (req.op === "report") return report;
    if (req.op === "status") return status;
    if (req.op === "events")
      return events.slice(req.after, req.after + req.limit);
    throw Error("Unexpected operation");
  });
  async function run(...args: string[]) {
    const child = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        join(import.meta.dir, "nibbles.ts"),
        ...args,
      ],
      {
        env: { NIBBLES_HOME: home, OMEGA_MODEL_API_KEY: "offline-secret" },
        stdout: "pipe",
        stderr: "pipe",
        cwd: home,
      },
    );
    const [code, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(out + err).not.toMatch(/offline-secret|127\.0\.0\.1|localhost/);
    expect(err).toBe("");
    expect(code).toBe(0);
    return out;
  }
  try {
    expect(JSON.parse(await run("--json", "report", shiftId))).toEqual(report);
    expect(await run("report", shiftId, "--markdown")).toBe(markdown(report));
    const lines = await run(
      "logs",
      shiftId,
      "--follow",
      "--after",
      "50",
      "--json",
    );
    expect(
      lines
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual(events.slice(50));
    expect(requests).toEqual([
      { op: "report", shiftId },
      { op: "report", shiftId },
      { op: "status", shiftId },
      { op: "events", shiftId, after: 50, limit: 2 },
    ]);
  } finally {
    await server.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 15000);
