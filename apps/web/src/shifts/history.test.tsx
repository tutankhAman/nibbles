import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { recording } from "../../../runner/src/report/recordings";
import { ShiftHistory } from "./history";
import { orderedEvents, groupEvents } from "./model";

const recovery = recording();
const draft = recording("draft");
const onOpen = () => {};

test("overlapping stream pages produce one chronological log for this shift", () => {
  const { events, status } = recovery;
  const incoming = [
    ...events.slice(20),
    ...draft.events,
    ...events.slice(0, 34),
  ].reverse();
  const sorted = orderedEvents(status.shiftId, incoming);
  expect(sorted).toEqual(events);
  expect(incoming[0]).toBe(events[33]);
  expect(groupEvents(sorted)).toHaveLength(1);
  const scope = groupEvents(sorted)[0];
  expect(scope.jobs.flatMap((job) => job.events)).toEqual(events);
  const gap = scope.jobs.find((job) => job.events[0].kind === "interruption");
  expect(gap?.events.map((e) => e.seq)).toEqual([14]);
  expect(
    scope.jobs
      .filter((job) => job.jobId === "0.scan")
      .map((job) => job.attempt),
  ).toEqual([1, 2]);
  const separate = events.map((e) => ({
    ...e,
    slot: 1,
    timezone: "Asia/Kolkata",
    seq: e.seq + events.length,
  }));
  expect(groupEvents([...sorted, ...separate])).toHaveLength(2);
});

test("shift history shows the newest revision and keeps unfinished work above past records", () => {
  const active = {
    ...recovery.status,
    state: "paused" as const,
    ended: null,
    revision: 20,
  };
  const html = renderToStaticMarkup(
    <ShiftHistory
      shifts={[draft.status, active, recovery.status]}
      sample={false}
      onOpen={onOpen}
      onMore={() => {}}
    />,
  );
  expect(html).toContain("Paused");
  expect(html).toContain("Completed");
  expect(html.indexOf("Paused")).toBeLessThan(html.indexOf("Completed"));
  expect(html).toContain("date-fns");
  expect(html).toMatch(/trial/i);
  expect(html).toMatch(/draft/i);
  expect(html).toContain("UTC");
  expect(html.match(/<button/g)?.length).toBe(3);
});

test("history distinguishes an empty workspace from loading and read-only samples", () => {
  const render = (loading: boolean) =>
    renderToStaticMarkup(
      <ShiftHistory
        shifts={[]}
        sample={true}
        loading={loading}
        onOpen={onOpen}
      />,
    );
  expect(render(false)).toMatch(/no shifts/i);
  expect(render(false)).toMatch(/archived/i);
  expect(render(false)).toMatch(/read.only/i);
  expect(render(true)).toMatch(/loading/i);
  expect(render(true)).not.toMatch(/no shifts/i);
});

test("local shifts take precedence over duplicate archives and keep separate outcome labels", () => {
  const html = renderToStaticMarkup(
    <ShiftHistory
      sample={false}
      shifts={[{ ...recovery.status, ended: null, state: "running" }]}
      archives={[draft.status, recovery.status]}
      onOpen={onOpen}
      onArchive={onOpen}
    />,
  );
  expect(html.match(/class="shift-row"/g)).toHaveLength(2);
  expect(html.indexOf(">Live<")).toBeGreaterThan(0);
  expect(html.indexOf(">Archived<")).toBeGreaterThan(html.indexOf(">Live<"));
  expect(html).toContain("Completed");
});
