import { verifyTarget } from "../../../adapters/src/host/git";
import { Lab } from "../../../adapters/src/lab";
import { target } from "../../../contracts/src";
import { format } from "./format";
import { OfflineGit } from "./git";
import { pipeline } from "./pipeline";
export { changeSchema, type Change } from "./schema";

export const { prepareChange, verifyChange } = pipeline({
  async open(install, signal) {
    await verifyTarget(install, { offline: true, signal });
    return new OfflineGit(install, target.baseSha, signal);
  },
  format,
  lab(install, timezone, { owner, signal, exec }) {
    const lab = new Lab(install, { timezone, owner, signal, exec });
    return lab.test.bind(lab);
  },
});
