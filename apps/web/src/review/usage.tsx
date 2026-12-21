import type { Report } from "../../../runner/src/report";
import { count } from "./context";

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

function amount(micros: number, requests: number) {
  return requests > 0 ? usd.format(micros / 1_000_000) : "—";
}

export function Usage({ report }: { report: Report }) {
  const { plan, totals, pricing, checks } = report;
  const draft = checks.output === "draft";
  const incomplete =
    pricing.unpricedRequests > 0 ||
    totals.unknown > 0 ||
    totals.reservedRequests > 0;

  return (
    <section className="ev-panel ev-usage">
      <h2>Usage</h2>
      <dl className="ev-detail-list">
        <div>
          <dt>Requests</dt>
          <dd>
            {count(totals.requests)} / {count(plan.requestLimit)}
          </dd>
        </div>
        <div>
          <dt>Tokens</dt>
          <dd>
            {count(totals.tokens)} / {count(plan.tokenLimit)}
          </dd>
        </div>
        {draft && (
          <div>
            <dt>PRs</dt>
            <dd>
              {count(totals.prs)} / {count(plan.prLimit)}
            </dd>
          </div>
        )}
        {totals.reservedRequests > 0 && (
          <div>
            <dt>Reserved requests</dt>
            <dd>{count(totals.reservedRequests)}</dd>
          </div>
        )}
        {totals.reservedTokens > 0 && (
          <div>
            <dt>Reserved tokens</dt>
            <dd>{count(totals.reservedTokens)}</dd>
          </div>
        )}
        {draft && totals.reservedPrs > 0 && (
          <div>
            <dt>Reserved PRs</dt>
            <dd>{count(totals.reservedPrs)}</dd>
          </div>
        )}
        <div>
          <dt>Held operations</dt>
          <dd>{count(totals.unknown)}</dd>
        </div>
        <div>
          <dt>Priced estimate</dt>
          <dd>{amount(totals.estimatedUsdMicros, pricing.pricedRequests)}</dd>
        </div>
        <div>
          <dt>Covered amount</dt>
          <dd>{amount(totals.coveredUsdMicros, pricing.coveredRequests)}</dd>
        </div>
      </dl>
      {totals.unknown > 0 && (
        <p className="ev-tag ev-warn">
          Reconcile held operations before retrying.
        </p>
      )}
      <p className="ev-subtle">
        {count(pricing.pricedRequests)} priced ·{" "}
        {count(pricing.unpricedRequests)} unpriced ·{" "}
        {count(pricing.coveredRequests)} covered
      </p>
      {incomplete && <p className="ev-tag ev-warn">Total cost unknown</p>}
      <p className="ev-subtle">
        Meta Model API runs planning and investigation. Tirion proposes test
        changes.
      </p>
    </section>
  );
}
