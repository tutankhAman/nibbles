import { z } from "zod";
import { canonicalJson } from "../../../contracts/src";
import { actions, checkSchema, workflows } from "./actions";
import {
  fork,
  parseExpected,
  request,
  state,
  type Expected,
  type State,
  type Get,
} from "./models";
import { snapshot, addedLines } from "./snapshot";
import { dashboard, quality, sonarSchema } from "./sonar";

type Checks = z.infer<typeof checkSchema>[];
type Sonar = z.infer<typeof sonarSchema>;
const precedence: State[] = [
  "stale",
  "unavailable",
  "failed",
  "pending",
  "missing",
];
function status(checks: Checks, sonar: Sonar) {
  return (
    precedence.find(
      (value) =>
        sonar.status === value || checks.some((c) => c.status === value),
    ) ?? "ready"
  );
}

export const gateSchema = z
  .strictObject({
    pr: request.shape.pr,
    branch: request.shape.branch,
    // Historical gate records predate the explicit plan base.
    base: request.shape.base.optional(),
    head: request.shape.head,
    url: z.string(),
    status: state,
    checks: z.array(checkSchema).length(workflows.length),
    sonar: sonarSchema,
  })
  .refine(
    (g) => g.url === `${fork}/pull/${g.pr}` && g.sonar.url === dashboard(g.pr),
  )
  .refine((g) => g.status === status(g.checks, g.sonar))
  .refine(({ checks }) => {
    const ids = checks.map((c) => c.runId).filter((id) => id !== null);
    return new Set(ids).size === ids.length;
  })
  .refine((g) =>
    g.checks.every(
      (c, i) =>
        c.name === workflows[i]?.[0] &&
        (c.runId === null) === (c.attempt === null) &&
        (c.runId !== null ||
          ["unavailable", "stale", "missing"].includes(c.status)),
    ),
  )
  .refine(
    ({ sonar, head }) =>
      !["ready", "failed"].includes(sonar.status) || sonar.revision === head,
  )
  .refine(
    ({ sonar, checks }) =>
      !sonar.findings.length ||
      (sonar.status === "failed" && checks.every((c) => c.status === "ready")),
  );
export type Gate = z.infer<typeof gateSchema>;

function checked(get: Get): Get {
  return async (suffix) => {
    const raw = await get(suffix);
    canonicalJson(raw);
    return raw;
  };
}

export async function readGate(
  expected: Expected,
  ports: { github: Get; sonar: Get },
): Promise<Gate> {
  const e = parseExpected(expected);
  const { pr, branch, head } = e;
  const path = "pulls/" + pr;
  const github = checked(ports.github);
  const report = (checks: Checks, sonar: Sonar) =>
    gateSchema.parse({
      pr,
      branch,
      base: e.base,
      head,
      url: `${fork}/pull/${pr}`,
      checks,
      sonar,
      status: status(checks, sonar),
    });
  const empty = (status: State) => ({
    status,
    revision: null,
    url: dashboard(pr),
    findings: [],
  });
  const blocked = (status: State) =>
    report(
      workflows.map(([name]) => ({ name, status, attempt: null, runId: null })),
      empty(status),
    );
  try {
    const merge = snapshot(await github(path), e);
    if (merge === undefined) return blocked("stale");
    const lines = addedLines(await github(path + "/files?per_page=100"), e);
    if (!lines) return blocked("stale");
    const result = await actions(e, merge, github);
    const ready = result.checks.every((c) => c.status === "ready");
    const sonar = await quality(
      e,
      result.sonar,
      checked(ports.sonar),
      ready ? lines : undefined,
    ).catch(() => empty("unavailable"));
    const current = snapshot(await github(path), e);
    // GitHub can finish computing the merge during this read. Fetch its checks on the next poll.
    if (merge === null && current) return blocked("missing");
    if (current !== merge) return blocked("stale");
    return report(result.checks, sonar);
  } catch {
    return blocked("unavailable");
  }
}
