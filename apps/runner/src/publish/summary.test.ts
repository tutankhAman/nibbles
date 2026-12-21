import { expect, test } from "bun:test";
import { fingerprint, target } from "../../../../packages/contracts/src";
import { publication } from "../../../../packages/adapters/src/fork/identity";
import { gateSchema, readGate } from "../../../../packages/adapters/src/gate";
import { records } from "../../../../packages/adapters/src/gate/records";
import { analysis } from "../../../../packages/adapters/src/gate/analysis";
import { expected } from "../../../../packages/adapters/src/gate/example";
import { sandbox } from "./sandbox";
import { job } from "./delivery";
import { checksSchema, recordedChecks, refreshChecks } from "./summary";

type Scene = Awaited<ReturnType<typeof sandbox>>;
const read = (s: Scene) => recordedChecks(s.vault, s.queue, s.shiftId);
async function fixture(state: "ready" | "missing" | "failed" = "ready") {
  const s = await sandbox();
  const gh = records(s.change.base);
  if (state === "missing") gh.runs.length = 0;
  if (state === "failed") gh.runs[0].conclusion = "failure";
  const gate = await readGate(
    { ...expected, base: s.change.base },
    {
      github: gh.github,
      sonar: analysis().sonar,
    },
  );
  expect(gate.status).toBe(state);
  const linked = gateSchema.parse({
    ...gate,
    branch: s.identity.branch,
    head: s.change.head,
    sonar: { ...gate.sonar, revision: s.change.head },
  });
  s.book.mark(s.work.lease, s.current(), 1500, {
    state,
    pr: 1,
    gateRef: s.vault.write(linked),
  });
  return { s, gate: linked };
}

test("read pinned publication evidence without exposing source, proposal or changing the journal", async () => {
  const { s, gate } = await fixture();
  const before = s.vault.db.query("SELECT total_changes()").values();
  const data = read(s);
  expect(data).toMatchObject({
    shiftId: s.shiftId,
    output: "draft",
    publications: [
      {
        slot: 0,
        round: 0,
        state: "ready",
        pr: 1,
        key: s.identity.key,
        branch: s.identity.branch,
        marker: s.identity.marker,
        module: s.change.module,
        timezone: s.change.timezone,
        path: s.change.path,
        base: s.change.base,
        parent: s.change.base,
        head: s.change.head,
        changeRef: fingerprint(s.change),
        studyRef: fingerprint(s.study),
        gateRef: fingerprint(gate),
        gate,
        url: gate.url,
      },
    ],
  });
  expect(checksSchema.parse(data)).toEqual(data);
  expect(JSON.stringify(data)).not.toMatch(
    /diff --git|proposal|private|beforeDigest/,
  );
  expect(s.vault.db.query("SELECT total_changes()").values()).toEqual(before);
});

test("local shifts do not have publications and unpushed revisions have no invented PR or gate", async () => {
  const local = await sandbox(true);
  expect(read(local)).toEqual({
    shiftId: local.shiftId,
    output: "local",
    publications: [],
  });
  const s = await sandbox();
  expect(read(s).publications[0]).toMatchObject({
    state: "prepared",
    gateRef: null,
    gate: null,
    pr: null,
    url: null,
  });
});

test("reject tampered public labels, links, history, gate statuses and revision bindings", async () => {
  const { s, gate } = await fixture();
  const saved = read(s);
  expect(
    checksSchema.safeParse({ ...saved, output: "local" }).success,
  ).toBeFalse();
  const row = saved.publications[0];
  for (const patch of [
    { key: fingerprint("another") },
    { branch: "nibbles/" + fingerprint("another") },
    { marker: "unsafe" },
    { path: "pkgs/core/src/getMonth/test.ts" },
    { url: "https://example.invalid" },
    { head: "e".repeat(40) },
    { parent: "e".repeat(40) },
    { parent: target.baseSha },
    { pr: 2 },
    { state: "failed" },
    { gateRef: fingerprint("other") },
    { gate: null },
    { current: gate },
    { round: 1 },
    { gate: { ...gate, sonar: { ...gate.sonar, revision: target.baseSha } } },
    { mutationIds: [fingerprint("other")] },
  ]) {
    expect(
      checksSchema.safeParse({ ...saved, publications: [{ ...row, ...patch }] })
        .success,
    ).toBeFalse();
  }
  expect(
    checksSchema.safeParse({ ...saved, publications: [row, row] }).success,
  ).toBeFalse();
});

