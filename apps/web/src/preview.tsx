import { SampleWorkspace } from "./reader";
import { usePage } from "./page";
import type { Route } from "./routes";
import type { Sample } from "./sample";
import { Brand } from "./shell";

export function Preview({ samples }: { samples: readonly Sample[] }) {
  const { page, navigate, back } = usePage(true);
  const home: Route = { sample: true, view: "home" };
  if (!page.summary) {
    return (
      <SampleWorkspace
        samples={samples}
        route={page.route}
        onRoute={navigate}
        onBack={back}
        onExit={() => navigate(home, true)}
      />
    );
  }

  const draft =
    samples.find(({ report }) => report.plan.output !== "local") ?? samples[0];
  return (
    <div className="shell">
      <a className="skip-link" href="#workspace">
        Skip to workspace
      </a>
      <header className="shell-header">
        <Brand />
      </header>
      <main className="shell-main" id="workspace" tabIndex={-1}>
        <section className="ov-card sample-settings preview-start">
          <h1>Archived · Read-only</h1>
          <p>
            Explore two recorded shifts offline. Open a finding to compare the
            test patch with its verification results.
          </p>
          <p>This file can’t connect to an account or change a repository.</p>
          <div className="preview-actions">
            {draft && (
              <button
                className="shell-pill"
                type="button"
                onClick={() =>
                  navigate({
                    sample: true,
                    view: "report",
                    shiftId: draft.status.shiftId,
                  })
                }
              >
                View archived report
              </button>
            )}
            <button
              className="shell-pill"
              type="button"
              onClick={() => navigate(home)}
            >
              Return home
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}
