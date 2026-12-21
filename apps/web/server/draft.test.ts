import { expect, test } from "bun:test";
import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { location } from "../../../packages/storage/src/owner";
import { initialDraft, modules, type SetupDraft } from "../src/setup/model";
import { draftSchema, loadDraft, saveDraft } from "./draft";

const filename = "dashboard-draft.json";
const updated: SetupDraft = {
  step: "review",
  login: "Octo-42",
  preset: "shift",
  module: modules[1],
  editing: true,
};

function withHome(run: (home: string, file: string) => void) {
  const home = location(mkdtempSync(join(tmpdir(), "dashboard-draft-")));
  try {
    chmodSync(home, 0o700);
    run(home, join(home, filename));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function privateInode(file: string) {
  const stat = lstatSync(file);
  expect(stat.isFile()).toBe(true);
  expect(stat.mode & 0o7777).toBe(0o600);
  expect(stat.nlink).toBe(1);
  return stat.ino;
}

test("missing draft returns null without creating a file", () => {
  withHome((home) => {
    expect(loadDraft(home)).toBeNull();
    expect(readdirSync(home)).toHaveLength(0);
  });
});

test("first save and subsequent atomic replacement persist private drafts", () => {
  withHome((home, file) => {
    expect(saveDraft(home, initialDraft)).toEqual(initialDraft);
    const first = privateInode(file);
    expect(loadDraft(home)).toEqual(initialDraft);
    expect(saveDraft(home, updated)).toEqual(updated);
    expect(privateInode(file)).not.toBe(first);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(updated);
    expect(loadDraft(home)).toEqual(updated);
    expect(readdirSync(home)).toEqual([filename]);
  });
});

test("reload reads an independently written private draft", () => {
  withHome((home, file) => {
    writeFileSync(file, JSON.stringify(updated), { mode: 0o600 });
    expect(loadDraft(home)).toEqual(updated);
  });
});

test("schema accepts the model allowlist and GitHub login boundaries", () => {
  for (const step of ["github", "repository", "checks", "review"] as const) {
    for (const module of modules) {
      for (const login of [null, "a", "0", "A-b9", "a".repeat(39)]) {
        const draft: SetupDraft = { ...initialDraft, step, module, login };
        expect(draftSchema.parse(draft)).toEqual(draft);
      }
    }
  }
  expect(draftSchema.parse(updated)).toEqual(updated);
});

const invalid: unknown[] = [
  null,
  [],
  {},
  ...Object.keys(initialDraft).map((key) =>
    Object.fromEntries(
      Object.entries(initialDraft).filter(([name]) => name !== key),
    ),
  ),
  ...["", "a".repeat(40), "-a", "a-", "a--b", "a_b", "é", "a b", "a\n", 1].map(
    (login) => ({ ...initialDraft, login }),
  ),
  { ...initialDraft, step: "done" },
  { ...initialDraft, preset: "custom" },
  { ...initialDraft, module: "other" },
  { ...initialDraft, editing: 1 },
  { ...initialDraft, editing: "false" },
  { ...initialDraft, keys: [] },
  { ...initialDraft, settings: {} },
  { ...initialDraft, extra: true },
];

test("schema and save reject invalid drafts without replacing valid data", () => {
  withHome((home, file) => {
    saveDraft(home, updated);
    const first = privateInode(file);
    for (const draft of invalid) {
      expect(draftSchema.safeParse(draft).success).toBe(false);
      expect(() => saveDraft(home, draft)).toThrow();
    }
    expect(privateInode(file)).toBe(first);
    expect(loadDraft(home)).toEqual(updated);
    expect(readdirSync(home)).toEqual([filename]);
  });
});

test("malformed JSON and invalid stored drafts throw rather than return null", () => {
  withHome((home, file) => {
    for (const bytes of [
      "",
      "{",
      ...invalid.map((draft) => JSON.stringify(draft)),
    ]) {
      writeFileSync(file, bytes, { mode: 0o600 });
      expect(() => loadDraft(home)).toThrow();
    }
  });
});

test("non-private home rejects both missing-file reads and saves", () => {
  withHome((home) => {
    chmodSync(home, 0o755);
    expect(() => loadDraft(home)).toThrow();
    expect(() => saveDraft(home, initialDraft)).toThrow();
    expect(readdirSync(home)).toHaveLength(0);
  });
});

test("non-private draft cannot be read or replaced", () => {
  withHome((home, file) => {
    writeFileSync(file, JSON.stringify(initialDraft));
    chmodSync(file, 0o644);
    expect(() => loadDraft(home)).toThrow();
    expect(() => saveDraft(home, updated)).toThrow();
    expect(lstatSync(file).mode & 0o7777).toBe(0o644);
    expect(readFileSync(file, "utf8") === JSON.stringify(initialDraft)).toBe(
      true,
    );
  });
});

test("draft symlinks are neither followed nor replaced", () => {
  withHome((home, file) => {
    const target = join(home, "target");
    writeFileSync(target, JSON.stringify(initialDraft), { mode: 0o600 });
    symlinkSync(target, file);
    expect(() => loadDraft(home)).toThrow();
    expect(() => saveDraft(home, updated)).toThrow();
    expect(lstatSync(file).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf8") === JSON.stringify(initialDraft)).toBe(
      true,
    );
  });
});

test("symlinked home is rejected", () => {
  withHome((home) => {
    const alias = join(home, "alias");
    symlinkSync(home, alias);
    expect(() => loadDraft(alias)).toThrow();
    expect(() => saveDraft(alias, initialDraft)).toThrow();
    expect(readdirSync(home)).toEqual(["alias"]);
  });
});
