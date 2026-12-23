import { SampleWorkspace } from "../src/reader";
import type { Sample } from "../src/sample";
import type { usePage } from "../src/page";

declare const __NIBBLES_RECORDINGS__: string;

// Only decode the recorded history when the read-only workspace opens.
const bytes = Uint8Array.from(atob(__NIBBLES_RECORDINGS__), (c) =>
  c.charCodeAt(0),
);
const stream = new Blob([bytes])
  .stream()
  .pipeThrough(new DecompressionStream("gzip"));
const recordings: Sample[] = await new Response(stream).json();

type Page = ReturnType<typeof usePage>;
type Route = NonNullable<Page["page"]["route"]>;

type Props = {
  embedded?: boolean;
  route: Route;
  onRoute: Page["navigate"];
  onBack: Page["back"];
  onExit: () => void;
};

export default function Sample({
  embedded,
  route,
  onRoute,
  onBack,
  onExit,
}: Props) {
  return (
    <SampleWorkspace
      canPair
      embedded={embedded}
      samples={recordings}
      route={route}
      onRoute={onRoute}
      onBack={onBack}
      onExit={onExit}
    />
  );
}
