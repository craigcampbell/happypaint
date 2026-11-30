import { useEffect, useState } from "react";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import { getSession, isCloudConfigured, onAuthStateChange } from "../utils/auth";
import { createInviteCode } from "../utils/social";
import { isCanceled } from "../utils/cancellation";
import { useHoliday, useSeasonActive } from "../hooks/useSeason";

export default function FamilyPage({ onNavigate }) {
  const [session, setSession] = useState(null);
  const [config, setConfig] = useState(null);
  const [billingSnapshot, setBillingSnapshot] = useState(null);
  const billing = session && billingSnapshot?.profileId === session.user.id ? billingSnapshot.status : null;
  const [interval, setInterval] = useState("monthly");
  const [adultConfirmed, setAdultConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  // "Subscribe to Jam Pass": the buy box, opened from a gift holder's card.
  const [showGiftBuy, setShowGiftBuy] = useState(false);
  // The Christmas season (docs/specs/holiday.md 2.4): the gift line from the
  // first render, the ribbon, bow and postcard decorations once the chunk is in.
  const seasonOn = useSeasonActive();
  const xmas = useHoliday();

  useEffect(() => {
    let active = true;
    getSession().then((value) => active && setSession(value));
    fetch("/api/billing/config", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((value) => active && setConfig(value || { configured: false, plans: {} }))
      .catch(() => active && setConfig({ configured: false, plans: {} }));
    const unsubscribe = onAuthStateChange((value) => active && setSession(value));
    return () => { active = false; unsubscribe(); };
  }, []);

  useEffect(() => {
    if (!session?.access_token) { setBillingSnapshot(null); return; }
    let active = true;
    const setBilling = (status) => {
      if (active) setBillingSnapshot({ profileId: session.user.id, status });
    };
    const load = () => fetch("/api/billing/me", {
        cache: "no-store",
        headers: { Authorization: `Bearer ${session.access_token}` },
      })
        .then((res) => (res.ok ? res.json() : null))
        .then(setBilling)
        .catch(() => setBilling(null));
    load();
    // Stripe redirects before its webhook is guaranteed to finish. On a
    // successful return, reconcile the exact Checkout Session immediately and
    // briefly poll as a fallback for asynchronous payment methods.
    const params = new URLSearchParams(window.location.search);
    const successfulReturn = params.get("checkout") === "success";
    const checkoutSessionId = params.get("session_id");
    if (successfulReturn && checkoutSessionId) {
      fetch("/api/billing/checkout/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ sessionId: checkoutSessionId }),
      })
        .then(async (res) => ({ ok: res.ok, data: await res.json().catch(() => null) }))
        .then(({ ok, data }) => {
          if (!active || !ok || !data) return;
          setBilling(data);
          if (data.active) setMessage("Your Jam Pass is active.");
        })
        .catch(() => {});
    }
    let attempts = 0;
    const timer = successfulReturn ? window.setInterval(() => {
      attempts += 1;
      load();
      if (attempts >= 10) window.clearInterval(timer);
    }, 1000) : 0;
    return () => { active = false; window.clearInterval(timer); };
  }, [session]);

  useEffect(() => {
    const result = new URLSearchParams(window.location.search).get("checkout");
    if (result === "success") setMessage("Stripe is confirming your Jam Pass. This may take a few seconds.");
    // Accepts the legacy ?checkout=cancelled spelling on old Stripe cancel URLs.
    if (isCanceled(result)) setMessage("Nothing was charged. You can come back whenever you're ready.");
  }, []);

  const callBilling = async (path, body) => {
    if (!session?.access_token) { onNavigate("/signup?return=/jam-pass"); return; }
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify(body || {}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const error = new Error(data.error || "Couldn't open billing");
        error.code = data.error;
        throw error;
      }
      if (data.url) window.location.href = data.url;
    } catch (error) {
      if (error.code === "subscription_exists") {
        const current = await fetch("/api/billing/me", {
          cache: "no-store",
          headers: { Authorization: `Bearer ${session.access_token}` },
        }).then((res) => (res.ok ? res.json() : null)).catch(() => null);
        if (current) setBillingSnapshot({ profileId: session.user.id, status: current });
      }
      const friendly = {
        billing_not_configured: "Subscriptions are not connected yet.",
        subscription_exists: "This account already has a subscription. Manage it below.",
        checkout_in_progress: "A checkout is already open for this account. Finish or cancel it before changing plans.",
        slow_down: "Please wait a moment before trying again.",
        portal_failed: "Billing management is temporarily unavailable. Please try again.",
        checkout_failed: "Secure checkout is temporarily unavailable. Please try again.",
      };
      setMessage(friendly[error.code] || "Billing is temporarily unavailable. Please try again.");
      setBusy(false);
    }
  };

  const price = config?.display?.[interval];
  const configuredForPlan = Boolean(isCloudConfigured && price && config?.configured && config?.plans?.[interval]);
  const [priceAmount, priceUnit] = price ? price.split("/") : [];
  const openRoom = () => onNavigate(`/join/${createInviteCode()}`);
  const yearlySavings = Number(config?.yearlySavingsPercent);
  // Jam Pass gift time (/api/billing/me `gift`, only for an account with some) and the gift link.
  const gift = billing?.gift || null;
  const giftRunning = Boolean(billing?.active && billing.source === "gift");
  const giftDate = (ms) => new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
  const savedWords = gift?.state === "saved"
    ? (gift.savedMonths >= 12 && gift.savedMonths % 12 === 0 ? (gift.savedMonths === 12 ? "1 year" : `${gift.savedMonths / 12} years`)
      : gift.savedMonths > 0 ? `${gift.savedMonths} ${gift.savedMonths === 1 ? "month" : "months"}${gift.savedDays > 0 ? ` and ${gift.savedDays} ${gift.savedDays === 1 ? "day" : "days"}` : ""}`
      : `${gift.savedDays} ${gift.savedDays === 1 ? "day" : "days"}`) : "";
  const giftLink = isCloudConfigured && config?.gifts?.purchases === true ? (
    <a className="family-manage" href="/gift/buy" onClick={(event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      onNavigate("/gift/buy");
    }}>Give Jam Pass as a gift</a>
  ) : null;

  return (
    <div className="family-page">
      <SiteNav onNavigate={onNavigate} current="/jam-pass" />
      <main className="family-main">
        <section className="family-hero" aria-labelledby="family-title">
          <div>
            <h1 id="family-title">Drawesome <em>Jam Pass.</em></h1>
            <p className="family-lead">Host an ad-free Art Jam, make coloring pages for your group, and send someone a postcard you painted together.</p>
            <a href="#family-membership" className="family-jump">
              {billing?.active ? "Your Jam Pass" : "Get a Jam Pass"}
              {!billing?.active && config?.configured && isCloudConfigured && config.display?.monthly ? ` · ${config.display.monthly}` : ""} ↓
            </a>
          </div>
          <figure className="family-example">
            <img src="/media/family-postcard.webp" width="960" height="640" alt="A blue whale rises above ocean waves on a postcard with a note for Nana." />
            {xmas && <xmas.PostcardDecor />}
            <figcaption>From a shared canvas to a postcard.</figcaption>
          </figure>
        </section>

        <section className="family-offer" aria-labelledby="family-plan-title">
          <div className="family-benefits">
            <h2 id="family-plan-title">What’s in a Jam Pass?</h2>
            <dl>
              {isCloudConfigured && config?.aiColoringEnabled && <>
                <dt>Make your own coloring pages</dt>
                <dd>Make up to five AI outlines per calendar month with your paid pass. Describe a scene, like a red panda running a bakery on the moon, then print the page or invite friends to color it together.</dd>
              </>}
              {isCloudConfigured && config?.aiBuddyEnabled && <>
                <dt>Buddy the bot</dt>
                <dd>Ask Buddy, an AI drawing helper, for something simple like a cat in a hat. Buddy sketches the outlines on an empty part of the page in a private room you host, and everyone colours them in. Included with your paid pass up to a monthly allowance. A grown-up turns Buddy on.</dd>
              </>}
              {isCloudConfigured && <>
                <dt>My Coloring Book</dt>
                <dd>Your generated outlines go into a private book. Choose <strong>Keep this version</strong> after an Art Jam to keep everyone’s brushstrokes beside the original. Print a favorite or color the same outline another day.</dd>
              </>}
              {/* Only where the server enforces the saved-board limit (it sends `boards`). */}
              {config?.boards && <>
                <dt>More saved boards</dt>
                <dd>{Number(config.boards.pass) > 0 ? `Keep up to ${config.boards.pass} private boards at a time.` : "Keep as many private boards as you like."} Free accounts keep {config.boards.free}. A board you haven’t opened for a month or more can still fade, on every plan.</dd>
              </>}
              <dt>Art postcards</dt>
              <dd>Open Invite in your room, choose <strong>Make an art postcard</strong> and add a note. Save the PNG to attach to an email, or share it through a supported app on your device.</dd>
              <dt>Ad-free painting for you</dt>
              <dd>Sign in with your Jam Pass to paint ad-free in any room.</dd>
              <dt>Bring your whole group</dt>
              <dd>One pass covers a private Art Jam you host. Your signed-in guests can paint ad-free and make postcards for free.</dd>
            </dl>
          </div>

          <div className="family-card" id="family-membership">
            {xmas && <xmas.CardWrap />}
            {(billing?.active || billing?.manageable) && !(giftRunning && showGiftBuy) ? (
              <>
                <span className="family-active-badge">{giftRunning ? "Gift Jam Pass" : billing.active ? "Pass active" : "Billing needs attention"}</span>
                <h2>{giftRunning ? "Your Jam Pass is a gift" : billing.active ? "Your Jam Pass" : "Manage your Jam Pass"}</h2>
                <p>{giftRunning
                  ? `${gift.endingSoon ? `Your gift Jam Pass ends on ${giftDate(gift.until)}.` : `It lasts until ${giftDate(gift.until)}.`} It doesn’t renew, and nothing is charged when it ends.`
                  : billing.active
                  ? "Start an Art Jam and share the room link to invite someone to draw with you."
                  : "Update your payment method or review the subscription securely in Stripe."}</p>
                {giftRunning && gift.endingSoon ? <p className="family-renewal">Ending soon. A grown-up can keep Jam Pass going with a subscription.</p> : null}
                {savedWords ? <p className="family-renewal">You have {savedWords} of gift Jam Pass saved. It starts when your subscription ends. To start it sooner, turn off renewal in Manage billing.</p> : null}
                {!giftRunning && billing.renewsAt ? <p className="family-renewal">{billing.cancelAtPeriodEnd ? "Ends" : "Renews"} {new Date(billing.renewsAt).toLocaleDateString()}</p> : null}
                {billing.active && <button type="button" className="primary-action" onClick={openRoom}>Start an Art Jam</button>}
                {isCloudConfigured && (config?.aiColoringEnabled || config?.aiBuddyEnabled) && (
                  billing.aiColoringPaid === true
                    ? (config?.aiColoringEnabled ? <button type="button" className="family-manage" onClick={() => onNavigate(`/join/${createInviteCode()}?color=1`)}>Open a room for coloring</button> : null)
                    : <p>{!config?.aiBuddyEnabled
                      ? "AI coloring pages unlock when Stripe confirms payment for your current billing period."
                      : config?.aiColoringEnabled
                        ? "AI coloring pages and Buddy the bot unlock when Stripe confirms payment for your current billing period."
                        : "Buddy the bot unlocks when Stripe confirms payment for your current billing period."}</p>
                )}
                {isCloudConfigured && billing.aiColoringPaid === true && <button type="button" className="family-manage" onClick={() => onNavigate("/coloring-book")}>My Coloring Book</button>}
                {isCloudConfigured && billing.active && config?.coloringCredits?.purchases === true && (
                  <a className="family-manage" href="/credits" onClick={(event) => {
                    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
                    event.preventDefault();
                    onNavigate("/credits");
                  }}>Need more pages? Add page credits</a>
                )}
                {!giftRunning || billing.manageable
                  ? <button type="button" className="family-manage" disabled={busy} onClick={() => callBilling("/api/billing/portal")}>Manage billing</button> : null}
                {/* Subscribing starts billing now and pauses the gift, so the card says so before the click (UX3-2). */}
                {giftRunning && !billing.manageable && !showGiftBuy ? <>
                  <p className="family-renewal">Subscribing now pauses your gift time. It picks up again whenever your subscription ends, so none of it is lost.</p>
                  <button type="button" className="family-manage" onClick={() => setShowGiftBuy(true)}>Subscribe to Jam Pass</button>
                </> : null}
                {giftLink}
              </>
            ) : (
              <>
                <h2>{giftRunning ? "Subscribe to Jam Pass" : "Get a Jam Pass"}</h2>
                {giftRunning ? <p>Subscribing now pauses your gift time. It picks up again whenever your subscription ends, so none of it is lost.</p> : null}
                {/* In season (holiday.md 6.2, line 3; line 4 went at the release-4 merge: Jam Pass can be given as a gift now, and the gift link below says so). */}
                {seasonOn && !giftRunning && <p className="family-gift">A gift for the whole family’s drawing time: no ads for you in any room, no ads for your signed-in guests in the Art Jams you host, and art postcards of the pictures you paint together.</p>}
                {price && <>
                  <div className="family-price-toggle" role="group" aria-label="Billing frequency">
                    <button type="button" aria-pressed={interval === "monthly"} className={interval === "monthly" ? "is-on" : ""} onClick={() => setInterval("monthly")}>Monthly</button>
                    <button type="button" aria-pressed={interval === "yearly"} className={interval === "yearly" ? "is-on" : ""} onClick={() => setInterval("yearly")}>
                      Yearly{yearlySavings > 0 ? ` · save ${yearlySavings}%` : ""}
                    </button>
                  </div>
                  <p className="family-price"><strong>{priceAmount}</strong><span>/{priceUnit}</span></p>
                  <p className="family-price-note">Renews {interval}. A grown-up can manage or cancel renewal in Stripe.</p>
                </>}
                {session && configuredForPlan ? (
                  <label className="family-adult-check">
                    <input type="checkbox" checked={adultConfirmed} onChange={(event) => setAdultConfirmed(event.target.checked)} />
                    <span>I am an adult and authorize this subscription.</span>
                  </label>
                ) : null}
                <button
                  type="button"
                  className="primary-action family-buy"
                  disabled={busy || !configuredForPlan || (session && !adultConfirmed)}
                  onClick={() => session ? callBilling("/api/billing/checkout", {
                    interval,
                    adultConfirmed,
                    termsVersion: config?.termsVersion,
                  }) : onNavigate("/signup?return=/jam-pass")}
                >
                  {busy ? "Opening secure checkout…" : !config ? "Checking availability…" : !configuredForPlan ? "Subscriptions opening soon" : !session ? "Create an account or sign in" : "Get Jam Pass"}
                </button>
                {giftLink}
                {!configuredForPlan ? (
                  <div className="family-setup-note" role="status">
                    <p>{config ? "Jam Pass checkout is currently unavailable. You can still draw together for free." : "You can start drawing while we check."}</p>
                    <button type="button" onClick={() => isCloudConfigured && !session ? onNavigate("/friends") : openRoom()}>Draw with friends for free</button>
                  </div>
                ) : null}
              </>
            )}
            {message ? <p className="account-status" role="status">{message}</p> : null}
          </div>
        </section>

        <section className="family-plain-language">
          <h2>What can we do for free?</h2>
          <p>Open a public room as a guest, choose a sheet from the free coloring library, paint together and save your drawing. Friends and family can meet by room code. On a site with accounts, sign in to enter a private room.</p>
          <a href="/rooms" onClick={event => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
            event.preventDefault();
            onNavigate("/rooms");
          }}>Browse drawing rooms</a>
        </section>
      </main>
      <SiteFooter onNavigate={onNavigate} />
    </div>
  );
}