test("storage mismatches cannot claim a passing result from another PR or a different publication", async () => {
  const { s, gate } = await fixture();
  const original = s.current();
  for (const [field, value] of [
    ["changeRef", s.vault.write({ ...s.change, head: "e".repeat(40) })],
    ["changeRef", s.vault.write({ ...s.change, timezone: "Asia/Kolkata" })],
    [
      "changeRef",
      s.vault.write({
        ...s.change,
        proofs: s.change.proofs.map((p) => ({
          ...p,
          proofDigest: fingerprint("wrong"),
        })),
      }),
    ],
    ["studyRef", s.vault.write({ ...s.study, shiftId: crypto.randomUUID() })],
    ["key", fingerprint("other")],
    ["gateRef", s.vault.write({ ...gate, base: target.baseSha })],
    ["pr", 2],
    [
      "gateRef",
      s.vault.write({ ...gate, branch: "nibbles/" + fingerprint("other") }),
    ],
  ] as const) {
    const set = s.vault.db.query("UPDATE publications SET " + field + "=?");
    set.run(value);
    expect(() => read(s)).toThrow(/^Invalid publication records$/);
    set.run(original[field]);
  }
  expect(read(s).publications[0].gate?.status).toBe("ready");
});

function pinRepair(s: Scene) {
  const { studyRef, key, head: parent, round, updated } = s.current();
  const head = (round === 0 ? "e" : "f").repeat(40);
  const changeRef = s.vault.write({ ...s.change, parent, head });
  return s.book.pin(
    s.work.lease,
    { key, parent, head, changeRef, studyRef, round: round + 1 },
    updated + 100,
  );
}
function repair(s: Scene) {
  const row = pinRepair(s);
  return s.book.mark(s.work.lease, row, row.updated + 10, {
    state: "draft",
    pr: 1,
  });
}
test("preserve failed attempts and bind a gate-less repair to its original shift, head and evidence", async () => {
  const { s } = await fixture("failed");
  repair(s);
  const data = read(s);
  expect(data.publications.map((row) => row.state)).toEqual([
    "failed",
    "draft",
  ]);
  const [first, last] = data.publications;
  const replace = (patch: object) => ({
    ...data,
    publications: [first, { ...last, ...patch }],
  });
  for (const patch of [
    { head: "1".repeat(40) },
    { changeRef: fingerprint("other") },
    { parent: "1".repeat(40) },
    { pr: 2, url: "https://github.com/tutankhAman/date-fns/pull/2" },
  ])
    expect(checksSchema.safeParse(replace(patch)).success).toBeFalse();
  expect(
    checksSchema.safeParse({ ...data, shiftId: crypto.randomUUID() }).success,
  ).toBeFalse();
});

function remote(s: Scene, head = s.current().head) {
  const gh = records(s.change.base),
    cloud = analysis();
  function bind(value: unknown) {
    return JSON.parse(
      JSON.stringify(value)
        .replaceAll(expected.head, head)
        .replaceAll(expected.branch, s.identity.branch)
        .replaceAll(expected.marker, s.identity.marker)
        .replaceAll(expected.paths[0], s.change.path),
    );
  }
  return {
    gh,
    cloud,
    github: async (path: string) =>
      bind(await gh.github(path.replace(head, expected.head))),
    sonar: async (path: string) => bind(await cloud.sonar(path)),
  };
}

test("refresh a previously missing gate without modifying the stored report or journal", async () => {
  const { s, gate } = await fixture("missing");
  const original = read(s);
  const api = remote(s);
  const result = await refreshChecks(original, api);
  expect(result.publications[0].current).toMatchObject({
    head: s.change.head,
    status: "ready",
  });
  expect(result.publications[0].gate).toEqual(gate);
  expect(original).toEqual(read(s));
  expect(api.gh.requests.filter((path) => path === "pulls/1")).toHaveLength(2);
  expect(JSON.stringify(result)).not.toContain("private");
});

