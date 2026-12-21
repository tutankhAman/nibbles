import { expect, test } from "bun:test";
import { endpoint } from "./endpoint";

test("RPC discovery selects a port and can never change the loopback origin or path", () => {
  for (const port of [1, 80, 34012, 65535]) {
    const url = endpoint(port);
    expect(url.href).toBe(
      "http://127.0.0.1" + (port === 80 ? "" : ":" + port) + "/rpc",
    );
    url.hostname = "example.org";
    expect(endpoint(port).hostname).toBe("127.0.0.1");
  }
  for (const port of [-1, 0, 1.2, NaN, 65536, "80@other"]) {
    expect(() => endpoint(port as number)).toThrow();
  }
});
