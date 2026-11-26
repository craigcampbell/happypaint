import { useCallback, useEffect, useState } from "react";

// The "Page credits" card above the AI page queue: this month's sales and use,
// what is outstanding now, accounts on hold, a purchase lookup by its Stripe id
// and the moderator actions (clear a hold or a purchase lock, gift credits as an
// apology). Accounts appear only as the first 12 hex of their owner hash.
const ROOT = "/api/admin/coloring-credits";
const REASONS = {
  safety_prompt: "description refused", safety_image: "picture refused", unusable: "not line art",
  failed: "generator problem", interrupted: "server restart", not_eligible: "left the room", character: "franchise character",
};
const ERRORS = {
  invalid_owner: "Enter at least the first 12 characters of the account code.",
  owner_not_found: "No account matches that code.",
  owner_ambiguous: "More than one account matches. Enter more characters.",
  invalid_gift: "Gift between 1 and 20 credits.",
  invalid_note: "Keep the note to 80 characters on one line.",
  invalid_id: "Enter a Checkout Session id (cs_…) or a PaymentIntent id (pi_…).",
  purchase_not_found: "No credit purchase with that id.",
};
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const money = (cents) => `$${(Number(cents || 0) / 100).toFixed(2)}`;
const usd = (value) => `$${Number(value || 0).toFixed(2)}`;
const count = (value) => Number(value || 0).toLocaleString();

