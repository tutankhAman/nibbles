import { parse } from "@babel/parser";
import { posix } from "node:path";
import type { Project } from "../src/setup/project";

export class Compatibility extends Error {}
export const codeFile = /\.[cm]?[jt]sx?$/i;
const testFile =
  /(?:^|[./])(?:tests?|spec)\.[cm]?[jt]sx?$|(?:^|\/)__tests__\/.*\.[cm]?[jt]sx?$/i;
const ignored =
  /(?:^|\/)(?:node_modules|\.git|dist|build|coverage|out|vendor|\.next)(?:\/|$)/;
export function discover(paths: string[], pkg: Record<string, unknown>) {
  const deps: Record<string, string> = {};
  for (const group of [
    pkg.dependencies,
    pkg.devDependencies,
    pkg.optionalDependencies,
  ]) {
    if (!group || typeof group !== "object") continue;
    for (const [name, version] of Object.entries(group)) {
      if (
        !/^(?:@[a-z0-9_.-]+\/)?[a-z0-9][a-z0-9._-]*$/i.test(name) ||
        typeof version !== "string" ||
        !/^[0-9a-zA-Z~^.*<>=|+ -]{1,120}$/.test(version)
      )
        throw new Compatibility(
          "This project uses workspace, Git or local dependencies. Setup requires registry packages at the root.",
        );
      deps[name] = version;
    }
  }
  const scripts = Object.values(pkg.scripts ?? {}).filter(
    (s): s is string => typeof s === "string",
  );
  const vitest = scripts.find((s) => /^vitest\s+run\b/.test(s));
  const framework: Project["framework"] =
    deps.vitest && (!deps.jest || vitest) ? "Vitest" : "Jest";
  if (!deps.vitest && !deps.jest)
    throw new Compatibility(
      "No Vitest or Jest dependency found in the root package.json. This project needs a supported JavaScript or TypeScript test setup.",
    );
  const manager =
    paths.includes("bun.lock") || paths.includes("bun.lockb")
      ? "Bun"
      : paths.includes("pnpm-lock.yaml")
        ? "pnpm"
        : paths.includes("yarn.lock")
          ? "Yarn"
          : "npm";
  const files = paths.filter(
    (f) => !ignored.test(f) && codeFile.test(f) && !f.endsWith(".d.ts"),
  );
  const tests = files
    .filter(
      (f) =>
        testFile.test(f) &&
        !/(^|\/)(e2e|examples|playwright|cypress)(\/|$)/.test(f),
    )
    .sort(
      (a, b) =>
        Number(!a.includes("unit/")) - Number(!b.includes("unit/")) ||
        a.localeCompare(b),
    );
  if (!tests.length)
    throw new Compatibility(
      "No unit test files found. Expected .test, .spec, test.ts, tests.ts or __tests__ files outside browser and example folders.",
    );
  if (tests.length > 5000)
    throw new Compatibility(
      "More than 5,000 test files found. Choose a smaller project.",
    );
  const language = files.some((f) => /\.[cm]?tsx?$/.test(f))
    ? "TypeScript"
    : "JavaScript";
  const mode = vitest?.match(/(?:^|\s)--mode[ =]([a-zA-Z0-9_-]+)(?:\s|$)/)?.[1];
  return {
    deps,
    framework,
    manager,
    language,
    tests,
    sources: files.filter((f) => !testFile.test(f)).length,
    mode,
  };
}

