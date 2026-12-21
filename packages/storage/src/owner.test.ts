import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { acquireOwner, publish } from "./owner";

let home: string, state: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(import.meta.dir, ".owner-")));
  state = join(home, "data", "state");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test("the controller owns one private canonical directory until it closes", () => {
  const first = acquireOwner(state);
  try {
    expect(first.root).toBe(realpathSync(state));
    expect(statSync(state).mode & 0o7777).toBe(0o700);
    expect(statSync(join(home, "data")).mode & 0o7777).toBe(0o700);
    expect(() => acquireOwner(state)).toThrow(/^Vault already in use$/);
  } finally {
    first.close();
    first.close();
  }
  acquireOwner(state).close();
  expect(readdirSync(state)).toEqual([]);
});

test("a second process cannot enter and SIGKILL releases its claim", async () => {
  const script = `import { acquireOwner } from ${JSON.stringify(import.meta.resolve("./owner"))};
    const owner = acquireOwner(${JSON.stringify(state)});
    console.log('owned');
    await Bun.sleep(15000);
    owner.close();`;
  const child = Bun.spawn([process.execPath, "--no-env-file", "-e", script], {
    env: {},
    stdout: "pipe",
    stderr: "inherit",
  });
  try {
    const line = await child.stdout.getReader().read();
    expect(new TextDecoder().decode(line.value).trim()).toBe("owned");
    expect(() => acquireOwner(state)).toThrow(/^Vault already in use$/);
  } finally {
    child.kill("SIGKILL");
    await child.exited;
  }
  expect(child.signalCode).toBe("SIGKILL");
  acquireOwner(state).close();
});

test("refuses linked ancestors, foreign entries and open permissions before creating files", () => {
  const other = join(home, "other");
  mkdirSync(other, { mode: 0o700 });
  symlinkSync(other, join(home, "data"));
  const file = join(home, "file");
  writeFileSync(file, "private");
  for (const path of [
    state,
    join(home, "data"),
    file,
    "relative",
    home + "/../bad",
  ])
    expect(() => acquireOwner(path)).toThrow(/^Invalid vault path$/);
  expect(readdirSync(other)).toEqual([]);
  chmodSync(other, 0o755);
  expect(() => acquireOwner(other)).toThrow(/^Invalid vault path$/);
});

test("publishing a directory never replaces an existing destination", () => {
  const stage = join(home, "stage");
  const target = join(home, "target");
  mkdirSync(stage);
  mkdirSync(target);
  writeFileSync(join(stage, "entry"), "ok");
  expect(() => publish(stage, target)).toThrow();
  expect(readdirSync(target)).toEqual([]);
  const fresh = join(home, "new");
  publish(stage, fresh);
  expect(readdirSync(fresh)).toEqual(["entry"]);
});