export default function AdminColoringCredits({ adminKey, onUnauthorized }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [working, setWorking] = useState("");
  const [lookupId, setLookupId] = useState("");
  const [purchase, setPurchase] = useState(null);
  const [gift, setGift] = useState({ credits: 1, note: "" });
  const [reload, setReload] = useState(0);

  const request = useCallback(async (path, { method = "GET", body } = {}) => {
    const response = await fetch(path, {
      method, cache: "no-store", redirect: "error",
      headers: { "x-admin-key": adminKey, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.status === 401) {
      onUnauthorized();
      throw new Error("Your admin session has expired.");
    }
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new Error(ERRORS[result?.error] || "The request failed. Please try again.");
    return result;
  }, [adminKey, onUnauthorized]);

  useEffect(() => {
    let active = true;
    request(ROOT)
      .then((result) => { if (active) { setData(result); setError(""); } })
      .catch((err) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [request, reload]);

  const act = async (key, path, body, done) => {
    if (working) return;
    setWorking(key);
    setError("");
    setNotice("");
    try {
      const result = await request(ROOT + path, { method: "POST", body });
      setNotice(done(result));
      setReload((n) => n + 1);
      return result;
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      setWorking("");
    }
  };

  const lookup = async (event) => {
    event.preventDefault();
    const id = lookupId.trim();
    setPurchase(null);
    setError("");
    setNotice("");
    if (!/^(?:cs|pi)_[A-Za-z0-9_]{1,250}$/.test(id)) { setError(ERRORS.invalid_id); return; }
    setWorking("lookup");
    try {
      setPurchase(await request(`${ROOT}/purchase?id=${encodeURIComponent(id)}`));
    } catch (err) {
      setError(err.message);
    } finally {
      setWorking("");
    }
  };

  const giftTo = async (event) => {
    event.preventDefault();
    if (!purchase) return;
    const result = await act("gift", "/gift", { owner: purchase.owner, credits: Number(gift.credits), note: gift.note.trim() },
      (r) => `Gifted ${gift.credits} ${Number(gift.credits) === 1 ? "credit" : "credits"} to ${r.owner}. Balance now ${r.balance}.`);
    if (result) {
      setPurchase({ ...purchase, balance: result.balance });
      setGift({ credits: 1, note: "" });
    }
  };

  const month = data?.month;
  const now = data?.now;
  const reasons = month ? Object.entries(month.notCharged || {}).filter(([, n]) => n > 0) : [];
  return (
    <section className="admin-section admin-coloring admin-credits" aria-labelledby="credits-admin-title">
      <div className="coloring-head">
        <div>
          <h2 id="credits-admin-title">Page credits</h2>
          <p>{!data ? "Loading…"
            : `Spending ${data.enabled ? "on" : "off"} · packs ${data.purchases ? "on sale" : "not on sale"}${data.broken ? " · the credits store cannot be written" : ""}`}</p>
        </div>
        <button type="button" onClick={() => { setNotice(""); setReload((n) => n + 1); }}>Refresh</button>
      </div>

      {data && <>
        <h3>This month</h3>
        <dl className="coloring-counts credits-counts" aria-label="Page credits this month">
          <div><dt>Credits sold</dt><dd>{count(month.sold)}</dd></div>
          <div><dt>Gross</dt><dd>{money(month.grossCents)}</dd></div>
          <div><dt>Credit pages</dt><dd>{count(month.creditPages)}</dd></div>
          <div><dt>Jam Pass pages</dt><dd>{count(month.passPages)}</dd></div>
          <div><dt>Model spend</dt><dd>{usd(month.modelUsd)}</dd></div>
          <div><dt>Credits refunded · disputed</dt><dd>{count(month.refunds)} · {count(month.disputes)}</dd></div>
        </dl>
        <p className="credits-admin-line">
          {count(month.purchases)} {month.purchases === 1 ? "pack" : "packs"}, {count(month.testPurchases)} test · credit-funded model spend {usd(month.creditModelUsd)}
          {" "}(today {usd(data.today?.creditModelUsd)} of {usd(data.today?.ceilingUsd)}) · gifted {count(month.gifted)}
        </p>
        <p className="credits-admin-line">Not charged: {reasons.length ? reasons.map(([reason, n]) => `${REASONS[reason] || reason} ${count(n)}`).join(" · ") : "none"}</p>

        <h3>Now</h3>
        <dl className="coloring-counts credits-counts" aria-label="Page credits now">
          <div><dt>Unused credits</dt><dd>{count(now.outstanding)}</dd></div>
          <div><dt>Accounts</dt><dd>{count(now.accounts)}</dd></div>
          <div><dt>Negative balance</dt><dd>{count(now.negative)}</dd></div>
          <div><dt>Credits held now</dt><dd>{count(now.holds)}</dd></div>
          <div><dt>Review holds</dt><dd>{count(now.reviewHolds)}</dd></div>
          <div><dt>Pages awaiting review</dt><dd>{count(data.pendingReview)}</dd></div>
        </dl>
        <p className="credits-admin-line">
          Cooling off {count(now.coolingOff)} · purchase locks {count(now.purchaseLocks)}{now.malformed ? ` · unreadable account files ${count(now.malformed)}` : ""}
          {" "}· page store {data.store.usedMb} of {data.store.capMb} MB, {count(data.store.entries)} of {count(data.store.capEntries)} entries
          {data.store.full ? " (full)" : data.store.nearlyFull ? " (nearly full: packs paused)" : ""}
        </p>

        <h3>Paused accounts</h3>
        {data.holdList?.length ? (
          <ul className="coloring-list">
            {data.holdList.map((row) => (
              <li key={row.owner}>
                <div className="coloring-row">
                  <div>
                    <strong><code>{row.owner}</code> · {row.kind === "review" ? "review hold" : `cooling off (${row.cause})`}</strong>
                    <small>{row.kind === "review" ? `since ${dateFormat.format(row.since)}` : `until ${dateFormat.format(row.until)}`} · {row.refusals30} {row.refusals30 === 1 ? "refusal" : "refusals"} in 30 days</small>
                  </div>
                  <button type="button" disabled={Boolean(working)} onClick={() => act(`hold-${row.owner}`, "/clear-hold", { owner: row.owner },
                    (r) => (r.cleared ? `Hold cleared for ${r.owner}.` : `Nothing to clear for ${r.owner}.`))}>
                    {working === `hold-${row.owner}` ? "Clearing…" : "Clear hold"}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : <p className="admin-empty">No account is paused.</p>}
      </>}

      <h3>Find a purchase</h3>
      <form className="coloring-filters" onSubmit={lookup}>
        <label>Checkout Session or PaymentIntent id
          <input value={lookupId} onChange={(event) => setLookupId(event.target.value)} placeholder="cs_… or pi_…"
            maxLength={255} spellCheck={false} autoCapitalize="off" autoComplete="off" />
        </label>
        <button type="submit" disabled={working === "lookup"}>{working === "lookup" ? "Looking…" : "Find"}</button>
      </form>
      {purchase && (
        <div className="credits-purchase">
          <p>
            <strong>{purchase.test ? "Test purchase" : `${purchase.credits} credits (${purchase.pack})`}</strong> · {money(purchase.cents)} · {dateFormat.format(purchase.at)}
            <br />Account <code>{purchase.owner}</code> · balance {purchase.balance} · credits taken back: {purchase.refundRev} by refunds, {purchase.disputeRev} by disputes
          </p>
          <form className="coloring-filters" onSubmit={giftTo}>
            <label>Credits to gift
              <input type="number" min="1" max="20" step="1" value={gift.credits} required
                onChange={(event) => setGift({ ...gift, credits: event.target.value })} />
            </label>
            <label>Note (kept with the gift, not shown to the person)
              <input value={gift.note} maxLength={80} onChange={(event) => setGift({ ...gift, note: event.target.value })} />
            </label>
            <button type="submit" disabled={Boolean(working)}>{working === "gift" ? "Gifting…" : `Gift ${gift.credits || ""} ${Number(gift.credits) === 1 ? "credit" : "credits"}`}</button>
            <button type="button" disabled={Boolean(working)} onClick={() => act("lock", "/clear-lock", { owner: purchase.owner },
              (r) => (r.cleared ? `Purchase lock cleared for ${r.owner}.` : `${r.owner} has no purchase lock.`))}>
              {working === "lock" ? "Clearing…" : "Clear purchase lock"}
            </button>
          </form>
        </div>
      )}
      {notice && <p className="coloring-notice" role="status">{notice}</p>}
      {error && <p className="admin-error" role="alert">{error}</p>}
    </section>
  );
}
