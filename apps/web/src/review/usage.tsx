import { emberEstimate } from "./ember";
import type { MorningReportProps } from "./types";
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

export function Usage({
  report,
  events = [],
}: Pick<MorningReportProps, "report" | "events">) {
  const ember = emberEstimate(report, events);
  const { plan, totals, pricing, checks, localScans } = report;
  const draft = checks.output === "draft";
  const incomplete =
    pricing.unpricedRequests > 0 || totals.reservedRequests > 0;

  return (
    <section className="ev-panel ev-usage">
      <h2>Usage</h2>
      <p>
        <strong>Muse Ember 1.1</strong> · Planning and investigation
      </p>
      {ember && (
        <>
          <p aria-live="polite">
            {count(ember.requests)} recorded calls ·{" "}
            <strong>{usd.format(ember.usd)} estimated</strong>
          </p>
          <p className="ev-subtle">
            {count(ember.input)} input tokens and {count(ember.output)} output
            tokens including reasoning. Assumes no cache discount.
          </p>
        </>
      )}
      <p className="ev-subtle">
        Meta rates per million tokens · $0.07 input · $0.002 cached input ·
        $0.35 output
      </p>
      <p>
        <strong>Tirion</strong> · Test proposals
      </p>
      <dl className="ev-detail-list">
        <div>
          <dt>Priced estimate</dt>
          <dd>{amount(totals.estimatedUsdMicros, pricing.pricedRequests)}</dd>
        </div>
        <div>
          <dt>Covered amount</dt>
          <dd>{amount(totals.coveredUsdMicros, pricing.coveredRequests)}</dd>
        </div>
      </dl>
      <p>
        <strong>Shift totals</strong>
      </p>
      <dl className="ev-detail-list">
        <div>
          <dt>Requests</dt>
          <dd>
            {count(totals.requests)} / {count(plan.requestLimit)}
          </dd>
        </div>
        <div>
          <dt>Token budget used</dt>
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
      </dl>
      {totals.unknown > 0 && (
        <p className="ev-subtle">
          {plan.onUncertainModel
            ? "Model requests stopped after a missing receipt. The estimate excludes that request."
            : "Reconcile held operations before retrying."}
        </p>
      )}
      {localScans && (
        <>
          {plan.onForkUnavailable && !totals.unknown && (
            <p className="ev-tag ev-warn">
              Fork unavailable. Model requests stopped before the next charge.
            </p>
          )}
          <dl className="ev-detail-list">
            <div>
              <dt>Local scans</dt>
              <dd>{count(localScans.studies)}</dd>
            </div>
            <div>
              <dt>Controls rechecked</dt>
              <dd>{count(localScans.controls)}</dd>
            </div>
            <div>
              <dt>Survivors rechecked</dt>
              <dd>{count(localScans.survivors)}</dd>
            </div>
            <div>
              <dt>Unconfirmed</dt>
              <dd>{count(localScans.unconfirmed)}</dd>
            </div>
          </dl>
          <p className="ev-subtle">
            Omega rechecked mutations with the existing suite. These checks add
            no new tests or detections.
          </p>
        </>
      )}
      <p className="ev-subtle">
        Receipts · {count(pricing.pricedRequests)} priced ·{" "}
        {count(pricing.unpricedRequests)} unpriced ·{" "}
        {count(pricing.coveredRequests)} covered
      </p>
      {incomplete && <p className="ev-subtle">Final bill unconfirmed</p>}
    </section>
  );
}
