// /credits: coloring-page credits for a grown-up's own account. The balance,
// the packs (bought through Stripe Checkout behind the adult confirmation),
// and the account's history of purchases, pages made and attempts that
// weren't charged. Never shown inside the canvas.
//
// Anonymous-first: without accounts (or with credits switched off) the page
// says credits aren't available and points at the free library. Nothing here
// writes browser storage; the pack picked before a sign-in travels as ?pack=.

import { useCallback, useEffect, useRef, useState } from "react";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import { getSession, isCloudConfigured, onAuthStateChange } from "../utils/auth";
import { createInviteCode } from "../utils/social";
import { isCanceled } from "../utils/cancellation";
import { creditPack, holdMessage } from "../data/coloringCredits";
import "./credits.css";

const ERRORS = {
  balance_limit: "You can hold up to 200 page credits. Use some before buying more.",
  daily_purchase_limit: "You’ve bought three packs today. Try again tomorrow.",
  purchase_locked: "Purchases are paused on this account. Contact us if you think this is a mistake.",
  slow_down: "Please wait a moment before trying again.",
  checkout_in_progress: "A checkout is already open for this account. Finish or cancel it first.",
};
const NOT_CHARGED = {
  safety_prompt: "the description didn’t pass the safety check",
  safety_image: "the picture didn’t pass the safety check",
  unusable: "the picture wasn’t clear line art",
  failed: "the generator had a problem",
  interrupted: "the server restarted",
  not_eligible: "you left the room",
  character: "we can’t make pages of characters owned by other companies",
};
const FINE_PRINT = "Credits are for making coloring pages on Drawesome. They don’t expire, have no cash value, and can’t be traded, given to someone else or turned into Drops. You only use a credit when you get a page. Ask us within 14 days to refund a pack you haven’t used.";

// Where a checkout return ends when Stripe has not confirmed a grant.
const CONFIRM_STILL = "Stripe is still confirming this payment. Your page credits will show here once it does.";
const CONFIRM_ENDINGS = {
  invalid_checkout_session: "We couldn’t find that checkout on this account. If you were charged, contact us.",
  checkout_session_not_found: "We couldn’t find that checkout on this account. If you were charged, contact us.",
  checkout_session_not_owned: "We couldn’t find that checkout on this account. If you were charged, contact us.",
  account_deleted: "This account is being deleted, so no page credits were added. Contact us about a refund.",
  account_deletion_pending: "This account is being deleted, so no page credits were added. Contact us about a refund.",
  sign_in_required: "Sign in again to see your page credits.",
};
const CONFIRM_SIGNED_OUT = "Sign in to see your page credits. If you paid, they’ll be added to your account.";

const pageCredits = (n) => `${n} page ${Math.abs(n) === 1 ? "credit" : "credits"}`;
const dollars = (cents) => (Number.isSafeInteger(cents) && cents >= 0 ? `$${(cents / 100).toFixed(2)}` : "");
const signedDelta = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "0");
const returnPack = () => {
  const id = new URLSearchParams(window.location.search).get("pack");
  return creditPack(id) ? id : "";
};

function rowText(row) {
  switch (row.kind) {
    case "bought": {
      const amount = dollars(row.cents);
      return `Bought ${pageCredits(creditPack(row.pack)?.credits ?? row.delta)}${amount ? ` · ${amount}` : ""}`;
    }
    case "test_purchase": return "Test purchase · no credits";
    case "used": return "Made a coloring page";
    case "not_charged": return `Not charged: ${NOT_CHARGED[row.reason] || NOT_CHARGED.failed}`;
    case "refunded": return "Refund";
    case "refund_reversed": return "Refund reversed";
    case "disputed": return "Payment disputed";
    case "dispute_won": return "Dispute resolved";
    case "gift": return "Gift from Drawesome";
    default: return "Balance change";
  }
}

function link(onNavigate, href) {
  return (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    onNavigate(href);
  };
}

