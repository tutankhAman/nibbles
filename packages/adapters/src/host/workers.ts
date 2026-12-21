import { digest } from "../../../contracts/src";

export const image =
  "node@sha256:46b1474ea201f33d5e7e48161021d9951de265d886ec0e638ebfb430ac3e84be";

const hex = /^[0-9a-f]{64}$/;
export function validateOwner(owner: string) {
  if (typeof owner !== "string" || !hex.test(owner))
    throw Error("Invalid worker owner");
}

export function workerLabels(cacheRoot: string, name: string, owner?: string) {
  if (owner === undefined) return [];
  validateOwner(owner);
  return [
    "--label",
    "io.nibbles.owner=" + owner,
    "--label",
    "io.nibbles.scope=" + digest(cacheRoot),
    "--label",
    "io.nibbles.worker=" + name,
  ];
}
