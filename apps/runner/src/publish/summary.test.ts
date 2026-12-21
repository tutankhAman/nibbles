import { expect, test } from "bun:test";
import { fingerprint, target } from "../../../../packages/contracts/src";
import { gateSchema, readGate } from "../../../../packages/adapters/src/gate";
import { records } from "../../../../packages/adapters/src/gate/records";
import { analysis } from "../../../../packages/adapters/src/gate/analysis";
import { expected } from "../../../../packages/adapters/src/gate/example";
import { sandbox } from "./sandbox";
import { checksSchema, recordedChecks } from "./summary";

type Scene = Awaited<ReturnType<typeof sandbox>>;
const read = (s: Scene) => recordedChecks(s.vault, s.queue, s.shiftId);
async function fixture(state: "ready" | "missing" | "failed" = "ready") {
  const s = await sandbox();
  const gh = records();
  if (state === "missing") gh.runs.length = 0;
  if (state === "failed") gh.runs[0].conclusion = "failure";
  const gate = await readGate(expected, {
    github: gh.github,
    sonar: analysis().sonar,
  });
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
        parent: target.baseSha,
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

function repair(s: Scene) {
  const parent = s.change.head,
    head = "e".repeat(40);
  const { studyRef, key } = s.current();
  const changeRef = s.vault.write({ ...s.change, parent, head });
  s.book.pin(
    s.work.lease,
    { key, parent, head, changeRef, studyRef, round: 1 },
    1600,
  );
  s.book.mark(s.work.lease, s.current(), 1610, { state: "draft", pr: 1 });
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
