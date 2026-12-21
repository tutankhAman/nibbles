import { expect, test } from "bun:test";
import { reviewedSamples } from "../sample-data";
import { followEvents } from "../src/stream";
import { EventStreams } from "./events";

const streams = new EventStreams({ capacity: 1 });
const [draft, recovery] = reviewedSamples();

function playback(
  { events, status }: typeof draft,
  after: number,
  interrupt?: number,
) {
  const controller = new AbortController();
  const received: number[] = [];
  const { shiftId } = status;
  const result = followEvents({
    shiftId,
    after,
    csrf: "f".repeat(64),
    signal: controller.signal,
    request: async (path, init) =>
      streams.response(
        new Request("http://127.0.0.1:3757" + path, init),
        shiftId,
        {
          status: async () => ({
            shiftId,
            ended: status.ended,
            latest: events.at(-1) ?? null,
          }),
          events: async (offset, limit) => events.slice(offset, offset + limit),
        },
        () => true,
      ),
    onCommit: (seq) => {
      received.push(seq);
      if (seq === interrupt) controller.abort();
    },
  });
  return { result, received };
}

test("closing the dashboard in the middle of a page resumes at the last displayed event", async () => {
  for (const sample of [draft, recovery]) {
    const { events } = sample;
    const interrupted = playback(sample, 0, 7);
    const previous = await interrupted.result;
    expect(previous).toEqual({ reason: "aborted", cursor: 7 });
    expect(interrupted.received).toEqual([1, 2, 3, 4, 5, 6, 7]);

    const resumed = playback(sample, previous.cursor);
    expect(await resumed.result).toEqual({
      reason: "done",
      cursor: events.length,
    });
    expect([...interrupted.received, ...resumed.received]).toEqual(
      events.map(({ seq }) => seq),
    );
  }
});

test("a client ahead of the saved history resyncs without replaying another shift", async () => {
  const after = recovery.events.length + 1;
  const { result, received } = playback(recovery, after);
  expect(await result).toEqual({ reason: "resync", cursor: after });
  expect(received).toEqual([]);
});
