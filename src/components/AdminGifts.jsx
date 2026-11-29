// The "Jam Pass gifts" card on /admin (docs/specs/gift.md 7.8, 7.10): the gift
// setup's state, counts, the payments that need a manual refund in Stripe, and a
// read-only check of one payment before refunding it. It never shows a code, a
// note, a buyer or a recipient.
import { useState } from "react";
import "./admin-gifts.css";

const MODES = {
  ready: "ready", paused: "sales paused", off: "off", redeem_only: "unwrap only", misconfigured: "check setup",
  store_unreadable: "store unreadable",
};
const count = (value) => (Number(value) || 0).toLocaleString();
const day = (ms) => (ms ? new Date(ms).toLocaleDateString() : "");

export default function AdminGifts({ status, adminKey, onUnauthorized }) {
  const [payment, setPayment] = useState("");
  const [answer, setAnswer] = useState(null);
  const [busy, setBusy] = useState(false);
  // Failed refunds count while they wait to be refunded again (refundsFailedOpen); the rest are every alert so far.
  const failedOpen = Number(status.refundsFailedOpen ?? status.refundsFailed) || 0;
  const failedRedone = Math.max(0, (Number(status.refundsFailed) || 0) - failedOpen);
  const refunds = (Number(status.unmatchedPayments) || 0) + (Number(status.erasedAccountPayments) || 0) + (Number(status.fraudWarnings) || 0) +
    failedOpen;
  const lookup = async (event) => {
    event.preventDefault();
    setBusy(true);
    setAnswer(null);
    try {
      const res = await fetch("/api/admin/gifts/lookup", {
        method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", "x-admin-key": adminKey },
        body: JSON.stringify({ paymentIntent: payment.trim() }),
      });
      if (res.status === 401) { onUnauthorized?.(); return; }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setAnswer({ error: data.error === "invalid_payment_intent" ? "That isn’t a payment id. Copy the pi_… id from the payment’s page in Stripe." : "The check didn’t work. Try again." });
      else setAnswer(data);
    } catch {
      setAnswer({ error: "The check didn’t work. Try again." });
    }
    setBusy(false);
  };
  const answerLine = !answer ? "" : answer.error ? answer.error : !answer.found ? "No gift was made from this payment."
    : answer.status === "unredeemed" ? `Waiting to be unwrapped (${answer.plan}, bought ${day(answer.createdAt)}${answer.live ? "" : ", test mode"}). A refund cancels the code.`
    : answer.status === "redeemed" ? `Unwrapped on ${day(answer.redeemedAt)}${answer.selfRedeemed ? " by the account that bought it" : ""}. A refund now keeps the time it gave.`
    : `Canceled (${String(answer.voidReason || "").replace(/_/g, " ")}) on ${day(answer.voidedAt)}.${answer.refundFailed ? " Its refund failed in Stripe: refund it again." : ""}`;
  return (
    <section className="admin-section">
      <h2>Jam Pass gifts <span className="admin-badge">{MODES[status.mode] || status.mode}</span></h2>
      <div className="metric-grid">
        <div className="metric">
          <span className={`metric-num ${status.mode === "misconfigured" || status.mode === "store_unreadable" ? "is-bad" : "is-ok"}`}>{status.mode === "ready" ? "On sale" : MODES[status.mode] || status.mode}</span>
          <span className="metric-label">Gifts</span>
          <span className="metric-sub">{status.reason ? status.reason.replace(/_/g, " ") : status.catalogValidated ? "catalog verified" : "nothing to sell"}{status.adaptivePricingParam === false ? " · Stripe refused the US-dollar setting: see setup step 1" : ""}</span>
        </div>
        <div className="metric">
          <span className="metric-num">{count(status.sold)}</span>
          <span className="metric-label">Sold</span>
          <span className="metric-sub">{count(status.unredeemed)} waiting · {count(status.redeemed)} unwrapped · {count(status.voided)} canceled</span>
        </div>
        <div className="metric">
          <span className="metric-num">{count(status.holdersRunning)}</span>
          <span className="metric-label">Gift passes running</span>
          <span className="metric-sub">{count(status.holdersSaved)} saved behind a subscription</span>
        </div>
        <div className="metric">
          <span className={`metric-num ${refunds ? "is-bad" : "is-ok"}`}>{count(refunds)}</span>
          <span className="metric-label">Need a refund in Stripe</span>
          <span className="metric-sub">unmatched {count(status.unmatchedPayments)} · erased accounts {count(status.erasedAccountPayments)} · fraud warnings {count(status.fraudWarnings)} · failed refunds {count(failedOpen)}{failedRedone ? ` (${count(failedRedone)} refunded again)` : ""}</span>
        </div>
        <div className="metric">
          <span className={`metric-num ${status.refundedAfterRedeem || status.disputedAfterRedeem ? "is-warn" : "is-ok"}`}>{count((Number(status.refundedAfterRedeem) || 0) + (Number(status.disputedAfterRedeem) || 0))}</span>
          <span className="metric-label">Refunded or disputed after unwrapping</span>
          <span className="metric-sub">self-unwrapped then disputed: {count(status.selfRedeemedDisputes)} · notes refused: {count(status.notesRefused)}</span>
        </div>
      </div>
      <form className="admin-gift-lookup" onSubmit={lookup}>
        <label htmlFor="admin-gift-payment">Check a payment before refunding: paste the Stripe payment id</label>
        <div>
          <input id="admin-gift-payment" value={payment} onChange={(event) => setPayment(event.target.value)} placeholder="pi_…" autoComplete="off" spellCheck={false} />
          <button type="submit" disabled={busy || !payment.trim()}>Check</button>
        </div>
        {answerLine ? <p role="status">{answerLine}</p> : null}
      </form>
    </section>
  );
}
