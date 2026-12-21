import { responseSchema, sampleSchema, type Study } from "./bundle/study";
import type { ModelProvider, ModelResponse } from "@future-agi/omega-core";
import { z } from "zod";
import { type Proposal, type propose } from "../../adapters/src/engineer";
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
  timeZone,
  type Role,
  type Mutation,
  type Patch,
} from "../../contracts/src";
import { investigationTokens, metaRejection, metaTokens } from "./meta";
import { holdout, verifyTest, type TrialTest } from "./proof";
import { runTrialGraph, type TrialHandlers } from "./trial-graph";

const hash = proofSchema.shape.mutationId;
export type Step = {
  key: string;
  role: Role;
  summary: string;
  input: unknown;
  charge?: "meta" | "tirion";
};
export type ForkReadRetry = (attempt: 2 | 3, delayMs: 300 | 1000) => void;
export type VerifyBase = (onRetry?: ForkReadRetry) => Promise<void>;
export interface Tasks {
  perform<T>(
    step: Step,
    run: () => Promise<T>,
    verifyBase?: VerifyBase,
  ): Promise<T>;
  read<T>(ref: string): T;
}
export type Ports = {
  verifyBase?: VerifyBase;
  test: TrialTest;
  scan: (
    module: string,
  ) => Promise<{ mutations: Mutation[]; reportDigest: string }>;
  signals: (module: string) => Promise<Signals>;
  prepareGeneration?: (
    mutation: Mutation,
    feedback?: string,
  ) => Promise<() => ReturnType<typeof propose>>;
  generate: (
    mutation: Mutation,
    feedback?: string,
  ) => ReturnType<typeof propose>;
  patch: (
    module: string,
    proposal: Proposal,
  ) => Promise<{ patch: Patch; originalTest: string; testSource: string }>;
  property: (mutation: Mutation) => Promise<NonNullable<Study["property"]>>;
};

const scopeSchema = z.object({
  shiftId: z.uuid(),
  module: moduleName,
  timezone: timeZone,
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
const engineered = z.strictObject({
  scanRef: hash,
  mutationId: hash.nullable(),
  proposal: responseSchema.nullable(),
});
const propertySchema = z.strictObject({
  seed: z.literal(1729),
  original: sampleSchema,
  mutant: sampleSchema,
});
type Evidence = Pick<Study, "finding" | "holdout" | "property"> & {
  proposalRef: string;
};

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("Invalid investigation evidence");
}
export async function prepareGeneration(
  ports: Ports,
  mutation: Mutation,
  feedback?: string,
) {
  const selected = structuredClone(mutation);
  if (!ports.prepareGeneration)
    return () =>
      feedback === undefined
        ? ports.generate(selected)
        : ports.generate(selected, feedback);
  const send = await ports.prepareGeneration(selected, feedback);
  check(typeof send === "function");
  return send;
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
function validSelection(content: string, prompt: string) {
  const length = z.array(z.string()).max(12).parse(JSON.parse(prompt)).length;
  return length === 0
    ? content === "NONE"
    : /^(?:[1-9]|1[0-2])$/.test(content) && Number(content) <= length;
}

function project(
  response: ModelResponse,
  role: "planner" | "investigator",
  prompt: string,
) {
  const { content, decline, truncation, toolCalls, handoff, usage } = response;
  if (
    typeof content !== "string" ||
    decline ||
    truncation ||
    toolCalls?.length ||
    handoff ||
    ("refusal" in response && response.refusal) ||
    !(role === "planner"
      ? focusSchema.safeParse(content).success
      : validSelection(content, prompt))
  )
    throw metaRejection(usage);
  return { content, usage: metaTokens(usage) };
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
        async () =>
          project(
            await provider.generate({
              ...request,
              maxOutputTokens: request.maxOutputTokens ?? investigationTokens,
            }),
            role,
            prompt,
          ),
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

export async function verifySelection(
  proposalRef: string,
  base: Pick<Study, "module" | "baseline">,
  test: TrialTest,
  ports: Ports,
  tasks: Tasks,
  selected = selection(tasks, base.module, proposalRef),
) {
  const { module, baseline } = base;
  const { scan, mutation, proposal } = selected;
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
  return tasks.perform(
    {
      key: "verify",
      role: "verifier",
      summary: "Link verification evidence",
      input: { ...input, evidenceRef: fingerprint(evidence) },
    },
    async () => evidence,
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
      const send = mutation ? await prepareGeneration(ports, mutation) : null;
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
            proposal: send ? responseSchema.parse(await send()) : null,
          }),
        ),
      );
    },
    verify: async (ref) =>
      fingerprint(await verifySelection(ref, base, test, ports, tasks)),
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
  const sessionId = fingerprint(identity);
  const active: Tasks = {
    read: (ref) => tasks.read(ref),
    async perform(step, run) {
      options?.signal?.throwIfAborted();
      return tasks.perform(
        step,
        async () => {
          const result = await run();
          options?.signal?.throwIfAborted();
          return result;
        },
        ports.verifyBase,
      );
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
