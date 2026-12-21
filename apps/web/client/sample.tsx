import { SampleWorkspace } from "../src/reader";
import type { Sample } from "../src/sample";
import type { usePage } from "../src/page";

declare const __NIBBLES_RECORDINGS__: Sample[];

type Page = ReturnType<typeof usePage>;
type Route = NonNullable<Page["page"]["route"]>;

type Props = {
  route: Route;
  onRoute: Page["navigate"];
  onBack: Page["back"];
  onExit: () => void;
};

export default function Sample({ route, onRoute, onBack, onExit }: Props) {
  return (
    <SampleWorkspace
      samples={__NIBBLES_RECORDINGS__}
      route={route}
      onRoute={onRoute}
      onBack={onBack}
      onExit={onExit}
    />
  );
}