export default function CreditsPage({ onNavigate }) {
  const [session, setSession] = useState(null);
  const [sessionChecked, setSessionChecked] = useState(!isCloudConfigured);
  const [config, setConfig] = useState(null);
  const [me, setMe] = useState(null); // { profileId, status: "ready" | "expired" | "error", data }
  const [pack, setPack] = useState(returnPack);
  const [adultConfirmed, setAdultConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState(() => {
    const result = new URLSearchParams(window.location.search).get("checkout");
    if (result === "success") return "Stripe is confirming your payment. This may take a few seconds.";
    // Accepts the legacy ?checkout=cancelled spelling.
    if (isCanceled(result)) return "Nothing was charged. You can come back whenever you’re ready.";
    return "";
  });
  const historyRef = useRef(null);
  const scrolledToHistory = useRef(false);
  const token = session?.access_token || "";
  const profileId = session?.user?.id || "";

  useEffect(() => {
    document.title = "Coloring page credits: Drawesome";
  }, []);

  useEffect(() => {
    let active = true;
    getSession().then((value) => {
      if (!active) return;
      setSession(value);
      setSessionChecked(true);
    });
    const unsubscribe = onAuthStateChange((value) => { if (active) setSession(value); });
    fetch("/api/billing/config", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((value) => { if (active) setConfig(value || {}); })
      .catch(() => { if (active) setConfig({}); });
    return () => { active = false; unsubscribe(); };
  }, []);

  const loadMe = useCallback(async () => {
    if (!token) return null;
    try {
      const res = await fetch("/api/credits/me", { cache: "no-store", headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json().catch(() => null);
      const next = res.ok && data
        ? { profileId, status: "ready", data }
        : { profileId, status: res.status === 401 ? "expired" : "error", data: null };
      setMe(next);
      return next.data;
    } catch {
      setMe({ profileId, status: "error", data: null });
      return null;
    }
  }, [token, profileId]);

  // A purchase or a page made in another tab shows up when this one comes back.
  useEffect(() => {
    if (!token) { setMe(null); return undefined; }
    loadMe();
    const refresh = () => { if (document.visibilityState !== "hidden") loadMe(); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [token, loadMe]);

  // Stripe redirects before its webhook is guaranteed to have run: confirm the
  // exact Checkout Session, and retry briefly while Stripe is still settling.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sessionId = params.get("session_id");
    if (!token || params.get("checkout") !== "success") return undefined;
    if (!sessionId) { setMessage(CONFIRM_STILL); return undefined; }
    let active = true;
    let timer = 0;
    let tries = 0;
    const attempt = async () => {
      tries += 1;
      try {
        const res = await fetch("/api/credits/checkout/confirm", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ sessionId }),
        });
        const data = await res.json().catch(() => ({}));
        if (!active) return;
        if (res.ok) {
          const fresh = await loadMe();
          if (!active) return;
          if (data.test) {
            setMessage("Test purchase recorded. Stripe test mode adds no credits.");
          } else {
            const bought = fresh?.history?.find((row) => row.kind === "bought");
            const added = creditPack(bought?.pack)?.credits ?? bought?.delta;
            setMessage(added > 0 ? `Payment received. ${pageCredits(added)} added.` : "Payment received. Your page credits were added.");
          }
          return;
        }
        const settling = res.status === 409 && (data.error === "payment_pending" || data.error === "checkout_not_complete");
        if (settling && tries < 8) {
          timer = window.setTimeout(attempt, 2000);
          return;
        }
        // Anything else ends here with a message that stays true; the webhook
        // still grants a paid pack, so show what we have.
        if (res.status === 401) setMe({ profileId, status: "expired", data: null });
        else loadMe();
        setMessage(CONFIRM_ENDINGS[data.error] || CONFIRM_STILL);
      } catch {
        if (!active) return;
        if (tries < 8) timer = window.setTimeout(attempt, 2000);
        else setMessage(CONFIRM_STILL);
      }
    };
    attempt();
    return () => { active = false; window.clearTimeout(timer); };
  }, [token, loadMe, profileId]);

  // A success return nobody here can confirm (signed out, or the session
  // lapsed) still ends with a line that stays true: the webhook grants a paid
  // pack to the account that bought it.
  useEffect(() => {
    if (!sessionChecked || token) return;
    if (new URLSearchParams(window.location.search).get("checkout") !== "success") return;
    setMessage(isCloudConfigured ? CONFIRM_SIGNED_OUT : "");
  }, [sessionChecked, token]);

  const credits = config?.coloringCredits;
  const available = Boolean(isCloudConfigured && credits?.enabled === true);
  const packs = available && credits.purchases === true && Array.isArray(credits.packs) ? credits.packs : [];
  const onSale = packs.length > 0;
  const chosen = packs.find((p) => p.id === pack) || null;
  const mine = me && me.profileId === profileId ? me : null;
  const account = mine?.status === "ready" ? mine.data : null;
  const history = Array.isArray(account?.history) ? account.history : [];
  // Credits switched off still show what an account holds.
  const showAccount = Boolean(account && (available || account.balance !== 0 || history.length > 0));
  const signInPath = `/signup?return=${encodeURIComponent(chosen ? `/credits?pack=${chosen.id}` : "/credits")}`;

  useEffect(() => {
    if (scrolledToHistory.current || window.location.hash !== "#history" || !historyRef.current) return;
    scrolledToHistory.current = true;
    historyRef.current.scrollIntoView({ block: "start" });
  }, [showAccount, history.length]);

  const buy = async () => {
    if (!session) { onNavigate(signInPath); return; }
    if (!chosen || !adultConfirmed) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/credits/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ pack: chosen.id, adultConfirmed: true, termsVersion: config?.termsVersion }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && typeof data.url === "string" && data.url.startsWith("https://")) {
        window.location.href = data.url;
        return;
      }
      if (data.error === "sign_in_required") {
        setMe({ profileId, status: "expired", data: null });
      } else if (data.error === "purchases_unavailable") {
        setConfig((current) => ({ ...current, coloringCredits: { ...current?.coloringCredits, purchases: false, packs: [] } }));
      }
      setError(ERRORS[data.error] || "Secure checkout is temporarily unavailable. Please try again.");
    } catch {
      setError("Secure checkout is temporarily unavailable. Please try again.");
    }
    setBusy(false);
  };

  const buttonLabel = busy ? "Opening secure checkout…"
    : !config || !sessionChecked ? "Checking availability…"
    : !onSale ? "Page credits aren’t on sale right now"
    : !session ? "Create an account or sign in"
    : chosen ? `Buy ${pageCredits(chosen.credits)}`
    : "Buy page credits";
  const buttonDisabled = busy || !config || !sessionChecked || !onSale || Boolean(session && (!chosen || !adultConfirmed));

  return (
    <div className="credits-page">
      <SiteNav onNavigate={onNavigate} current="/credits" />
      <main className="credits-main">
        <header className="credits-hero">
          <h1>Coloring page credits</h1>
          <p className="credits-lead">Describe anything and get a coloring page made for you. One credit makes one page.</p>
        </header>

        {message ? <p className="credits-message" role="status">{message}</p> : null}

        {isCloudConfigured && !config ? <p className="credits-note" role="status">Checking availability…</p> : null}

        {(!isCloudConfigured || (config && !available)) && (
          <section className="credits-card credits-unavailable" aria-label="Availability">
            <p>Coloring page credits aren’t available on this site.</p>
            <a href="/draw" onClick={link(onNavigate, "/draw")}>Browse the free coloring library</a>
          </section>
        )}

        <div className={"credits-layout" + (showAccount ? " has-history" : "")}>
          <div className="credits-column">
            {mine?.status === "expired" && (
              <section className="credits-card" aria-label="Sign in again">
                <p>Your sign-in has expired.</p>
                <a href="/signup?return=/credits&reauth=1" onClick={link(onNavigate, "/signup?return=/credits&reauth=1")}>Sign in again</a>
              </section>
            )}
            {mine?.status === "error" && (
              <p className="credits-note" role="alert">Your page credits can’t be shown right now. Please try again later.</p>
            )}

            {showAccount && (
              <section className="credits-card credits-balance" aria-labelledby="credits-balance-title">
                <h2 id="credits-balance-title" className="credits-visually-hidden">Your page credits</h2>
                {account.balance > 0 ? <>
                  <p className="credits-balance-count"><strong>{account.balance}</strong> page {account.balance === 1 ? "credit" : "credits"}</p>
                  <p>{available
                    ? "Use them in a private Art Jam you own: Coloring sheets → Make an AI page."
                    : "Making pages with credits is paused on this site right now. Your credits are safe."}</p>
                </> : account.balance === 0
                  ? <p className="credits-balance-count">You don’t have any page credits yet.</p>
                  : <p className="credits-balance-count">Your balance is {account.balance} because a payment was refunded or disputed. New credits pay this back first.</p>}
                {account.pass ? <p>Your Jam Pass also includes {account.pass.remaining} of {account.pass.limit} pages this month.</p> : null}
                {account.hold ? <p className="credits-hold" role="status">{holdMessage(account.hold)}</p> : null}
                {account.purchaseLock ? <p className="credits-hold">{ERRORS.purchase_locked}</p> : null}
                {available && (
                  <button type="button" className="credits-secondary" onClick={() => onNavigate(`/join/${createInviteCode()}?color=1`)}>
                    Start an Art Jam
                  </button>
                )}
              </section>
            )}

            {available && (
              <section className="credits-card credits-buy" aria-labelledby="credits-buy-title">
                <h2 id="credits-buy-title">Add page credits</h2>
                {onSale ? <>
                  <div className="credits-packs" role="radiogroup" aria-labelledby="credits-buy-title">
                    {packs.map((option) => (
                      <label key={option.id} className={"credits-pack" + (pack === option.id ? " is-on" : "")}>
                        <input type="radio" name="credits-pack" value={option.id} checked={pack === option.id}
                          onChange={() => { setPack(option.id); setError(""); }} />
                        <span><strong>{option.credits} pages</strong> · {option.display} · {option.perPage} a page</span>
                      </label>
                    ))}
                  </div>
                  {credits.tax ? <p className="credits-tax">Plus tax where it applies.</p> : null}
                </> : null}
                {session && onSale ? (
                  <label className="credits-adult">
                    <input type="checkbox" checked={adultConfirmed} onChange={(event) => setAdultConfirmed(event.target.checked)} />
                    <span>I am an adult and authorize this purchase.</span>
                  </label>
                ) : null}
                <button type="button" className="credits-primary" disabled={buttonDisabled} onClick={buy}>{buttonLabel}</button>
                {error ? <p className="credits-error" role="alert">{error}</p> : null}
                {sessionChecked && !session ? (
                  <p className="credits-signin">
                    <a href={signInPath + "&mode=login"} onClick={link(onNavigate, signInPath + "&mode=login")}>Sign in</a> to buy page credits and see your history.
                  </p>
                ) : null}
                <p className="credits-fine">{FINE_PRINT}</p>
              </section>
            )}
          </div>

          {showAccount && (
            <section className="credits-card credits-history" id="history" ref={historyRef} aria-labelledby="credits-history-title">
              <h2 id="credits-history-title">Your credit history</h2>
              {history.length ? <>
                <p className="credits-note">Showing your last 100 changes.</p>
                <ol className="credits-rows">
                  {history.map((row, index) => (
                    <li key={`${row.at}-${index}`} className="credits-row">
                      <div className="credits-row-main">
                        <span>{rowText(row)}</span>
                        {row.kind === "used" && row.page
                          ? <a href="/coloring-book" onClick={link(onNavigate, "/coloring-book")}>Open<span className="credits-visually-hidden"> this page in My Coloring Book</span></a>
                          : null}
                      </div>
                      <div className="credits-row-meta">
                        <time dateTime={new Date(row.at).toISOString()}>{new Date(row.at).toLocaleDateString()}</time>
                        <span className={"credits-delta" + (row.delta > 0 ? " is-up" : row.delta < 0 ? " is-down" : "")}>{signedDelta(row.delta)}</span>
                        <span>Balance {row.balance}</span>
                      </div>
                    </li>
                  ))}
                </ol>
              </> : <p className="credits-note">Nothing here yet. Purchases and pages you make will show up here.</p>}
            </section>
          )}
        </div>
      </main>
      <SiteFooter onNavigate={onNavigate} />
    </div>
  );
}
