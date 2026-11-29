// Jam Pass gift pages (docs/specs/gift.md section 9), one lazy chunk loaded by
// the router only while GET /api/billing/config has a `gifts` key:
//
//   /gift/buy              a signed-in grown-up chooses 1 month or 1 year and pays in Stripe Checkout
//   /gift/thanks           the success return: confirms with the server (which asks Stripe) and opens the card
//   /gifts/<giftId>        the buyer's card: code, link, share, print, and the To/From/message
//   /gift and /gift#CODE   the recipient checks the code and unwraps it on a grown-up account
//
// The code never goes into an address this app writes or navigates to: the
// recipient's link carries it in the fragment (never sent to a server), the code
// box keeps it in memory, and a successful unwrap clears the fragment. No ad,
// analytics or other third-party script runs on these pages (the router turns
// Google Analytics off before it renders one). No browser storage is used.
import { useCallback, useEffect, useRef, useState } from "react";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import GiftCard, { Bow } from "./GiftCard";
import { getSession, isCloudConfigured, onAuthStateChange } from "../utils/auth";
import { createInviteCode } from "../utils/social";
import { isCanceled } from "../utils/cancellation";
import {
  GIFT_PLANS, GIFT_TERMS, GIFT_TERMS_CONTACT, GIFT_TERMS_SHORT, GIFT_VOID_REASONS, formatGiftCode, giftPlan, giftTimeWords,
  normalizeGiftCode,
} from "../data/giftPass";
import "./gift.css";

const NET_ERROR = "Something went wrong. Check your connection and try again.";

function link(onNavigate, href) {
  return (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    onNavigate(href);
  };
}

const longDate = (ms) => new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });

function useSession() {
  const [state, setState] = useState({ session: null, checked: !isCloudConfigured });
  useEffect(() => {
    if (!isCloudConfigured) return undefined;
    let active = true;
    let changed = false;
    const unsubscribe = onAuthStateChange((value) => { changed = true; if (active) setState({ session: value, checked: true }); });
    getSession().then((value) => { if (active && !changed) setState({ session: value, checked: true }); });
    return () => { active = false; unsubscribe(); };
  }, []);
  return state;
}

function useTitle(title) {
  useEffect(() => { document.title = title; }, [title]);
}

