import { expect, test } from "bun:test";
import { inputBody, maxBodyBytes } from "./body";
import { RunnerError } from "../../runner/src/rpc/protocol";

function post(body: BodyInit, length?: number) {
  return new Request("http://127.0.0.1:3757/v1/setup", {
    method: "POST",
    body,
    headers: length === undefined ? {} : { "content-length": String(length) },
  });
}

test("accept a bounded JSON object without treating escaped punctuation as keys", async () => {
  const body = {
    mode: "trial",
    filters: [{ "a:b": 'text " : escaped', value: "a\\b" }],
  };
  expect(await inputBody(post(JSON.stringify(body, null, 2)))).toEqual(body);
  const edge = '{"value":"' + "a".repeat(maxBodyBytes - 12) + '"}';
  expect(edge).toHaveLength(maxBodyBytes);
  expect(await inputBody(post(edge))).toEqual(JSON.parse(edge));
});

test("reject ambiguous, invalid and oversized bodies before dispatch", async () => {
  for (const request of [
    post('{"mode":"trial","mode":"shift"}'),
    post('{"value":[{"x":1,"\\u0078":2}]}'),
    post('{"__proto__":{}}'),
    post('{"v":{"constructor":"bad"}}'),
    post("null"),
    post("[]"),
    post('"x"'),
    post('{"missing":'),
    post('{"n":1e500}'),
    post("{}", 1),
    post("{}", 4),
    post("{}", maxBodyBytes + 1),
    post('{"a":"' + "z".repeat(maxBodyBytes) + '"}'),
    post(new Uint8Array([0xff])),
  ])
    await expect(inputBody(request)).rejects.toBeInstanceOf(RunnerError);
});

test("a cancelled upload releases the body and cannot supply a late command", async () => {
  const waiting = Promise.withResolvers<void>();
  const abort = new AbortController();
  const body = new ReadableStream<Uint8Array>(
    {
      pull() {
        waiting.resolve();
      },
    },
    { highWaterMark: 0 },
  );
  const req = new Request("http://127.0.0.1:3757/v1/shifts", {
    method: "POST",
    signal: abort.signal,
    body,
  });
  const input = inputBody(req);
  await waiting.promise;
  abort.abort();
  await expect(input).rejects.toBeInstanceOf(RunnerError);
  expect(body.locked).toBeFalse();
});