const flips: Record<string, string> = {
  ">=": ">",
  "<=": "<",
  ">": ">=",
  "<": "<=",
  "===": "!==",
  "!==": "===",
  "==": "!=",
  "!=": "==",
};
export function boundary(file: string, source: string) {
  return boundaries(file, source)[0];
}
export function boundaries(file: string, source: string) {
  const ts = /\.[cm]?tsx?$/.test(file);
  const ast = parse(source, {
    sourceType: "unambiguous",
    plugins: [
      ...(ts ? ["typescript" as const] : []),
      ...(/x$/.test(file) || !ts ? ["jsx" as const] : []),
    ],
  });
  const stack: unknown[] = [ast.program];
  const changes = [];
  while (stack.length) {
    const n = stack.pop();
    if (!n || typeof n !== "object") continue;
    if ("type" in n && n.type === "BinaryExpression") {
      const node = n as unknown as {
        operator: string;
        left: { end: number };
        right: { start: number };
      };
      const before = node.operator,
        after = flips[before];
      if (after) {
        const gap = source.slice(node.left.end, node.right.start);
        const trimmed = gap.trim();
        if (trimmed === before) {
          const offset = node.left.end + gap.indexOf(before);
          changes.push({
            file,
            line: (n as unknown as { loc: { start: { line: number } } }).loc
              .start.line,
            before,
            after,
            offset,
          });
        }
      }
    }
    for (const v of Object.values(n))
      if (v && typeof v === "object") stack.push(v);
  }
  return changes.sort((a, b) => a.offset - b.offset);
}

export function related(test: string, source: string, paths: Set<string>) {
  const base = posix.dirname(test),
    stem = posix
      .basename(test)
      .replace(/\.[^.]+$/, "")
      .replace(/\.(?:test|spec)$/, "");
  const imports = Array.from(
    source.matchAll(
      /(?:\bfrom\s*|\brequire\(\s*|\bimport\(\s*)["'](\.[^"']+)["']/g,
    ),
    (m) => posix.join(base, m[1]).replace(/\.[cm]?[jt]sx?$/, ""),
  );
  const candidates = [
    ...imports,
    posix.join(base, stem),
    posix.join(base, "index"),
    "src/" + stem,
    stem,
  ];
  const result = new Set<string>();
  for (const c of candidates)
    for (const suffix of ["", "/index"])
      for (const ext of [
        "ts",
        "tsx",
        "js",
        "jsx",
        "mjs",
        "cjs",
        "mts",
        "cts",
      ]) {
        const path = c + suffix + "." + ext;
        if (paths.has(path) && !testFile.test(path) && !ignored.test(path))
          result.add(path);
      }
  return [...result];
}

// Only call bindings the selected test already imports from the mutated module.
export function testBindings(test: string, code: string, source: string) {
  const result = new Set<string>();
  const base = posix.dirname(test);
  const target = source.replace(/\.[cm]?[jt]sx?$/, "");
  const same = (path: string) => {
    if (!path.startsWith(".")) return false;
    const key = posix.join(base, path).replace(/\.[cm]?[jt]sx?$/, "");
    return key === target || key + "/index" === target;
  };
  const ast = parse(code, {
    sourceType: "unambiguous",
    plugins: ["typescript", "jsx"],
  });
  for (const n of ast.program.body) {
    if (
      n.type === "ImportDeclaration" &&
      n.importKind !== "type" &&
      same(n.source.value)
    ) {
      for (const spec of n.specifiers) {
        if (
          spec.type === "ImportNamespaceSpecifier" ||
          (spec.type === "ImportSpecifier" && spec.importKind === "type")
        )
          continue;
        result.add(spec.local.name);
      }
    }
    if (n.type === "VariableDeclaration")
      for (const { init, id } of n.declarations) {
        if (
          init?.type !== "CallExpression" ||
          init.callee.type !== "Identifier" ||
          init.callee.name !== "require" ||
          init.arguments[0]?.type !== "StringLiteral" ||
          !same(init.arguments[0].value)
        )
          continue;
        if (id.type === "Identifier") result.add(id.name);
        if (id.type === "ObjectPattern")
          for (const prop of id.properties)
            if (
              prop.type === "ObjectProperty" &&
              prop.value.type === "Identifier"
            )
              result.add(prop.value.name);
      }
  }
  return [...result].filter((x) => /^[a-zA-Z_$][\w$]*$/.test(x));
}
