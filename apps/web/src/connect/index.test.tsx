import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Connect, type ConnectApi } from "./index";

test("uninitialized modes never expose action controls or issue calls during render", () => {
  let reads = 0;
  const blocked = async () => {
    reads++;
    throw Error("cannot run during render");
  };
  const api: ConnectApi = {
    load: blocked,
    account: blocked,
    save: blocked,
    check: blocked,
    start: blocked,
    preflight: blocked,
  };
  for (const mode of ["setup", "launch", "settings"] as const) {
    const html = renderToStaticMarkup(
      <Connect
        mode={mode}
        api={api}
        onClose={() => {}}
        onStarted={() => {}}
        onSetup={() => {}}
        onConfigure={() => {}}
        onLogout={() => {}}
      />,
    );
    expect(html).toContain("Loading");
    expect(html).not.toMatch(
      /Run trial|Run 5-minute|Start night shift|type="password"|untrusted/i,
    );
  }
  expect(reads).toBe(0);
});