test("refresh only the current repair head, refusing a previously passing revision", async () => {
  const { s } = await fixture("failed");
  repair(s);
  const original = read(s);
  const stale = await refreshChecks(original, remote(s, s.change.head));
  expect(stale.publications[0].current).toBeUndefined();
  expect(stale.publications[1].current?.status).toBe("stale");
  const api = remote(s);
  const updated = await refreshChecks(original, api);
  expect(updated.publications[1].current?.status).toBe("ready");
  expect(api.gh.requests.filter((path) => path === "pulls/1")).toHaveLength(2);
  expect(read(s)).toEqual(original);
});

test.each([
  "closed",
  "merged",
  "human",
  "blocked",
  "uncertain",
  "conflict",
] as const)("never refresh %s or local-only publications", async (state) => {
  const local = await sandbox(true);
  const s = await sandbox();
  const api = remote(s);
  expect(await refreshChecks(read(local), api)).toEqual(read(local));
  expect(await refreshChecks(read(s), api)).toEqual(read(s));
  s.book.mark(s.work.lease, s.current(), 1500, { state, pr: 1 });
  expect(await refreshChecks(read(s), api)).toEqual(read(s));
  expect(api.gh.requests).toEqual([]);
  expect(api.cloud.requests).toEqual([]);
});

test.each(["prepared", "blocked"] as const)(
  "a %s repair refreshes its confirmed draft parent with a fresh head check",
  async (state) => {
    const { s, gate } = await fixture("failed");
    const row = pinRepair(s);
    if (state === "blocked")
      s.book.mark(s.work.lease, row, row.updated + 1, { state });
    else stopRepair(s);
    const saved = read(s);
    const api = remote(s, s.change.head);
    const result = await refreshChecks(saved, api);
    expect(result.publications[0].current).toMatchObject({
      head: s.change.head,
      status: "ready",
    });
    expect(result.publications[0].gate).toEqual(gate);
    expect(result.publications[1]).toEqual(saved.publications[1]);
    expect(api.gh.requests.filter((p) => p === "pulls/1")).toHaveLength(2);
    const moved = remote(s);
    const stale = await refreshChecks(saved, moved);
    expect(stale.publications[0].current?.status).toBe("stale");
    expect(stale.publications[1].current).toBeUndefined();
    expect(moved.cloud.requests).toEqual([]);
    expect(read(s)).toEqual(saved);
  },
);

test("a blocked second repair refreshes only the first published repair", async () => {
  const { s, gate } = await fixture("failed");
  const first = repair(s);
  const head = first.head;
  const gateRef = s.vault.write({
    ...gate,
    head,
    sonar: { ...gate.sonar, revision: head },
  });
  s.book.mark(s.work.lease, first, first.updated + 1, {
    state: "failed",
    gateRef,
  });
  const next = pinRepair(s);
  s.book.mark(s.work.lease, next, next.updated + 1, { state: "blocked" });
  const api = remote(s, first.head);
  const result = await refreshChecks(read(s), api);
  expect(result.publications.map((r) => r.current?.head)).toEqual([
    undefined,
    first.head,
    undefined,
  ]);
  expect(result.publications[1].current?.status).toBe("ready");
  expect(api.gh.requests.filter((p) => p === "pulls/1")).toHaveLength(2);
});

test.each(["uncertain", "closed", "merged", "human", "conflict"] as const)(
  "a repair marked %s cannot fall back to an earlier gate",
  async (state) => {
    const { s } = await fixture("failed");
    const row = pinRepair(s);
    s.book.mark(s.work.lease, row, row.updated + 1, { state });
    const api = remote(s, s.change.head);
    const saved = read(s);
    expect(await refreshChecks(saved, api)).toEqual(saved);
    expect(api.gh.requests).toEqual([]);
    expect(api.cloud.requests).toEqual([]);
  },
);

test("cancelled and tampered requests stop before any API read", async () => {
  const { s } = await fixture();
  const api = remote(s);
  const snapshot = read(s);
  await expect(
    refreshChecks(snapshot, api, AbortSignal.abort()),
  ).rejects.toThrow();
  snapshot.publications[0].changeRef = fingerprint("unbound");
  await expect(refreshChecks(snapshot, api)).rejects.toThrow();
  expect(api.gh.requests).toEqual([]);
});

