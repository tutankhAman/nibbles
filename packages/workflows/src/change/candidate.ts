import { renderTest } from "../../../adapters/src/engineer";
import { applyMutation } from "../../../adapters/src/lab";
import { compareCanonical, digest, parseAppend } from "../../../contracts/src";
import { parseStudy } from "../bundle";

export const maxTests = 4;
export function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Unverified change");
}

function entry(raw: unknown) {
  const study = parseStudy(raw);
  const { finding, proposal } = study;
  check(finding?.proof.verdict === "verified" && proposal);
  return {
    study,
    mutation: finding.mutation,
    patch: finding.patch,
    proof: finding.proof,
    proposal: proposal.proposal,
  };
}
export type Entry = ReturnType<typeof entry>;

export function group(input: unknown[]) {
  check(Array.isArray(input) && input.length > 0 && input.length <= maxTests);
  const entries = input
    .map(entry)
    .sort((a, b) => compareCanonical(a.mutation.id, b.mutation.id));
  const { module, timezone } = entries[0].study;
  check(
    entries.every(
      (e) => e.study.module === module && e.study.timezone === timezone,
    ),
  );
  check(new Set(entries.map((e) => e.mutation.id)).size === entries.length);
  check(new Set(entries.map((e) => e.patch.title)).size === entries.length);
  return entries;
}

export function regenerate(entries: Entry[], original: string, source: string) {
  check(original.endsWith("\n") && !original.includes("\0"));
  const lines = original.split("\n");
  let candidate = original;
  for (const { mutation, patch, proposal } of entries) {
    applyMutation(source, mutation);
    const { testSource } = renderTest(mutation.module, original, proposal);
    const addition = parseAppend(patch.diff, patch.path);
    check(
      addition && addition.newLine === lines.length - addition.context.length,
    );
    check(
      addition.context.every(
        (line, i) => line === lines[addition.newLine - 1 + i],
      ),
    );
    check(
      patch.beforeDigest === digest(original) &&
        patch.afterDigest === digest(testSource),
    );
    check(testSource === original + addition.block);
    candidate += testSource.slice(original.length);
  }
  return candidate;
}

const parser = new Bun.Transpiler({ loader: "ts" });
function tokens(block: string) {
  parser.scan(block);
  // Preserve string literals and array holes. Only a single comma after a
  // rendered value immediately before a closing delimiter is optional.
  const parts = block.match(/"[^"\n\r]*"|[A-Za-z0-9_$]+|=>|\S/g) ?? [];
  return JSON.stringify(
    parts.filter((token, i) => {
      if (token !== "," || ![")", "]", "}"].includes(parts[i + 1])) return true;
      return !/^(?:\d+|true|false|[)\]}])$/.test(parts[i - 1]);
    }),
  );
}
export function checkFormat(
  original: string,
  expected: string,
  actual: string,
) {
  check(actual.startsWith(original) && actual.endsWith("\n"));
  const added = actual.slice(original.length);
  check(/^[\x20-\x7E\t\n]+$/.test(added) && Buffer.byteLength(added) < 32768);
  check(tokens(added) === tokens(expected.slice(original.length)));
}

export function appendDiff(path: string, original: string, candidate: string) {
  const old = original.split("\n").length - 1;
  return unified(path, old, candidate.slice(original.length));
}
export function unified(path: string, old: number, block: string) {
  const lines = block.split("\n").slice(0, -1);
  const diff = [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${old},0 +${old + 1},${lines.length} @@`,
    ...lines.map((line) => "+" + line),
    "",
  ].join("\n");
  check(Buffer.byteLength(diff) < 32768);
  return diff;
}
