import {
  execute,
  minimalEnv,
  type Installation,
} from "../../../adapters/src/host";
import { digest, moduleName } from "../../../contracts/src";
import { check } from "./candidate";
import { sha, type Change } from "./schema";

type CommitEvidence = Pick<
  Change,
  "module" | "path" | "afterDigest" | "proofs"
>;
const name = "Nibbles",
  email = "noreply@users.noreply.github.com";
function heading(module: string, test: string) {
  return `Cover ${module} edge cases\n\nTest content ${digest(test)}\n`;
}
function validBody(body: string, prefix: string, record: CommitEvidence) {
  if (!body.startsWith(prefix + "\n") || !body.endsWith("\n")) return false;
  const sections = body.slice(prefix.length + 1, -1).split("\n\n");
  const proof =
    /^[1-9]\d* tests passed twice and passed quality checks\.\nOnly the intended assertion failed against this mutation\.\nStudy [a-f0-9]{64}\nProof [a-f0-9]{64}$/;
  return (
    sections.length === record.proofs.length &&
    sections.every((section, i) => {
      const expected =
        "Detected mutation " + record.proofs[i].mutationId + "\n";
      return (
        section.startsWith(expected) &&
        proof.test(section.slice(expected.length))
      );
    })
  );
}
function message(record: CommitEvidence, test: string) {
  return (
    heading(record.module, test) +
    record.proofs
      .map((p) =>
        [
          "",
          `Detected mutation ${p.mutationId}`,
          `${p.cleanPassed} tests passed twice and passed quality checks.`,
          "Only the intended assertion failed against this mutation.",
          "Study " + p.studyDigest,
          "Proof " + p.proofDigest,
          "",
        ].join("\n"),
      )
      .join("")
  );
}

export class OfflineGit {
  constructor(
    private readonly install: Installation,
    private readonly base: string,
    private readonly signal?: AbortSignal,
  ) {
    sha.parse(base);
  }
  private async git(args: string[], input?: string, at?: number) {
    const { PATH, LANG, TMPDIR } = minimalEnv();
    const date =
      at === undefined ? undefined : `@${Math.floor(at / 1000)} +0000`;
    const result = await execute({
      cwd: this.install.root,
      signal: this.signal,
      input,
      timeoutMs: 10000,
      argv: [
        "git",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "credential.helper=",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.attributesfile=/dev/null",
        "-c",
        "commit.gpgSign=false",
        "--git-dir",
        this.install.gitDir,
        ...args,
      ],
      env: {
        PATH,
        LANG,
        TMPDIR,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_ATTR_NOSYSTEM: "1",
        GIT_NO_REPLACE_OBJECTS: "1",
        GIT_ALLOW_PROTOCOL: "",
        GIT_TERMINAL_PROMPT: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_LITERAL_PATHSPECS: "1",
        ...(date && {
          GIT_AUTHOR_NAME: name,
          GIT_AUTHOR_EMAIL: email,
          GIT_AUTHOR_DATE: date,
          GIT_COMMITTER_NAME: name,
          GIT_COMMITTER_EMAIL: email,
          GIT_COMMITTER_DATE: date,
        }),
      },
    });
    check(result.code === 0 && !result.stderr);
    return result.stdout;
  }
  async file(path: string, commit = this.base) {
    const entry = await this.git([
      "ls-tree",
      "-z",
      sha.parse(commit),
      "--",
      path,
    ]);
    const blob = sha.parse(entry.split(" ")[2]?.split("\t")[0]);
    check(entry === `100644 blob ${blob}\t${path}\0`);
    const text = await this.git(["cat-file", "blob", blob]);
    check(Buffer.byteLength(text) <= 320 * 1024 && !text.includes("\0"));
    check(
      (
        await this.git(["hash-object", "--no-filters", "--stdin"], text)
      ).trim() === blob,
    );
    return text;
  }

  // Rebuild just the ancestor trees. Neither an index nor a worktree is created.
  private async tree(path: string, source: string) {
    let id = sha.parse(
      (
        await this.git(["hash-object", "--no-filters", "-w", "--stdin"], source)
      ).trim(),
    );
    const parts = path.split("/");
    let prefix = "100644 blob ";
    while (parts.length) {
      const leaf = parts.pop();
      const parent = parts.length
        ? this.base + ":" + parts.join("/")
        : this.base;
      const contents = await this.git(["ls-tree", "-z", parent]);
      const entries = contents.split("\0");
      const pos = entries.findIndex((entry) => entry.endsWith("\t" + leaf));
      check(pos >= 0 && entries[pos].startsWith(prefix));
      entries[pos] = prefix + id + "\t" + leaf;
      id = sha.parse(
        (await this.git(["mktree", "-z"], entries.join("\0"))).trim(),
      );
      prefix = "040000 tree ";
    }
    return id;
  }
  private async inspect(record: CommitEvidence, head: string) {
    const text = await this.git(["cat-file", "commit", sha.parse(head)]);
    const [tree, previous, author, committer, empty, ...body] =
      text.split("\n");
    check(/^tree [a-f0-9]{40}$/.test(tree) && previous.startsWith("parent "));
    const parent = sha.parse(previous.slice("parent ".length));
    const identity = author.slice("author ".length);
    check(
      author === "author " + identity &&
        committer === "committer " + identity &&
        empty === "",
    );
    const prefix = `${name} <${email}> `;
    check(
      identity.startsWith(prefix) &&
        /^\d+ \+0000$/.test(identity.slice(prefix.length)),
    );
    const paths = await this.git([
      "diff-tree",
      "-r",
      "--no-commit-id",
      "--no-renames",
      "--name-only",
      "-z",
      this.base,
      head,
      "--",
    ]);
    check(paths === record.path + "\0");
    const test = await this.file(record.path, head);
    const message = body.join("\n");
    check(validBody(message, heading(record.module, test), record));
    return { test, message, parent };
  }
  private async parent(
    record: CommitEvidence,
    original: string,
    source: string,
    parent: string,
  ) {
    check(
      record.path ===
        `pkgs/core/src/${moduleName.parse(record.module)}/test.ts`,
    );
    check(
      record.afterDigest === digest(source) &&
        source.startsWith(original) &&
        source !== original,
    );
    const seen = new Set([original, source]);
    // Walk at most the initial publication and its first repair.
    for (let remaining = 2; parent !== this.base; remaining--) {
      check(remaining > 0);
      const prior = await this.inspect(record, parent);
      check(prior.test.startsWith(original) && !seen.has(prior.test));
      seen.add(prior.test);
      parent = prior.parent;
    }
  }
  async verify(
    record: CommitEvidence,
    original: string,
    source: string,
    parent: string,
    head: string,
  ) {
    await this.parent(record, original, source, parent);
    const current = await this.inspect(record, head);
    check(
      current.parent === parent &&
        current.test === source &&
        current.message === message(record, source),
    );
  }
  async commit(
    record: CommitEvidence,
    original: string,
    source: string,
    parent: string,
    at: number,
  ) {
    check(Number.isSafeInteger(at) && at >= 0);
    await this.parent(record, original, source, parent);
    const tree = await this.tree(record.path, source);
    const head = sha.parse(
      (
        await this.git(
          ["commit-tree", tree, "-p", parent],
          message(record, source),
          at,
        )
      ).trim(),
    );
    await this.verify(record, original, source, parent, head);
    return head;
  }
}
