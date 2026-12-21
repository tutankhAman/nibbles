import type { ModelProvider, ModelResponse } from "@future-agi/omega-core";
import { z } from "zod";
import {
  proposalSchema,
  type Proposal,
  type propose,
} from "../../adapters/src/engineer";
import {
  candidateLabel,
  plannerInput,
  rankSurvivors,
  signalsSchema,
  type Signals,
} from "../../adapters/src/signals";
import {
  fingerprint,
  moduleName,
  mutationSchema,
  patchSchema,
  proofSchema,
  type Role,
  type Mutation,
  type Patch,
  type Finding,
} from "../../contracts/src";
import { holdout, verifyTest, type Observation, type TrialTest } from "./proof";
import { runTrialGraph, type Focus, type TrialHandlers } from "./trial-graph";

const hash = proofSchema.shape.mutationId;
const count = z.int().nonnegative();
const sample = z.strictObject({
  failed: z.boolean(),
  numRuns: count,
  counterexample: z
    .strictObject({ start: z.number(), end: z.number() })
    .nullable(),
  reportDigest: hash,
});
export type Sample = z.infer<typeof sample>;
export type Study = {
  version: 1;
  shiftId: string;
  module: string;
  timezone: string;
  focus: Focus;
  signals: Signals;
  baseline: Observation;
  reportDigest: string;
  mutations: Mutation[];
  proposal: Awaited<ReturnType<typeof propose>> | null;
  finding: Finding | null;
  property: { seed: number; original: Sample; mutant: Sample } | null;
  holdout: {
    mutationId: string;
    outcome: Awaited<ReturnType<typeof holdout>>;
  } | null;
};
export type Step = {
  key: string;
  role: Role;
  summary: string;
  input: unknown;
  charge?: "meta" | "tirion";
};
export interface Tasks {
  perform<T>(step: Step, run: () => Promise<T>): Promise<T>;
  read<T>(ref: string): T;
}
export type Ports = {
  test: TrialTest;
  scan: (
    module: string,
  ) => Promise<{ mutations: Mutation[]; reportDigest: string }>;
  signals: (module: string) => Promise<Signals>;
  generate: (mutation: Mutation) => ReturnType<typeof propose>;
  patch: (
    module: string,
    proposal: Proposal,
  ) => Promise<{ patch: Patch; originalTest: string; testSource: string }>;
  property: (mutation: Mutation) => Promise<NonNullable<Study["property"]>>;
};

const scopeSchema = z.object({
  shiftId: z.uuid(),
  module: moduleName,
  timezone: z.string().regex(/^[A-Za-z][A-Za-z0-9_+./-]{0,63}$/),
});
type Scope = z.infer<typeof scopeSchema>;
const observation = proofSchema.shape.runs.element.omit({
  stage: true,
  mutationId: true,
});
const focusSchema = z.enum([
  "boundary",
  "calendar",
  "comparison",
  "conversion",
]);
const scanSchema = z.strictObject({
  focus: focusSchema,
  reportDigest: hash,
  mutations: z.array(mutationSchema),
});
const generated = z.strictObject({
  proposal: proposalSchema,
  model: z.literal("gpt-6.3-astra"),
  usage: z.strictObject({
    inputTokens: count,
    outputTokens: count,
    estimatedUsdMicros: count.nullable(),
    coveredUsdMicros: count.nullable(),
  }),
});
const engineered = z.strictObject({
  scanRef: hash,
  mutationId: hash.nullable(),
  proposal: generated.nullable(),
});
const propertySchema = z.strictObject({
  seed: z.int(),
  original: sample,
  mutant: sample,
});
type Evidence = Pick<Study, "finding" | "holdout" | "property"> & {
  proposalRef: string;
};

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("Invalid investigation evidence");
}
function read<T>(tasks: Tasks, ref: string) {
  const result = tasks.read<T>(hash.parse(ref));
  check(fingerprint(result) === ref);
  return result;
}
function scanData(value: unknown, module: string) {
  const scan = scanSchema.parse(value);
  const statuses = new Map<string, Mutation["status"]>();
  for (const m of scan.mutations) {
    check(
      m.module === module && m.sourceDigest === scan.mutations[0].sourceDigest,
    );
    check(!statuses.has(m.id) || statuses.get(m.id) === m.status);
    statuses.set(m.id, m.status);
  }
  return scan;
}
function selection(tasks: Tasks, module: string, ref: string) {
  const { scanRef, mutationId, proposal } = engineered.parse(read(tasks, ref));
  const scan = scanData(read(tasks, scanRef), module);
  const ranked = rankSurvivors(scan.mutations, scan.focus);
  if (!ranked.length) {
    check(mutationId === null && proposal === null);
    return { scan, mutation: null, proposal: null };
  }
  const mutation = ranked.find((m) => m.id === mutationId);
  check(mutation && proposal);
  return { scan, mutation, proposal };
}
function project(
  response: ModelResponse,
  role: "planner" | "investigator",
  prompt: string,
) {
  const { content, decline, truncation, toolCalls, handoff, usage } = response;
  check(
    typeof content === "string" &&
      !decline &&
      !truncation &&
      !toolCalls?.length &&
      !handoff &&
      !("refusal" in response && response.refusal),
  );
  if (role === "planner") focusSchema.parse(content);
  else {
    const length = z.array(z.string()).max(12).parse(JSON.parse(prompt)).length;
    check(
      length === 0
        ? content === "NONE"
        : /^(?:[1-9]|1[0-2])$/.test(content) && Number(content) <= length,
    );
  }
  const totals: Record<string, number> = {};
  for (const key of [
    "inputTokens",
    "outputTokens",
    "reasoningTokens",
    "totalTokens",
  ] as const) {
    const n = usage?.[key];
    if (n != null) totals[key] = count.parse(n);
  }
  return { content, usage: totals };
}
function tracked(provider: ModelProvider, tasks: Tasks): ModelProvider {
  return {
    id: provider.id,
    supports: ["text"],
    async generate(request) {
      const role = request.agent.id;
      check(role === "planner" || role === "investigator");
      const prompt = z.string().parse(request.messages.at(-1)?.content);
      return tasks.perform(
        {
          key: role,
          role,
          summary:
            role === "planner" ? "Choose ranking focus" : "Select survivor",
          input: { promptDigest: fingerprint(prompt) },
          charge: "meta",
        },
        async () => project(await provider.generate(request), role, prompt),
      );
    },
  };
}

