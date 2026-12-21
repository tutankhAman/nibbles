import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";

export function isMountPath(path: string) {
  return (
    isAbsolute(path) &&
    !path.split("/").includes("..") &&
    !/[\p{Cc}",']/u.test(path)
  );
}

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
