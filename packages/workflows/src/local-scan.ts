import { AgentWorkflowRunner } from "@future-agi/omega-core";
import {
  defineWorkflow,
  tool,
  toolStep,
} from "@future-agi/omega-core/framework";
import { createOmega } from "@future-agi/omega-sdk";
import { z } from "zod";
import {
  fingerprint,
  moduleName,
  mutationSchema,
  proofSchema,
  shiftSchema,
  timeZone,
} from "../../contracts/src";
import {
  baselineSchema,
  localCandidates,
  localObservation,
  localRerun,
  localSignals,
  parseStudy,
  scanPopulation,
  type Study,
} from "./bundle/study";
import type { Ports, Tasks } from "./investigate";

const scopeSchema = z.strictObject({
  shiftId: shiftSchema.shape.shiftId,
  module: moduleName,
  timezone: timeZone,
});
const hash = proofSchema.shape.mutationId;
const empty = z.strictObject({});
const paused = z.object({ waiting: z.object({ drained: z.literal(true) }) });
const completed = z.object({
  ok: z.literal(true),
  content: z.object({ ref: hash }),
});
const inputs = z.strictObject({
  baseline: hash,
  signals: hash,
  scan: hash,
  control: hash.nullable(),
  survivor: hash.nullable(),
});
const jobs = {
  baseline: { role: "verifier", summary: "Run original tests" },
  signals: { role: "planner", summary: "Read module signals" },
  scan: { role: "investigator", summary: "Scan local mutations" },
  control: { role: "verifier", summary: "Recheck killed mutation" },
  survivor: { role: "verifier", summary: "Recheck surviving mutation" },
  publish: { role: "publisher", summary: "Publish local scan" },
} as const;
type Job = keyof typeof jobs;
type Options = {
  signal?: AbortSignal;
  drain?: AbortSignal;
  onCheckpoint?: (index: number) => void;
};

// The runner admits later local slots after an unresolved charge. Re-entry
// starts at the first tool. Work stores results, Omega checkpoints show progress.
export async function runLocalScan(
  scope: z.infer<typeof scopeSchema>,
  ports: Pick<Ports, "test" | "scan" | "signals">,
  tasks: Tasks,
  options: Options = {},
): Promise<Study | null> {
  const { signal, drain } = options;
  signal?.throwIfAborted();
  const parsed = scopeSchema.safeParse(scope);
  if (!parsed.success) throw Error("Invalid local scope");
  const { module } = parsed.data;
  const sessionId = fingerprint(parsed.data);
  const focus = "calendar";
  const scan = z
    .strictObject({
      focus: z.literal(focus),
      reportDigest: hash,
      mutations: z.array(mutationSchema),
    })
    .refine((report) => !!scanPopulation(module, report.mutations));
  let failure = "Local scan failed";
  function read(ref: string) {
    const value = tasks.read<unknown>(ref);
    if (fingerprint(value) !== ref) throw Error("Mismatched local artifact");
    return value;
  }
  async function save<T>(
    key: Job,
    input: unknown,
    schema: z.ZodType<T>,
    action: () => Promise<unknown>,
  ) {
    const result = await tasks.perform(
      { key, ...jobs[key], input },
      async () => {
        signal?.throwIfAborted();
        const value = await action();
        signal?.throwIfAborted();
        return schema.parse(value);
      },
    );
    return schema.parse(result);
  }
  function node<T>(
    key: Job,
    schema: z.ZodType<T>,
    args: Record<string, string>,
    run: (input: T) => Promise<unknown>,
  ) {
    const action = tool({
      name: key,
      description: jobs[key].summary,
      annotations: { idempotent: true },
      mutating: true,
      schema,
      async execute(input) {
        try {
          const value = await run(input);
          return { ref: value === null ? null : fingerprint(value) };
        } catch {
          if (key === "baseline") failure = "Baseline failed";
          if (key === "signals") failure = "Sonar signals unavailable";
          throw Error(failure);
        }
      },
    });
    return toolStep(key, action, { arguments: args });
  }
  function recheck(key: "control" | "survivor") {
    return node(
      key,
      z.strictObject({ scanRef: hash }),
      { scanRef: "{{nodes.scan.content.ref}}" },
      async ({ scanRef }) => {
        const { mutations } = scan.parse(read(scanRef));
        const mutation = localCandidates(mutations)[key];
        if (!mutation) return null;
        const input = { scanRef, mutationId: mutation.id };
        return save(key, input, localRerun(mutation), async () => ({
          mutationId: input.mutationId,
          run: await ports.test(module, { mutation }),
        }));
      },
    );
  }
  async function publish(refs: z.infer<typeof inputs>) {
    const base = {
      ...parsed.data,
      baseline: baselineSchema.parse(read(refs.baseline)),
      signals: localSignals.parse(read(refs.signals)),
    };
    const localScan = {
      control: refs.control && read(refs.control),
      survivor: refs.survivor && read(refs.survivor),
    };
    const study = parseStudy({
      version: 1,
      ...base,
      ...scan.parse(read(refs.scan)),
      localScan,
      proposal: null,
      finding: null,
      property: null,
      holdout: null,
    });
    const input = {
      baseRef: fingerprint(base),
      scanRef: refs.scan,
      localScanRef: fingerprint(localScan),
    };
    const expected = fingerprint(study);
    const saved = await tasks.perform(
      { key: "publish", ...jobs.publish, input },
      async () => study,
    );
    if (fingerprint(saved) !== expected) throw Error("Mismatched local study");
    return saved;
  }
  const steps = [
    node("baseline", empty, {}, async () =>
      baselineSchema.parse(
        await save("baseline", { sessionId }, localObservation(module), () =>
          ports.test(module),
        ),
      ),
    ),
    node("signals", empty, {}, () =>
      save("signals", { sessionId }, localSignals, () => ports.signals(module)),
    ),
    node("scan", empty, {}, () =>
      save("scan", { module, focus }, scan, async () => ({
        ...(await ports.scan(module)),
        focus,
      })),
    ),
    recheck("control"),
    recheck("survivor"),
    node(
      "publish",
      inputs,
      {
        baseline: "{{nodes.baseline.content.ref}}",
        signals: "{{nodes.signals.content.ref}}",
        scan: "{{nodes.scan.content.ref}}",
        control: "{{nodes.control.content.ref}}",
        survivor: "{{nodes.survivor.content.ref}}",
      },
      publish,
    ),
  ];
  const graph = defineWorkflow({
    name: "local-scan",
    version: "1",
    outputNodeId: "publish",
    steps,
  });
  const app = createOmega({
    providers: [],
    tools: graph.tools,
    journal: false,
  });
  const runner = new AgentWorkflowRunner({
    runtime: app.runtime,
    agents: [],
    maxConcurrency: 1,
    durability: "sync",
    journal: false,
    onCheckpoint({ phase, superstep }) {
      if (
        phase === "after_superstep" &&
        superstep > 0 &&
        superstep <= steps.length
      )
        options.onCheckpoint?.(superstep);
    },
  });
  try {
    const result = await runner.run(graph.workflow, {
      input: sessionId,
      sessionId,
      signal,
      drain,
    });
    signal?.throwIfAborted();
    if (
      result.status === "waiting" &&
      drain?.aborted &&
      paused.safeParse(result.output).success
    )
      return null;
    if (result.status !== "succeeded") throw Error(failure);
    const { content } = completed.parse(result.output);
    return parseStudy(read(content.ref));
  } catch {
    signal?.throwIfAborted();
    throw Error(failure);
  }
}
