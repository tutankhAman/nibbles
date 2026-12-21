import { forkRepository } from "../../../adapters/src/host/cache";
import { verifyForkBase, verifyTarget } from "../../../adapters/src/host/git";
import { Lab } from "../../../adapters/src/lab";
import { target } from "../../../contracts/src";
import { format } from "./format";
import { OfflineGit } from "./git";
import { pipeline } from "./pipeline";
export { changeSchema, type Change } from "./schema";

export const { prepareChange, verifyChange } = pipeline({
  async open(install, base, signal) {
    const source = base === target.baseSha;
    const repo = source ? install : forkRepository(install);
    const verify = source ? verifyTarget : verifyForkBase;
    await verify(repo, { offline: true, signal });
    return new OfflineGit(repo, base, signal);
  },
  format,
  lab(install, timezone, { owner, signal, exec }) {
    const lab = new Lab(install, { timezone, owner, signal, exec });
    return lab.test.bind(lab);
  },
});