function relatedMutation(mutations: Mutation[], selected: Mutation) {
  const alternatives = mutations.filter(
    (m) =>
      m.id !== selected.id &&
      (m.status === "Killed" || m.status === "Survived"),
  );
  // Killed edits were never shown to the investigator.
  const related = (m: Mutation) =>
    m.operator === selected.operator || m.start.line === selected.start.line;
  return (
    alternatives.find((m) => m.status === "Killed" && related(m)) ??
    alternatives.find(related) ??
    alternatives.find((m) => m.status === "Killed") ??
    alternatives[0]
  );
}

function patchSources(ports: Ports, module: string, proposal: Proposal) {
  // Keep sources out of durable results; rebuild only for unfinished work.
  let files: Awaited<ReturnType<Ports["patch"]>> | undefined;
  return async () => {
    files ??= await ports.patch(module, structuredClone(proposal));
    check(
      files.patch.module === module && files.patch.title === proposal.title,
    );
    return files;
  };
}

async function verify(
  proposalRef: string,
  base: Pick<Study, "module" | "baseline">,
  test: TrialTest,
  ports: Ports,
  tasks: Tasks,
) {
  const { module, baseline } = base;
  const { scan, mutation, proposal } = selection(tasks, module, proposalRef);
  const evidence: Evidence = {
    proposalRef,
    finding: null,
    property: null,
    holdout: null,
  };
  const input = { proposalRef, baselineRef: fingerprint(baseline) };
  if (mutation && proposal) {
    const sources = patchSources(ports, module, proposal.proposal);
    const patch = await tasks.perform(
      {
        key: "patch",
        role: "engineer",
        summary: "Prepare test patch",
        input: { proposalRef },
      },
      async () => patchSchema.parse((await sources()).patch),
    );
    const proofInput = { ...input, patchRef: fingerprint(patch) };
    evidence.finding = await tasks.perform(
      {
        key: "proof",
        role: "verifier",
        summary: "Replay survivor and test patch",
        input: proofInput,
      },
      async () => {
        const { originalTest, testSource } = await sources();
        return verifyTest(
          test,
          mutation,
          patch,
          originalTest,
          testSource,
          baseline,
        );
      },
    );
    if (evidence.finding.proof.verdict === "verified") {
      const hidden = relatedMutation(scan.mutations, mutation);
      if (hidden)
        evidence.holdout = await tasks.perform(
          {
            key: "holdout",
            role: "verifier",
            summary: "Check a different mutation",
            input: { ...proofInput, mutationId: hidden.id },
          },
          async () => ({
            mutationId: hidden.id,
            outcome: await holdout(
              test,
              hidden,
              patch,
              (await sources()).testSource,
            ),
          }),
        );
      if (module === "isWithinInterval")
        evidence.property = await tasks.perform(
          {
            key: "property",
            role: "verifier",
            summary: "Check interval property",
            input: proofInput,
          },
          async () => propertySchema.parse(await ports.property(mutation)),
        );
    }
  }
  return fingerprint(
    await tasks.perform(
      {
        key: "verify",
        role: "verifier",
        summary: "Link verification evidence",
        input: { ...input, evidenceRef: fingerprint(evidence) },
      },
      async () => evidence,
    ),
  );
}

