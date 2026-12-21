import { z } from "zod";

export const runnerPort = z.int().min(1).max(65535);
const localRPC = new URL("http://127.0.0.1/rpc");
export const listenAddress = localRPC.hostname;

export function endpoint(port: number) {
  const url = new URL(localRPC.href);
  url.port = String(runnerPort.parse(port));
  return url;
}