async function call(path, { method = "GET", token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(path, { method, headers, cache: "no-store", body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data: data || {} };
}

// The gift terms, with "our contact page" as a link to it (how to ask for a refund).
function GiftTerms({ onNavigate }) {
  const at = GIFT_TERMS.indexOf(GIFT_TERMS_CONTACT);
  if (at < 0) return <p className="gift-fine">{GIFT_TERMS}</p>;
  return (
    <p className="gift-fine">
      {GIFT_TERMS.slice(0, at)}
      <a href="/contact" onClick={link(onNavigate, "/contact")}>{GIFT_TERMS_CONTACT}</a>
      {GIFT_TERMS.slice(at + GIFT_TERMS_CONTACT.length)}
    </p>
  );
}

function Page({ onNavigate, children, className = "", print = null }) {
  return (
    <div className={"gift-page " + className}>
      <SiteNav onNavigate={onNavigate} current="/jam-pass" />
      <main className="gift-main" id="main-content">{children}</main>
      <SiteFooter onNavigate={onNavigate} />
      {print}
    </div>
  );
}

// ---- /gift/buy ----------------------------------------------------------------------------------

const BUY_ERRORS = {
  purchases_unavailable: "Gifts can’t be bought right now. Please try again later.",
  slow_down: "Please wait a moment before trying again.",
  adult_confirmation_required: "Please confirm you’re an adult first.",
  daily_gift_limit: "You’ve bought five gifts today, the most for one day. You can buy more tomorrow.",
  too_many_unredeemed: "You have 20 gifts that haven’t been unwrapped yet. Once some are unwrapped, you can buy more.",
  purchases_locked: "Gift purchases are paused for this account. Contact us if you think this is a mistake.",
  checkout_in_progress: "A gift checkout is already open for this account. Finish it or wait a few minutes.",
  account_deletion_pending: "This account is being deleted, so it can’t buy gifts.",
};

function BuyPage({ config, onNavigate }) {
  useTitle("Give Jam Pass as a gift: Drawesome");
  const { session, checked } = useSession();
  const gifts = config?.gifts || null;
  const plans = isCloudConfigured && gifts?.purchases === true && Array.isArray(gifts.plans) ? gifts.plans : [];
  const onSale = plans.length > 0;
  const [plan, setPlan] = useState(() => (new URLSearchParams(window.location.search).get("plan") === "month" ? "month" : "year"));
  const [adultConfirmed, setAdultConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canceled = isCanceled(new URLSearchParams(window.location.search).get("checkout"));
  const chosen = plans.find((p) => p.id === plan) || null;
  const label = giftPlan(plan)?.label || "";
  const token = session?.access_token || "";
  const boards = config?.boards || null;
  const signInPath = `/signup?return=${encodeURIComponent(`/gift/buy?plan=${plan}`)}`;

  const buy = async () => {
    if (!session) { onNavigate(signInPath); return; }
    if (!chosen || !adultConfirmed) return;
    setBusy(true);
    setError("");
    try {
      const res = await call("/api/gifts/checkout", { method: "POST", token, body: { plan: chosen.id, adultConfirmed: true, termsVersion: config?.termsVersion } });
      if (res.ok && typeof res.data.url === "string" && res.data.url.startsWith("https://")) {
        window.location.href = res.data.url;
        return;
      }
      setError(BUY_ERRORS[res.data.error] || "Secure checkout is temporarily unavailable. Please try again.");
    } catch {
      setError("Secure checkout is temporarily unavailable. Please try again.");
    }
    setBusy(false);
  };

  const buttonLabel = busy ? "Opening secure checkout…"
    : !checked ? "Checking availability…"
    : !onSale ? "Gifts opening soon"
    : !session ? "Create an account or sign in"
    : "Continue to secure checkout";
  const disabled = busy || !checked || !onSale || Boolean(session && (!chosen || !adultConfirmed));

  const benefits = (
    <section className="gift-panel gift-benefits" aria-labelledby="gift-get-title">
      <h2 id="gift-get-title">What they get</h2>
      <ul>
        <li>No ads for them, in any room</li>
        <li>No ads for everyone they invite to a room they host</li>
        <li>Art postcards from a shared drawing</li>
        {boards ? <li>{Number(boards.pass) > 0 ? `More saved boards (${boards.pass} instead of ${boards.free})` : "As many saved boards as they like"}</li> : null}
        {config?.aiColoringEnabled ? <li>Up to five AI coloring pages a month</li> : null}
        {config?.aiBuddyEnabled ? <li>Buddy the bot, to sketch pictures to color in</li> : null}
      </ul>
      <p>It doesn’t renew: when the gift ends, Jam Pass simply ends. If they already have a Jam Pass subscription, the gift waits and starts when their subscription ends.</p>
    </section>
  );

  return (
    <Page onNavigate={onNavigate} className="gift-buy">
      <header className="gift-hero">
        <h1>Give a Jam Pass</h1>
        <p className="gift-lead">A gift for a grown-up who loves to draw with their people: {config?.aiColoringEnabled ? "ad-free Art Jams, coloring pages and art postcards" : "ad-free Art Jams and art postcards"}. You get a code and a card to share.</p>
      </header>
      {canceled ? <p className="gift-message" role="status">Nothing was charged. You can come back whenever you’re ready.</p> : null}
      <div className="gift-buy-layout">
        <section className="gift-panel gift-buy-choose" aria-labelledby="gift-choose-title">
          <h2 id="gift-choose-title">Choose a gift</h2>
          <div className="gift-plans" role="radiogroup" aria-labelledby="gift-choose-title">
            {GIFT_PLANS.map((option) => {
              const sale = plans.find((p) => p.id === option.id);
              return (
                <label key={option.id} className={"gift-plan" + (plan === option.id ? " is-on" : "")}>
                  <input type="radio" name="gift-plan" value={option.id} checked={plan === option.id} onChange={() => setPlan(option.id)} />
                  <span className="gift-plan-text">
                    <strong>{option.label}</strong>
                    {sale ? <span className="gift-plan-price">{sale.display}</span> : null}
                  </span>
                </label>
              );
            })}
          </div>
        </section>
        <div className="gift-buy-side">
          <div className="gift-buy-preview">
            <GiftCard label={label} kicker="A gift for you" />
          </div>
          {benefits}
        </div>
        <section className="gift-panel gift-checkout" aria-label="Buy">
          {session && onSale ? (
            <label className="gift-check">
              <input type="checkbox" checked={adultConfirmed} onChange={(event) => setAdultConfirmed(event.target.checked)} />
              <span>I am an adult and authorize this purchase.</span>
            </label>
          ) : null}
          <button type="button" className="gift-primary" disabled={disabled} onClick={buy}>{buttonLabel}</button>
          {onSale && gifts?.tax ? <p className="gift-small">Plus tax where it applies.</p> : null}
          {error ? <p className="gift-error" role="alert">{error}</p> : null}
          {session ? <p className="gift-small"><a href="/me" onClick={link(onNavigate, "/me")}>Your gifts are listed in My studio.</a></p> : null}
          <GiftTerms onNavigate={onNavigate} />
        </section>
      </div>
    </Page>
  );
}

// ---- /gift/thanks -------------------------------------------------------------------------------

function ThanksPage({ onNavigate }) {
  useTitle("Wrapping your gift: Drawesome");
  const { session, checked } = useSession();
  const token = session?.access_token || "";
  const [state, setState] = useState("waiting"); // waiting | slow | pending | not_found | signed_out
  const sessionId = new URLSearchParams(window.location.search).get("session_id") || "";

  useEffect(() => {
    if (!checked) return undefined;
    if (!token) { setState("signed_out"); return undefined; }
    let active = true;
    let timer = 0;
    const started = Date.now();
    const open = (giftId) => {
      // Replace this entry so Back does not come here again.
      window.history.replaceState({}, "", `/gifts/${giftId}?new=1`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    };
    const attempt = async () => {
      try {
        const res = sessionId ? await call("/api/gifts/checkout/confirm", { method: "POST", token, body: { sessionId } }) : { ok: false, status: 400, data: {} };
        if (!active) return;
        if (res.ok && res.data.giftId) { open(res.data.giftId); return; }
        if (res.status === 403 || res.status === 404 || res.data.error === "invalid_checkout_session") { setState("not_found"); return; }
        if (res.data.error === "payment_pending" && Date.now() - started > 15000) { setState("pending"); return; }
      } catch { /* try again below */ }
      if (!active) return;
      if (Date.now() - started > 15000) setState((current) => (current === "waiting" ? "slow" : current));
      if (Date.now() - started < 120000) timer = window.setTimeout(attempt, 2000);
    };
    attempt();
    return () => { active = false; window.clearTimeout(timer); };
  }, [checked, token, sessionId]);

  return (
    <Page onNavigate={onNavigate} className="gift-thanks">
      <section className="gift-panel gift-wrapping" aria-labelledby="gift-thanks-title">
        <Bow className="gift-bow-mark" />
        <h1 id="gift-thanks-title">Wrapping your gift…</h1>
        {state === "waiting" || state === "slow" ? <p className="gift-dots" aria-hidden="true"><span /><span /><span /></p> : null}
        <p role="status">
          {state === "signed_out" ? "Sign in with the account you used to buy the gift to see it."
            : state === "not_found" ? "We couldn’t find that gift on this account. Check you’re signed in with the account that bought it."
            : state === "pending" ? "Your payment is still being processed. We’ll make your gift as soon as it clears; it will appear in My studio."
            : state === "slow" ? "This is taking longer than usual. Your gift will appear under “Gifts you’ve given” in My studio as soon as Stripe confirms the payment."
            : "Stripe is confirming your payment. This usually takes a few seconds."}
        </p>
        {state === "signed_out" ? (
          <a className="gift-primary" href="/signup?mode=login&return=%2Fme" onClick={link(onNavigate, "/signup?mode=login&return=%2Fme")}>Sign in</a>
        ) : state !== "waiting" ? (
          <a className="gift-primary" href="/me" onClick={link(onNavigate, "/me")}>Open My studio</a>
        ) : null}
      </section>
    </Page>
  );
}

// ---- /gifts/<id> --------------------------------------------------------------------------------

const NOTE_ERRORS = {
  contact_details: "Please take out contact details like phone numbers, emails or usernames.",
  language: "Please choose different words. Drawesome is for all ages.",
  flagged: "Please rephrase this. Notes can’t ask anyone to keep secrets or meet up.",
  too_long: "That’s a bit long. To and From can be 40 characters, the message 200.",
};

function useCopy() {
  const [copied, setCopied] = useState("");
  const copy = async (value, which) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(which);
    } catch {
      setCopied("fallback:" + which);
    }
  };
  return [copied, copy, setCopied];
}

function statusLine(gift) {
  if (gift.status === "redeemed") return `Unwrapped on ${longDate(gift.redeemedAt)}`;
  if (gift.status === "void") return `Canceled: ${GIFT_VOID_REASONS[gift.voidReason] || "refunded"}`;
  return "Waiting to be unwrapped";
}

function CardPage({ giftId, onNavigate }) {
  const { session, checked } = useSession();
  const token = session?.access_token || "";
  const [state, setState] = useState({ status: "loading", gift: null });
  const [note, setNote] = useState({ to: "", from: "", message: "" });
  const [noteState, setNoteState] = useState({ busy: false, message: "", error: "" });
  const [copied, copy, setCopied] = useCopy();
  const isNew = new URLSearchParams(window.location.search).get("new") === "1";
  useTitle(isNew ? "Your gift is ready: Drawesome" : "Your Jam Pass gift: Drawesome");

  const load = useCallback(async () => {
    try {
      const res = await call(`/api/gifts/mine/${giftId}`, { token });
      if (res.ok) {
        setState({ status: "ready", gift: res.data });
        setNote({ to: res.data.note?.to || "", from: res.data.note?.from || "", message: res.data.note?.message || "" });
      } else setState({ status: res.status === 404 ? "not_found" : res.status === 401 ? "signed_out" : "error", gift: null });
    } catch {
      setState({ status: "error", gift: null });
    }
  }, [giftId, token]);

  useEffect(() => {
    if (!checked) return;
    if (!token) { setState({ status: "signed_out", gift: null }); return; }
    load();
  }, [checked, token, load]);

  const gift = state.gift;
  const code = gift?.code || null;
  const giftLink = code ? `${window.location.origin}/gift#${code}` : "";
  const shownLink = code ? `${window.location.host}/gift#${code}` : "";
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  const share = async () => {
    try {
      await navigator.share({ title: "A Jam Pass gift for you", text: "I got you a Jam Pass on Drawesome! Open this link to unwrap it.", url: giftLink });
    } catch (error) {
      if (error?.name === "AbortError") return;
      copy(giftLink, "link");
    }
  };

  const saveNote = async (event) => {
    event.preventDefault();
    setNoteState({ busy: true, message: "", error: "" });
    setCopied("");
    try {
      const res = await call(`/api/gifts/mine/${giftId}/note`, { method: "PUT", token, body: note });
      if (res.ok) {
        setState((current) => ({ ...current, gift: { ...current.gift, note: res.data.note } }));
        setNoteState({ busy: false, message: "Note saved.", error: "" });
        return;
      }
      const message = res.data.error === "note_refused" ? NOTE_ERRORS[res.data.reason] || NOTE_ERRORS.flagged
        : res.data.error === "gift_not_editable" ? "This gift has already been unwrapped, so its note can’t be changed."
        : res.data.error === "slow_down" ? "Please wait a moment before trying again."
        : NET_ERROR;
      setNoteState({ busy: false, message: "", error: message, field: res.data.field });
    } catch {
      setNoteState({ busy: false, message: "", error: NET_ERROR });
    }
  };

  if (state.status !== "ready") {
    return (
      <Page onNavigate={onNavigate} className="gift-card-page">
        <section className="gift-panel gift-narrow" aria-labelledby="gift-card-title">
          <h1 id="gift-card-title">Your Jam Pass gift</h1>
          <p role={state.status === "loading" ? "status" : "alert"}>
            {state.status === "loading" ? "Opening your gift…"
              : state.status === "signed_out" ? "Sign in with the account you used to buy the gift to see it."
              : state.status === "not_found" ? "We couldn’t find that gift on this account."
              : NET_ERROR}
          </p>
          {state.status === "signed_out" ? (
            <a className="gift-primary" href={`/signup?mode=login&return=${encodeURIComponent(`/gifts/${giftId}`)}`}
              onClick={link(onNavigate, `/signup?mode=login&return=${encodeURIComponent(`/gifts/${giftId}`)}`)}>Sign in</a>
          ) : state.status !== "loading" ? (
            <a className="gift-secondary" href="/me" onClick={link(onNavigate, "/me")}>Open My studio</a>
          ) : null}
        </section>
      </Page>
    );
  }

  const stamp = gift.status === "redeemed" ? "redeemed" : gift.status === "void" ? "void" : null;
  const shownNote = gift.note || { to: "", from: "", message: "" };
  const print = code ? (
    <div className="gift-print-area" aria-hidden="true">
      <div className="gift-print-cut">
        <GiftCard label={gift.label} to={shownNote.to} from={shownNote.from} message={shownNote.message} code={code} test={gift.test} />
      </div>
      <p className="gift-print-line">To unwrap your gift, go to drawesome.art/gift and enter this code:</p>
      <p className="gift-print-code">{code}</p>
      <p className="gift-print-terms">{GIFT_TERMS_SHORT}</p>
    </div>
  ) : null;

  return (
    <Page onNavigate={onNavigate} className="gift-card-page" print={print}>
      <div className="gift-card-layout">
        <div className="gift-card-side">
          <div className="gift-card-sticky">
            <GiftCard label={gift.label} to={shownNote.to} from={shownNote.from} message={shownNote.message}
              code={code} test={gift.test} stamp={stamp} />
          </div>
        </div>
        <div className="gift-card-main">
          <h1>{isNew ? "Your gift is ready" : "Your Jam Pass gift"}</h1>
          <p className={"gift-pill is-" + gift.status}>{statusLine(gift)}</p>
          {gift.restoredAt ? <p className="gift-message" role="status">Good news: this gift works again.</p> : null}
          {code ? (
            <section className="gift-panel gift-share" aria-label="Share your gift">
              <p>Share the link, or print the card and give it in person. Whoever has the code can unwrap the gift, so send it only to the person it’s for.</p>
              <div className="gift-codebox">
                <label htmlFor="gift-code-text">Gift code</label>
                <input id="gift-code-text" className="gift-code-text" readOnly value={code} onFocus={(event) => event.target.select()} />
                <label htmlFor="gift-link-text">Gift link</label>
                <input id="gift-link-text" className="gift-link-text" readOnly value={shownLink} onFocus={(event) => event.target.select()} />
              </div>
              <div className="gift-actions">
                <button type="button" className="gift-primary" onClick={() => copy(giftLink, "link")}>Copy link</button>
                <button type="button" className="gift-secondary" onClick={() => copy(code, "code")}>Copy code</button>
                {canShare ? <button type="button" className="gift-secondary" onClick={share}>Share</button> : null}
                <button type="button" className="gift-secondary" onClick={() => window.print()}>Print card</button>
              </div>
              <p className="gift-copied" role="status">{copied.startsWith("fallback:") ? "Select the text above and copy it." : copied ? "Copied." : ""}</p>
              <p className="gift-small">They open the link, or go to drawesome.art/gift and type the code, then sign in with a grown-up account.</p>
            </section>
          ) : (
            <p className="gift-note-line">
              {gift.status === "unredeemed" ? (
                <>We can’t show this code right now. If you saved it, it still works. If you didn’t, <a href="/contact" onClick={link(onNavigate, "/contact")}>contact us</a> and we can refund this gift while it hasn’t been unwrapped.</>
              ) : "This gift’s code isn’t shown any more."}
            </p>
          )}
          {gift.editable ? (
            <form className="gift-panel gift-note-form" onSubmit={saveNote} aria-labelledby="gift-note-title">
              <h2 id="gift-note-title">Add a note</h2>
              <label htmlFor="gift-note-to">To (optional)</label>
              <input id="gift-note-to" maxLength={40} value={note.to} aria-invalid={noteState.field === "to" || undefined}
                onChange={(event) => setNote({ ...note, to: event.target.value })} />
              <label htmlFor="gift-note-from">From (optional)</label>
              <input id="gift-note-from" maxLength={40} value={note.from} aria-invalid={noteState.field === "from" || undefined}
                onChange={(event) => setNote({ ...note, from: event.target.value })} />
              <label htmlFor="gift-note-message">Message (optional)</label>
              <textarea id="gift-note-message" maxLength={200} rows={3} value={note.message} aria-describedby="gift-note-hint"
                aria-invalid={noteState.field === "message" || undefined} onChange={(event) => setNote({ ...note, message: event.target.value })} />
              <p id="gift-note-hint" className="gift-small">Short and sweet: up to 200 characters. Please leave out phone numbers, addresses and other contact details.</p>
              <button type="submit" className="gift-secondary" disabled={noteState.busy}>{noteState.busy ? "Saving…" : "Save note"}</button>
              {noteState.message ? <p className="gift-saved" role="status">{noteState.message}</p> : null}
              {noteState.error ? <p className="gift-error" role="alert">{noteState.error}</p> : null}
            </form>
          ) : (
            <p className="gift-small">The note can’t be changed after the gift is unwrapped.</p>
          )}
          <GiftTerms onNavigate={onNavigate} />
          <p className="gift-small"><a href="/me" onClick={link(onNavigate, "/me")}>All your gifts in My studio</a></p>
        </div>
      </div>
    </Page>
  );
}

// ---- /gift (unwrap) -----------------------------------------------------------------------------

const UNWRAP_ERRORS = {
  invalid_code: "That doesn’t look like a gift code. Codes have 20 letters and numbers (no vowels, and no 0, 1, L, S, Y or Z).",
  gift_not_found: "We couldn’t find a gift with that code. Check it and try again.",
  gift_already_redeemed: "This gift has already been unwrapped.",
  gift_canceled: "This gift was canceled, so it can’t be unwrapped. Ask the person who sent it.",
  account_deletion_pending: "This account is being deleted, so it can’t unwrap gifts.",
  account_deleted: "This account is being deleted, so it can’t unwrap gifts.",
  unavailable: "Gifts can’t be unwrapped right now. Please try again later. Your code still works.",
  slow_down: "Please wait a moment before trying again.",
};
const unwrapError = (data) => (data?.error === "too_many_attempts"
  ? `Too many tries. Please wait ${Math.max(1, Math.ceil((Number(data.retryAfterSec) || 60) / 60))} minutes and try again.`
  : UNWRAP_ERRORS[data?.error] || NET_ERROR);

function UnwrapPage({ config, onNavigate }) {
  useTitle("You’ve been sent a Drawesome gift 🎁");
  const { session, checked } = useSession();
  const token = session?.access_token || "";
  const [typed, setTyped] = useState("");
  const [code, setCode] = useState(() => normalizeGiftCode(window.location.hash.slice(1)));
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [adult, setAdult] = useState(false);
  const [result, setResult] = useState(null);
  const [unwrapping, setUnwrapping] = useState(false);
  const [portalBusy, setPortalBusy] = useState(false);
  const resultHeading = useRef(null);

  const check = useCallback(async (value) => {
    setBusy(true);
    setError("");
    try {
      const res = await call("/api/gifts/preview", { method: "POST", token: token || undefined, body: { code: value } });
      if (res.ok) {
        setPreview(res.data);
        setCode(value);
      } else {
        setPreview(null);
        setError(unwrapError(res.data));
      }
    } catch {
      setError(NET_ERROR);
    }
    setBusy(false);
  }, [token]);

  // A code from the link's fragment is checked once the sign-in state is known.
  const checkedOnce = useRef(false);
  useEffect(() => {
    if (!checked || checkedOnce.current || !code) return;
    checkedOnce.current = true;
    check(code);
  }, [checked, code, check]);

  useEffect(() => {
    if (result) resultHeading.current?.focus();
  }, [result]);

  const submitCode = (event) => {
    event.preventDefault();
    if (!typed.trim()) { setError("Type or paste the gift code first."); return; }
    const value = normalizeGiftCode(typed);
    if (!value) { setError(UNWRAP_ERRORS.invalid_code); return; }
    check(value);
  };

  const unwrap = async () => {
    if (!adult || !code) return;
    setBusy(true);
    setError("");
    try {
      const res = await call("/api/gifts/redeem", { method: "POST", token, body: { code, adultConfirmed: true, termsVersion: config?.termsVersion } });
      if (res.ok) {
        // The code leaves the address bar and this history entry.
        if (window.location.hash) window.history.replaceState(null, "", "/gift");
        const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        setUnwrapping(!reduced);
        setResult(res.data);
      } else {
        setError(unwrapError(res.data));
      }
    } catch {
      setError(NET_ERROR);
    }
    setBusy(false);
  };

  const manageBilling = async () => {
    setPortalBusy(true);
    try {
      const res = await call("/api/billing/portal", { method: "POST", token, body: {} });
      if (res.ok && res.data.url) { window.location.href = res.data.url; return; }
    } catch { /* below */ }
    setError("Billing couldn’t open just now. Please try again.");
    setPortalBusy(false);
  };

  const signIn = () => {
    // A full page load: the sign-in page's own address then skips analytics (it names /gift).
    window.location.assign(`/signup?return=%2Fgift#${formatGiftCode(code)}`);
  };
  const startJam = () => onNavigate(`/join/${createInviteCode()}`);
  const shownNote = result?.note || preview?.note || null;
  const label = result?.label || preview?.label || "";
  const test = Boolean(result?.test ?? preview?.test);

  const print = label ? (
    <div className="gift-print-area" aria-hidden="true">
      <div className="gift-print-cut">
        <GiftCard label={label} to={shownNote?.to} from={shownNote?.from} message={shownNote?.message} test={test} />
      </div>
      {/* Once unwrapped the print is a keepsake: no unwrap instructions. */}
      <p className="gift-print-terms">{result ? `A Jam Pass gift, unwrapped on ${longDate(Date.now())}.` : GIFT_TERMS_SHORT}</p>
    </div>
  ) : null;

  // Success.
  if (result) {
    const gift = result.gift || {};
    const saved = gift.state === "saved";
    const months = result.months || giftPlan(preview?.plan)?.months || 0;
    return (
      <Page onNavigate={onNavigate} className="gift-unwrap" print={print}>
        <div className="gift-unwrap-layout">
          <GiftCard label={label} to={shownNote?.to} from={shownNote?.from} message={shownNote?.message} test={test} unwrapping={unwrapping} />
          <section className="gift-panel" aria-labelledby="gift-result-title">
            <h1 id="gift-result-title" tabIndex={-1} ref={resultHeading}>
              {result.already ? "This gift is already on your account." : saved ? "Your gift is saved" : "Your Jam Pass is on!"}
            </h1>
            {!result.already && saved ? (
              <p>You already have a Jam Pass subscription, so your {giftTimeWords({ months })} of gift time will start when your subscription ends. If you turn off renewal in Manage billing, your gift takes over {gift.takesOverAt ? `on ${longDate(gift.takesOverAt)}` : "when your current billing period ends"}.</p>
            ) : null}
            {!result.already && !saved && gift.until ? (
              <p>{result.stacked ? `Added to your Jam Pass. It now lasts until ${longDate(gift.until)}.` : `It lasts until ${longDate(gift.until)}. When it ends, Jam Pass simply ends; nothing is charged.`}</p>
            ) : null}
            {test ? <p className="gift-small">This is a test gift from Stripe test mode. It gives ad-free Jam Pass for testing, without AI coloring pages or Buddy.</p> : null}
            <div className="gift-actions">
              <button type="button" className="gift-primary" onClick={startJam}>Start an Art Jam</button>
              {saved ? <button type="button" className="gift-secondary" disabled={portalBusy} onClick={manageBilling}>Manage billing</button> : null}
              {!result.already ? <button type="button" className="gift-secondary" onClick={() => window.print()}>Print this card</button> : null}
            </div>
            {error ? <p className="gift-error" role="alert">{error}</p> : null}
          </section>
        </div>
      </Page>
    );
  }

  // A code to check.
  if (!preview) {
    return (
      <Page onNavigate={onNavigate} className="gift-unwrap">
        <section className="gift-panel gift-narrow" aria-labelledby="gift-unwrap-title">
          <Bow className="gift-bow-mark" />
          <h1 id="gift-unwrap-title">Unwrap a gift</h1>
          {code && busy ? <p role="status">Checking your gift…</p> : (
            <form className="gift-code-form" onSubmit={submitCode}>
              <label htmlFor="gift-code-input">Gift code</label>
              <input id="gift-code-input" value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" autoCapitalize="characters"
                spellCheck={false} inputMode="text" aria-describedby="gift-code-hint" maxLength={200} placeholder="XXXX-XXXX-XXXX-XXXX-XXXX" />
              <p id="gift-code-hint" className="gift-small">20 letters and numbers, like 7KQX-BCDF-… You can paste the whole link too.</p>
              <button type="submit" className="gift-primary" disabled={busy}>Check code</button>
            </form>
          )}
          {error ? <p className="gift-error" role="alert">{error}</p> : null}
        </section>
      </Page>
    );
  }

  // A checked code: redeemed, canceled, or ready to unwrap.
  const unredeemed = preview.status === "unredeemed";
  return (
    <Page onNavigate={onNavigate} className="gift-unwrap" print={unredeemed ? print : null}>
      <div className="gift-unwrap-layout">
        <GiftCard label={label} to={shownNote?.to} from={shownNote?.from} message={shownNote?.message} test={test}
          stamp={preview.status === "redeemed" ? "redeemed" : preview.status === "void" ? "void" : null} />
        <section className="gift-panel" aria-labelledby="gift-unwrap-title">
          <h1 id="gift-unwrap-title">
            {unredeemed ? "Someone sent you a gift!" : preview.status === "redeemed" && preview.mine ? "This gift is already on your account." : "Unwrap a gift"}
          </h1>
          {unredeemed ? (
            <>
              <p>Jam Pass means no ads for you in any room, and no ads for everyone you invite to a room you host. It doesn’t renew and nothing is ever charged.</p>
              {test ? <p className="gift-small">This is a test gift from Stripe test mode. It gives ad-free Jam Pass for testing, without AI coloring pages or Buddy.</p> : null}
              {!checked ? <p role="status">Checking your account…</p> : !session ? (
                <>
                  <p className="gift-kid">A grown-up unwraps this gift with their Drawesome account. If you’re a kid, ask a grown-up to help.</p>
                  <button type="button" className="gift-primary" onClick={signIn}>Sign in or create an account to unwrap</button>
                </>
              ) : (
                <>
                  <label className="gift-check">
                    <input type="checkbox" checked={adult} onChange={(event) => setAdult(event.target.checked)} />
                    <span>I am an adult, and this Jam Pass is for my account.</span>
                  </label>
                  <button type="button" className="gift-primary" disabled={!adult || busy} onClick={unwrap}>{busy ? "Unwrapping…" : "Unwrap my Jam Pass"}</button>
                  {shownNote && (shownNote.to || shownNote.from || shownNote.message)
                    ? <p className="gift-small">Keep this card if you’d like it: the note isn’t saved after you unwrap.</p> : null}
                </>
              )}
            </>
          ) : preview.status === "redeemed" && preview.mine ? (
            <div className="gift-actions"><button type="button" className="gift-primary" onClick={startJam}>Start an Art Jam</button></div>
          ) : (
            <p role="alert">{preview.status === "void" ? UNWRAP_ERRORS.gift_canceled : UNWRAP_ERRORS.gift_already_redeemed}</p>
          )}
          {error ? <p className="gift-error" role="alert">{error}</p> : null}
          {!unredeemed ? (
            <button type="button" className="gift-secondary" onClick={() => { setPreview(null); setCode(null); setTyped(""); setError(""); }}>Check another code</button>
          ) : null}
        </section>
      </div>
    </Page>
  );
}

export default function GiftPages({ path, config, onNavigate }) {
  if (path === "/gift/buy") {
    // Redeem-only (gifts switched off with sold codes waiting): no buying anywhere.
    if (config?.gifts?.redeemOnly) return <UnwrapPage config={config} onNavigate={onNavigate} />;
    return <BuyPage config={config} onNavigate={onNavigate} />;
  }
  if (path === "/gift/thanks") return <ThanksPage onNavigate={onNavigate} />;
  const card = /^\/gifts\/(gft_[0-9a-f]{20})\/?$/.exec(path);
  if (card) return <CardPage key={card[1]} giftId={card[1]} onNavigate={onNavigate} />;
  return <UnwrapPage config={config} onNavigate={onNavigate} />;
}
