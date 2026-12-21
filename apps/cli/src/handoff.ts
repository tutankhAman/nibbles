import { runBoundaryHandoff } from "../../../packages/workflows/src/handoff";
import {
  createMetaProvider,
  model,
  type Transport,
} from "../../../packages/workflows/src/meta";

export async function runSmoke(
  args: readonly string[],
  credential?: string,
  transport?: Transport,
) {
  const startedAt = new Date().toISOString();
  const stages: string[] = [];
  const report = {
    bun: Bun.version,
    model,
    startedAt,
    stages,
    baseline: "Bun 1.5.0 and UTC date comparison",
  };
  async function execute() {
    if (args.length !== 1 || args[0] !== "--live")
      return { ok: false, reason: "permission_denied" } as const;
    if (!credential?.trim())
      return { ok: false, reason: "missing_credential" } as const;
    try {
      return await runBoundaryHandoff({
        onStage: (stage) => stages.push(stage),
        permitted: true,
        hasCredential: true,
        provider: createMetaProvider(credential, transport),
        baseline: async () => {
          if (
            Bun.version !== "1.5.0" ||
            !(Date.UTC(2025, 0, 2) > Date.UTC(2025, 0, 1))
          )
            return false;
          stages.push("baseline");
          return true;
        },
      });
    } catch {
      return { ok: false, reason: "handoff_failed" } as const;
    }
  }
  const result = await execute();
  return { ...report, finishedAt: new Date().toISOString(), result };
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const report = await runSmoke(
    args,
    args.length === 1 && args[0] === "--live"
      ? Bun.env.OMEGA_MODEL_API_KEY
      : undefined,
  );
  console.log(JSON.stringify(report, null, 2));
  if (!report.result.ok) process.exitCode = 1;
}