function handlers(
  base: Scope & Pick<Study, "signals" | "baseline">,
  test: TrialTest,
  ports: Ports,
  tasks: Tasks,
): TrialHandlers {
  const { module } = base;
  return {
    async scan(focus) {
      const scan = await tasks.perform(
        {
          key: "scan",
          role: "investigator",
          summary: "Rank surviving mutations",
          input: { module, focus },
        },
        async () => {
          const { mutations, reportDigest } = await ports.scan(module);
          return scanData({ focus, mutations, reportDigest }, module);
        },
      );
      return {
        ref: fingerprint(scan),
        candidates: rankSurvivors(scan.mutations, focus).map(candidateLabel),
      };
    },
    async engineer(index, scanRef) {
      const scan = scanData(read(tasks, scanRef), module);
      const ranked = rankSurvivors(scan.mutations, scan.focus);
      const mutation = index === null ? null : ranked[index];
      check(index === null ? !ranked.length : mutation);
      const mutationId = mutation?.id ?? null;
      return fingerprint(
        await tasks.perform(
          {
            key: "engineer",
            role: "engineer",
            summary: mutation
              ? "Propose regression test"
              : "Record no survivor",
            input: { scanRef, mutationId },
            ...(mutation ? { charge: "tirion" as const } : {}),
          },
          async () => ({
            scanRef,
            mutationId,
            proposal: mutation
              ? generated.parse(await ports.generate(mutation))
              : null,
          }),
        ),
      );
    },
    verify: (ref) => verify(ref, base, test, ports, tasks),
    async publish(proofRef) {
      const { proposalRef, finding, property, holdout } = read<Evidence>(
        tasks,
        proofRef,
      );
      const { scan, mutation, proposal } = selection(
        tasks,
        module,
        proposalRef,
      );
      check(
        (mutation === null) === (finding === null) &&
          mutation?.id === finding?.mutation.id,
      );
      if (finding?.proof.verdict !== "verified")
        check(property === null && holdout === null);
      const study = await tasks.perform<Study>(
        {
          key: "publish",
          role: "publisher",
          summary: "Publish local study",
          input: { proofRef, baseRef: fingerprint(base) },
        },
        async () => ({
          version: 1,
          ...base,
          ...scan,
          proposal,
          finding,
          property,
          holdout,
        }),
      );
      return fingerprint(study);
    },
  };
}

export async function investigate(
  scope: {
    shiftId: string;
    module: string;
    timezone: string;
    requireSonar?: boolean;
  },
  provider: ModelProvider,
  ports: Ports,
  tasks: Tasks,
  options?: Parameters<typeof runTrialGraph>[4],
): Promise<Study | null> {
  const identity = scopeSchema.parse(scope);
  const { module, timezone } = identity;
  new Intl.DateTimeFormat("en", { timeZone: timezone });
  const sessionId = fingerprint(identity);
  const active: Tasks = {
    read: (ref) => tasks.read(ref),
    async perform(step, run) {
      options?.signal?.throwIfAborted();
      return tasks.perform(step, async () => {
        const result = await run();
        options?.signal?.throwIfAborted();
        return result;
      });
    },
  };
  const test: TrialTest = async (name, args) => {
    options?.signal?.throwIfAborted();
    const run = await ports.test(name, args);
    options?.signal?.throwIfAborted();
    return run;
  };
  const input = { sessionId };
  const baseline = await active.perform(
    { key: "baseline", role: "verifier", summary: "Run original tests", input },
    async () => observation.parse(await ports.test(module)),
  );
  if (
    baseline.outcome !== "passed" ||
    baseline.passed < 1 ||
    baseline.failed !== 0
  )
    throw new Error("Baseline failed");
  const signals = await active.perform(
    { key: "signals", role: "planner", summary: "Read module signals", input },
    async () => signalsSchema.parse(await ports.signals(module)),
  );
  if (scope.requireSonar && signals.status !== "available")
    throw new Error("Sonar signals unavailable");
  const base = { ...identity, baseline, signals };
  const result = await runTrialGraph(
    plannerInput(module, timezone, signals),
    sessionId,
    tracked(provider, active),
    handlers(base, test, ports, active),
    options,
  );
  if (result.status === "paused") return null;
  check(result.ref);
  const study = read<Study>(tasks, result.ref);
  check(
    study.version === 1 &&
      study.module === module &&
      study.shiftId === identity.shiftId &&
      study.timezone === timezone,
  );
  return study;
}
