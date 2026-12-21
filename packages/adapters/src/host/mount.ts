import { lstatSync, realpathSync } from "node:fs";

export function isBindSource(
  path: string,
  kind: "directory" | "file" = "directory",
) {
  try {
    const info = lstatSync(path);
    const matches = kind === "file" ? info.isFile() : info.isDirectory();
    return matches && realpathSync(path) === path;
  } catch {
    return false;
  }
}
