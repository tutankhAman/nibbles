import { observe } from "../../../packages/adapters/src/fork/observe";
import {
  forkApi,
  type ForkApi,
} from "../../../packages/adapters/src/fork/transport";
import { shiftSchema } from "../../../packages/contracts/src";
import { Queue } from "../../../packages/storage/src/shifts/queue";
import { reconcileFork } from "../../runner/src/publish/reconcile";
import { vaultDiagnostic } from "../../runner/src/vault";
import { openExisting } from "./snapshots";

type Io = {
  dataRoot: string;
  signal: AbortSignal;
  out: (line: string) => void;
  progress: (line: string) => void;
};
type Open = (home: string, signal: AbortSignal) => Pick<ForkApi, "github">;

export async function reconcile(args: string[], io: Io, open: Open = forkApi) {
  const argv = args.filter((a) => a !== "--json");
  const json = argv.length !== args.length;
  try {
    if (
      args.length - argv.length > 1 ||
      argv.length !== 2 ||
      argv[0] !== "reconcile"
    )
      throw Error();
    const shiftId = shiftSchema.shape.shiftId.parse(argv[1]);
    const signal = AbortSignal.any([io.signal, AbortSignal.timeout(90_000)]);
    signal.throwIfAborted();
    const vault = openExisting(io.dataRoot);
    try {
      const { github } = open(io.dataRoot, signal);
      const { confirmed, held } = await reconcileFork(
        vault,
        new Queue(vault.db),
        shiftId,
        (id) => observe(github, id),
        Date.now,
      );
      if (json) io.out(JSON.stringify({ shiftId, confirmed, held }));
      else
        io.out(
          shiftId +
            " · GitHub writes · " +
            confirmed +
            " confirmed · " +
            held +
            " still held",
        );
      return held ? 1 : 0;
    } finally {
      vault.close();
    }
  } catch (error) {
    const message = vaultDiagnostic(
      error,
      "Stop the runner before reconciling GitHub writes.",
      "Cannot reconcile. Check the vault and select a finished draft shift.",
    );
    if (json) io.out(JSON.stringify({ error: message }));
    else io.progress("Nibbles · " + message);
    return 1;
  }
}
