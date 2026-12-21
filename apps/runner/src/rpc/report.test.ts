import { expect, test } from "bun:test";
import { projectReport } from "../report";
import { recording } from "../report/recordings";
import { parseRequest, reply } from "./protocol";

const { input, status, study } = recording("draft");
const { shiftId } = status;
const { report, findings, proof } = projectReport(input);
const query = { offset: 0, limit: 1 };
const requests = {
  report: { op: "report", shiftId },
  findings: { op: "findings", shiftId, query },
  proof: {
    op: "proof",
    shiftId,
    slot: 0,
    mutationId: study.finding!.mutation.id,
  },
} as const;
const page = findings(query);
const observation = proof(0, requests.proof.mutationId);

test("report reads bind the shift and exclude extra operations or diagnostics", () => {
  for (const [request, result] of [
    [requests.report, report],
    [requests.findings, page],
    [requests.proof, observation],
  ] as const) {
    expect(parseRequest(request)).toEqual(request);
    expect(reply(request, result)).toEqual(result);
    expect(() => parseRequest({ ...request, refresh: true })).toThrow(
      "Invalid runner request",
    );
    expect(() =>
      reply(request, { ...result, shiftId: crypto.randomUUID() }),
    ).toThrow("Runner operation failed");
    expect(() =>
      reply(request, { ...result, url: "https://private.invalid" }),
    ).toThrow("Runner operation failed");
  }
});

test("the proof must match the requested slot and mutation", () => {
  for (const value of [{ slot: -1 }, { mutationId: "bad" }])
    expect(() => parseRequest({ ...requests.proof, ...value })).toThrow(
      "Invalid runner request",
    );
  for (const value of [{ slot: 1 }, { mutationId: "0".repeat(64) }])
    expect(() => reply({ ...requests.proof, ...value }, observation)).toThrow(
      "Runner operation failed",
    );
});

test("findings replies match the full page and every filter", () => {
  for (const change of [{ offset: -1 }, { limit: 101 }, { metric: "bad" }]) {
    expect(() =>
      parseRequest({ ...requests.findings, query: { ...query, ...change } }),
    ).toThrow("Invalid runner request");
  }
  for (const change of [
    { offset: 1 },
    { limit: 2 },
    { review: "ready" },
    { module: "getMonth" },
    { outcome: "Killed" },
  ] as const) {
    expect(() =>
      reply({ ...requests.findings, query: { ...query, ...change } }, page),
    ).toThrow("Runner operation failed");
  }
  const verified = { ...query, metric: "verified" as const };
  const request = { ...requests.findings, query: verified };
  expect(() =>
    reply(request, { ...findings({ ...query, outcome: "Killed" }), total: 1 }),
  ).toThrow("Runner operation failed");
  expect(() => reply(request, findings({ ...query, limit: 2 }))).toThrow(
    "Runner operation failed",
  );
  expect(reply(request, findings(verified))).toEqual(findings(verified));
  const end = { ...query, offset: page.total + 1 };
  expect(reply({ ...requests.findings, query: end }, findings(end))).toEqual(
    findings(end),
  );
});