test("a lost remote read is reported separately while user cancellation aborts the operation", async () => {
  const { s } = await fixture();
  const api = remote(s);
  const stop = new AbortController();
  const interrupted = {
    ...api,
    github: async () => {
      stop.abort(Error("cancelled"));
      throw Error("private");
    },
  };
  const snapshot = read(s);
  await expect(
    refreshChecks(snapshot, interrupted, stop.signal),
  ).rejects.toThrow("cancelled");
  const result = await refreshChecks(snapshot, interrupted);
  expect(result.publications[0].current?.status).toBe("unavailable");
  expect(result.publications[0].gate?.status).toBe("ready");
  expect(JSON.stringify(result)).not.toContain("private");
});

function stopRepair({ queue, shiftId }: Scene) {
  queue.move(shiftId, "user", 1700);
  queue.ledger.recover(shiftId, 1710);
  queue.move(shiftId, "finish", 1720);
}
test("an active or admitted repair cannot refresh an earlier green head", async () => {
  const { s } = await fixture("failed");
  const row = pinRepair(s);
  const api = remote(s, s.change.head);
  const active = read(s);
  expect(await refreshChecks(active, api)).toEqual(active);
  const push = job(row, "push");
  expect(
    s.queue.ledger.begin({
      ...push,
      now: 1650,
      deadline: s.work.lease.deadline,
    }).kind,
  ).toBe("claimed");
  stopRepair(s);
  expect(s.queue.ledger.intent(s.shiftId, push.jobId)?.state).toBe("held");
  const held = read(s);
  expect(held.publications[1].state).toBe("prepared");
  expect(await refreshChecks(held, api)).toEqual(held);
  expect(api.gh.requests).toEqual([]);
  expect(api.cloud.requests).toEqual([]);
});
test("an admitted repair cannot acquire a pre-write flag by editing the response", async () => {
  const { s } = await fixture("failed");
  const row = pinRepair(s);
  expect(
    s.queue.ledger.begin({
      ...job(row, "push"),
      now: 1650,
      deadline: s.work.lease.deadline,
    }).kind,
  ).toBe("claimed");
  stopRepair(s);
  const saved = read(s);
  const api = remote(s, s.change.head);
  expect(await refreshChecks(saved, api)).toEqual(saved);
  Object.assign(saved.publications[1], { preWrite: true });
  await expect(refreshChecks(saved, api)).rejects.toThrow();
});

test("a new report cannot lose its publication base even after recomputing the digest", async () => {
  const { s } = await fixture();
  const saved = read(s);
  const { evidenceDigest, ...projection } = saved.publications[0];
  delete projection.base;
  const digest = fingerprint({ shiftId: s.shiftId, ...projection });
  expect(digest).not.toBe(evidenceDigest);
  expect(
    checksSchema.safeParse({
      ...saved,
      publications: [{ ...projection, evidenceDigest: digest }],
    }).success,
  ).toBeFalse();
});

test("refreshing a legacy publication uses the source pin without adding fields to stored evidence", async () => {
  const s = await sandbox(false, false);
  const { book, queue, vault, shiftId, study } = s;
  // Restore the original plan shape directly, as a fresh launch must reject it.
  const plan = { ...s.work.lease.plan, target };
  vault.db
    .query("UPDATE shifts SET plan=?, digest=? WHERE shiftId=?")
    .run(JSON.stringify(plan), fingerprint(plan), shiftId);
  const lease = queue.get(shiftId);
  const change = {
    ...s.change,
    base: target.baseSha,
    parent: target.baseSha,
  } as const;
  const identity = publication(change.mutationIds, change.base);
  const first = book.pin(
    lease,
    {
      key: identity.key,
      head: change.head,
      parent: change.parent,
      round: 0,
      changeRef: vault.write(change),
      studyRef: vault.write(study),
    },
    1500,
  );
  book.mark(lease, first, 1501, { state: "draft", pr: 1 });
  const saved = read(s);
  expect(saved.publications[0]).not.toHaveProperty("base");
  const original = JSON.stringify(saved);
  const refreshed = await refreshChecks(
    saved,
    remote({ ...s, change, identity }),
  );
  expect(refreshed.publications[0].current).toMatchObject({
    base: target.baseSha,
    head: change.head,
    status: "ready",
  });
  expect(JSON.stringify(read(s))).toBe(original);
});
