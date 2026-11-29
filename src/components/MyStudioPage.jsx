// "My studio" (/me): one page for what a person keeps on Drawesome. Their plan,
// the boards they've drawn on, the artwork they saved, and the friends they've
// invited with their code.
//
// Anonymous-first: with no account (or no PocketBase at all) it still shows
// this device's recent rooms and device-saved art. Signing in swaps in the
// account's copies. Everything here reads existing stores (including the
// server's page-credit balance from GET /api/credits/me, and the device's
// unsaved October sketchbook record, utils/guestSketchbook.js, already on the
// wipe lists), so there is no new durable client data to add to the
// account-deletion wipe lists.
//
// Saved boards (docs/specs/site.md 2.4 and 2.5): where the server enforces a
// board limit (accounts and the Jam Pass catalog configured), "My boards" holds
// only the boards this account owns, with a counter and Delete, and every other
// room goes under "Rooms you've been in". Elsewhere it stays one combined list.
// The limit only ever stops a NEW board; nothing here deletes anything by itself.

import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import MyRooms from "./MyRooms";
import GiftsGiven from "./GiftsGiven";
import useMyRooms from "../hooks/useMyRooms";
import { fetchBoardQuota, filterRoomsByRoles } from "../utils/boardsApi";
import { SiteSponsorSlot } from "../utils/ads";
import { getSession, isCloudConfigured, onAuthStateChange } from "../utils/auth";
import { getDeviceKey } from "../utils/deviceIdentity";
import { friendsApi } from "../utils/friendsApi";
import { useUnreadMessages } from "../hooks/useUnreadMessages";
import { useInboxCount } from "../hooks/useInboxCount";
import { createInviteCode } from "../utils/social";
import { sketchbookApi } from "../utils/mySketchbookApi";
import { claimSketchbook, fetchMySketchbook, fetchSketchbook } from "../utils/sketchbookApi";
import { clearGuestSketchbook, readGuestSketchbook } from "../utils/guestSketchbook";
import "./my-studio.css";

// The share sheet is only fetched when someone taps Share on a saved picture.
const ShareArtSheet = lazy(() => import("./ShareArtSheet"));

function useCopy() {
  const [copied, setCopied] = useState("");
  const copy = async (value, label) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
    } catch {
      setCopied("Copy it from here: " + value);
    }
  };
  return [copied, copy];
}

// /api/billing/config, read once for the page: undefined while loading, null
// when it can't be read. `configured` says Jam Pass can be bought right now;
// `boards` ({ free, pass }) is there only where the board limit is enforced.
function useBillingConfig() {
  const [config, setConfig] = useState(undefined);
  useEffect(() => {
    let active = true;
    fetch("/api/billing/config", { cache: "no-store" }).then(res => (res.ok ? res.json() : null))
      .then(value => { if (active) setConfig(value && typeof value === "object" ? value : null); })
      .catch(() => { if (active) setConfig(null); });
    return () => { active = false; };
  }, []);
  return config;
}

// "up to 100", or "as many as you like" when Jam Pass has no cap (JAM_PASS_BOARD_LIMIT=0).
const passKeeps = pass => (Number(pass) > 0 ? `up to ${pass}` : "as many as you like");

function Plan({ session, onNavigate, billingConfig }) {
  const config = billingConfig?.configured ? billingConfig : null;
  const boardLimits = billingConfig?.boards || null;
  // Page credits (coloring-page credits): read from the same config.
  const creditsEnabled = isCloudConfigured && billingConfig?.coloringCredits?.enabled === true;
  const creditsOnSale = isCloudConfigured && billingConfig?.coloringCredits?.purchases === true;
  const [billing, setBilling] = useState(null);
  const [credits, setCredits] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const token = session?.access_token || "";
  useEffect(() => {
    setBilling(null);
    if (!token) return undefined;
    let active = true;
    fetch("/api/billing/me", { cache: "no-store", headers: { Authorization: `Bearer ${token}` } })
      .then(res => (res.ok ? res.json() : null)).then(value => { if (active) setBilling(value); }).catch(() => {});
    return () => { active = false; };
  }, [token]);
  // Page credits: the balance (while credits are on) and whether the account
  // has credit pages in My Coloring Book (even after credits are switched off).
  useEffect(() => {
    setCredits(null);
    if (!token) return undefined;
    let active = true;
    fetch("/api/credits/me", { cache: "no-store", headers: { Authorization: `Bearer ${token}` } })
      .then(res => (res.ok ? res.json() : null)).then(value => { if (active) setCredits(value); }).catch(() => {});
    return () => { active = false; };
  }, [token]);

  const manage = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/billing/portal", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: "{}" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) throw new Error("portal");
      window.location.href = data.url;
    } catch {
      setError("Billing couldn’t open just now. Please try again.");
      setBusy(false);
    }
  };

  const go = href => event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    onNavigate(href);
  };
  const hasPass = Boolean(billing?.active);
  // Jam Pass gift time (/api/billing/me has `gift` only for an account with gift time to show).
  const gift = billing?.gift || null;
  const giftRunning = hasPass && billing.source === "gift";
  const giftDate = ms => new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
  const giftSaved = gift?.state === "saved"
    ? (gift.savedMonths >= 12 && gift.savedMonths % 12 === 0 ? (gift.savedMonths === 12 ? "1 year" : `${gift.savedMonths / 12} years`)
      : gift.savedMonths > 0 ? `${gift.savedMonths} ${gift.savedMonths === 1 ? "month" : "months"}${gift.savedDays > 0 ? ` and ${gift.savedDays} ${gift.savedDays === 1 ? "day" : "days"}` : ""}`
      : `${gift.savedDays} ${gift.savedDays === 1 ? "day" : "days"}`) : "";
  return <>
    <section className={"studio-plan" + (hasPass ? " has-pass" : "")} aria-labelledby="studio-plan-title">
      <div>
        <p className="studio-label">Your plan</p>
        <h2 id="studio-plan-title">{giftRunning ? "Jam Pass (gift)" : hasPass ? "Jam Pass" : "Free"}</h2>
        {giftRunning
          ? <p>{gift.endingSoon
            ? `Your gift Jam Pass ends on ${giftDate(gift.until)}. Nothing will be charged. A grown-up can keep Jam Pass going with a subscription.`
            : `Jam Pass, a gift, until ${giftDate(gift.until)}. Nothing is charged when it ends.`}</p>
          : hasPass
          ? <p>No ads for you, or for anyone you invite to a room you host.{config?.aiBuddyEnabled ? " Ask Buddy the bot to draw with you in a room you host." : ""}{billing.renewsAt ? ` ${billing.cancelAtPeriodEnd ? "Ends" : "Renews"} ${new Date(billing.renewsAt).toLocaleDateString()}.` : ""}</p>
          : billing?.manageable
            ? <p>Your Jam Pass billing needs attention. Update your payment method to keep painting ad-free.</p>
            : <p>Draw in any room for free. Free rooms show one small ad.{config?.display?.monthly ? ` Jam Pass removes ads for you and your guests for ${config.display.monthly}.` : ""}</p>}
        {giftSaved ? <p>You have {giftSaved} of gift Jam Pass saved. It starts when your subscription ends.</p> : null}
        {gift?.state === "ended" && gift.endedAt ? <p>Your gift Jam Pass ended on {giftDate(gift.endedAt)}. Thanks for painting with us!</p> : null}
        {creditsEnabled && credits && Number.isSafeInteger(credits.balance) && (
          <p className="studio-credits"><span>Page credits: <strong>{credits.balance}</strong></span>
            {creditsOnSale && <><a className="studio-link" href="/credits" onClick={go("/credits")}>Add page credits</a>{" "}</>}
            <a className="studio-link" href="/credits#history" onClick={go("/credits#history")}>History</a>
          </p>
        )}
        {!hasPass && !billing?.manageable && boardLimits
          ? <p>Free accounts keep {boardLimits.free} boards; Jam Pass keeps {passKeeps(boardLimits.pass)}.</p> : null}
        {error && <p role="alert">{error}</p>}
      </div>
      <div className="studio-plan-actions">
        {giftRunning && !billing.manageable
          ? <a className="studio-button" href="/jam-pass" onClick={go("/jam-pass")}>Subscribe to Jam Pass</a>
          : hasPass || billing?.manageable
          ? <button type="button" className="studio-button" disabled={busy} onClick={manage}>{busy ? "Opening Stripe…" : "Manage billing"}</button>
          : <a className="studio-button is-loud" href="/jam-pass" onClick={go("/jam-pass")}>{config?.display?.monthly ? "Get Jam Pass" : "See Jam Pass"} <span aria-hidden="true">↗</span></a>}
        {((hasPass && billing.aiColoringPaid === true) || credits?.hasPages === true) && <a className="studio-link" href="/coloring-book" onClick={go("/coloring-book")}>My Coloring Book</a>}
      </div>
    </section>
    {/* Free plan only, and never while the plan is still loading for a signed-in person. */}
    {!hasPass && (!token || billing !== null) && <SiteSponsorSlot />}
  </>;
}

// "My sketchbook" (docs/specs/sketchbook.md 14.3): shown only where sketchbooks are on and
// accounts exist. Signed out it invites a sign-in; signed in it shows the name and how many
// pages anyone with the link can see.
function SketchbookCard({ session, onNavigate }) {
  const token = session?.access_token || "";
  const [config, setConfig] = useState(null);
  const [book, setBook] = useState(null);
  useEffect(() => {
    if (!isCloudConfigured) return undefined;
    let active = true;
    sketchbookApi.config(token).then((res) => { if (active) setConfig(res.ok ? res.json : null); });
    if (token) sketchbookApi.me(token).then((res) => { if (active && res.ok) setBook(res.json.book); });
    return () => { active = false; };
  }, [token]);
  if (!isCloudConfigured || !config?.enabled || !config.accounts) return null;
  const go = href => event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    onNavigate(href);
  };
  return <section className="studio-section studio-sketchbook" aria-labelledby="studio-sketchbook-title">
    <div className="studio-heading">
      <h2 id="studio-sketchbook-title" tabIndex={-1}>My sketchbook</h2>
      <a className="studio-button" href="/me/sketchbook" onClick={go("/me/sketchbook")}>{book?.handle ? "Open" : "Start your sketchbook"} <span aria-hidden="true">→</span></a>
    </div>
    <p className="studio-note">{!token ? "Sign in to keep a sketchbook of your drawings, from Drawesome and from paper."
      : book?.handle ? <>Your sketchbook <strong>{book.handle}</strong>: {book.pages.length} {book.pages.length === 1 ? "page" : "pages"}, {book.livePages} public.</>
        : "Keep your drawings in a sketchbook: pictures from Drawesome and photos of drawings on paper. Every page is private until you share it."}</p>
  </section>;
}

// "Your October sketchbook" (docs/SKETCHBOOKS-CONTRACT.md): new October sketchbooks
// closed on 2026-11-29, and this is where an owner finds the one they already have.
// It shows only when there is one: the account's own book, or the unsaved book this
// device started (saved to the signed-in account here, as the old start page did).
function OctoberSketchbookCard({ session, onNavigate }) {
  const token = session?.access_token || "";
  const [book, setBook] = useState(null);
  useEffect(() => {
    let active = true;
    const auth = token ? { access_token: token } : null;
    (async () => {
      const guest = readGuestSketchbook();
      if (auth && guest) {
        const saved = await claimSketchbook(guest.token, auth);
        if (!active) return;
        // Saved, or a token that can never work again: forget it. Offline keeps it for later.
        if (saved.ok || saved.error === "claim_invalid" || saved.error === "bad_token" || saved.status === 404) clearGuestSketchbook();
        if (saved.ok && saved.json?.book?.id) { setBook(saved.json.book); return; }
      }
      if (auth) {
        const mine = await fetchMySketchbook(auth);
        if (!active) return;
        if (mine.ok && mine.json?.book?.id) { setBook(mine.json.book); return; }
      }
      const local = readGuestSketchbook();
      if (local) {
        const found = await fetchSketchbook(local.bookId, auth);
        if (active && found.ok && found.json?.book?.id) setBook(found.json.book);
      }
    })().catch(() => {});
    return () => { active = false; };
  }, [token]);
  if (!book) return null;
  const href = `/sketchbook/${encodeURIComponent(book.id)}`;
  const pages = Number(book.pageCount) || 0;
  return <section className="studio-section studio-october" aria-labelledby="studio-october-title">
    <div className="studio-heading">
      <h2 id="studio-october-title" tabIndex={-1}>Your October sketchbook</h2>
      <a className="studio-button" href={href} onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        onNavigate(href);
      }}>Open <span aria-hidden="true">→</span></a>
    </div>
    <p className="studio-note">{book.title ? <><strong>{book.title}</strong>: </> : null}
      {pages} {pages === 1 ? "page" : "pages"} from October 2026, {book.unsaved ? "public and kept on this device"
        : book.public ? "public (anyone with the link can watch)" : "private (only you and your invited artists)"}.
      {book.unsaved && isCloudConfigured && !token ? " Sign in on this device to keep it in your account." : ""}</p>
  </section>;
}

function SavedArt({ session }) {
  const token = session?.access_token || "";
  const [state, setState] = useState({ status: "loading", items: [], max: 0 });
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const [shareItem, setShareItem] = useState(null);

  const headers = useCallback(() => (token ? { Authorization: `Bearer ${token}` } : { "X-Drawesome-Device-Key": getDeviceKey() }), [token]);
  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/artworks", { cache: "no-store", headers: headers() });
      if (!res.ok) throw new Error("load");
      const data = await res.json();
      setState({ status: "ready", items: Array.isArray(data.items) ? data.items : [], max: data.max || 0 });
    } catch {
      setState(current => ({ ...current, status: "error" }));
    }
  }, [headers]);
  useEffect(() => { setState({ status: "loading", items: [], max: 0 }); load(); }, [load]);
  // The stored 1600 x 1000 picture, for the share sheet (signed in only).
  const shareImage = useCallback(() => {
    if (!shareItem) return Promise.resolve(null);
    return fetch(`/api/artworks/${encodeURIComponent(shareItem.id)}`, { cache: "no-store", headers: headers() })
      .then(res => (res.ok ? res.json() : null))
      .then(data => (data?.image?.startsWith("data:image/") ? data.image : null));
  }, [headers, shareItem]);
  const closeShare = useCallback(() => setShareItem(null), []);

  const download = async (item) => {
    setBusy(item.id);
    setNote("");
    try {
      const res = await fetch(`/api/artworks/${encodeURIComponent(item.id)}`, { cache: "no-store", headers: headers() });
      const data = res.ok ? await res.json() : null;
      if (!data?.image?.startsWith("data:image/")) throw new Error("image");
      const link = document.createElement("a");
      link.href = data.image;
      link.download = (item.name || "drawesome-art").replace(/[^\w -]+/g, "").trim().slice(0, 60) + ".png";
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch {
      setNote("That picture couldn’t be downloaded. Please try again.");
    }
    setBusy("");
  };
  const remove = async (item) => {
    setBusy(item.id);
    setNote("");
    try {
      const res = await fetch(`/api/artworks/${encodeURIComponent(item.id)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(token ? {} : { userKey: getDeviceKey() }),
      });
      if (!res.ok) throw new Error("delete");
      setState(current => ({ ...current, items: current.items.filter(entry => entry.id !== item.id) }));
      setNote("Picture deleted.");
    } catch {
      setNote("That picture couldn’t be deleted. Please try again.");
    }
    setConfirm("");
    setBusy("");
  };

  return <section className="studio-section" aria-labelledby="studio-art-title">
    <div className="studio-heading">
      <h2 id="studio-art-title" tabIndex={-1}>Saved artwork</h2>
      {state.status === "ready" && state.max > 0 && <p>{state.items.length} of {state.max} saved</p>}
    </div>
    {note && <p className="studio-note" role="status">{note}</p>}
    {state.status === "loading" ? <p role="status">Finding your pictures…</p>
      : state.status === "error" ? <p role="status">Your pictures couldn’t load. <button type="button" className="studio-link" onClick={load}>Try again</button></p>
      : !state.items.length ? <p className="studio-empty">Nothing saved yet. In any room, open <strong>Tools</strong> and choose <strong>Save</strong>, and the picture lands here{token ? "" : " on this device"}.</p>
      : <ul className="studio-art">
        {state.items.map(item => <li key={item.id}>
          <div className="studio-art-picture">{item.thumb ? <img src={item.thumb} alt={item.name || "Saved drawing"} loading="lazy" /> : <span aria-hidden="true">🎨</span>}</div>
          <strong>{item.name || "My drawing"}</strong>
          {item.createdAt ? <span>{new Date(item.createdAt).toLocaleDateString()}</span> : null}
          {confirm === item.id
            ? <div className="studio-art-actions"><span>Delete for good?</span>
              <button type="button" className="studio-link" disabled={busy === item.id} onClick={() => remove(item)}>Yes, delete</button>
              <button type="button" className="studio-link" onClick={() => setConfirm("")}>Keep</button></div>
            : <div className="studio-art-actions">
              {token ? <button type="button" className="studio-link" onClick={() => setShareItem(item)} aria-label={`Share ${item.name || "My drawing"}`}>Share</button> : null}
              <button type="button" className="studio-link" disabled={busy === item.id} onClick={() => download(item)}>Download</button>
              <button type="button" className="studio-link is-quiet" onClick={() => setConfirm(item.id)}>Delete</button></div>}
        </li>)}
      </ul>}
    {token && shareItem ? <Suspense fallback={null}>
      <ShareArtSheet key={shareItem.id} getImage={shareImage} onClose={closeShare} />
    </Suspense> : null}
  </section>;
}

function Invites({ session, onNavigate }) {
  const token = session?.access_token || "";
  const [state, setState] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, copy] = useCopy();

  const load = useCallback(() => {
    if (!token) return;
    friendsApi(token).then(value => { setState(value); setError(""); }).catch(problem => setError(problem.status === 401 ? "expired" : problem.message));
  }, [token]);
  useEffect(() => { setState(null); setError(""); load(); }, [load]);

  const act = async (path, method, body) => {
    setBusy(true);
    try { setState(await friendsApi(token, path, { method, body })); setError(""); } catch (problem) { setError(problem.message); }
    setBusy(false);
  };
  const go = (href, state) => event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    onNavigate(href, state);
  };
  const messages = Boolean(state?.features?.messages);
  const heading = <div className="studio-heading"><h2 id="studio-invites-title" tabIndex={-1}>Friends &amp; invites</h2>
    {token && <a className="studio-link" href="/friends" onClick={go("/friends")}>Manage friends <span aria-hidden="true">↗</span></a>}</div>;

  if (!isCloudConfigured) return <section className="studio-section" aria-labelledby="studio-invites-title">
    {heading}
    <p className="studio-empty">Make a room code and send the link. Everyone who opens it paints on the same page.</p>
    <a className="studio-button" href="/friends" onClick={go("/friends")}>Make a room code</a>
  </section>;
  if (!token || error === "expired") return <section className="studio-section" aria-labelledby="studio-invites-title">
    {heading}
    <p className="studio-empty">Sign in to get your own friend code. Friends who use it get a private room with you that is always there.</p>
    <a className="studio-button" href="/signup?mode=login&return=%2Fme" onClick={go("/signup?mode=login&return=%2Fme")}>Sign in</a>
  </section>;

  const link = state?.self ? `${window.location.origin}/friends?add=${state.self.code}` : "";
  return <section className="studio-section" aria-labelledby="studio-invites-title">
    {heading}
    {error && <p role="alert">{error} <button type="button" className="studio-link" onClick={load}>Try again</button></p>}
    {!state && !error && <p role="status">Opening your friends list…</p>}
    {state && !state.self && <>
      <p className="studio-empty">Pick a nickname to get your friend code, then invite people with one link.</p>
      <a className="studio-button" href="/friends" onClick={go("/friends")}>Get my friend code</a>
    </>}
    {state?.self && <>
      <div className="studio-code">
        <div>
          <p className="studio-label">Your friend code</p>
          <strong>{state.self.code}</strong>
          <p>Friends see you as <b>{state.self.name}</b>. Send the invite link, or read them the code.</p>
        </div>
        <div className="studio-code-actions">
          <button type="button" className="studio-button is-loud" onClick={() => copy(link, "Invite link copied.")}>Copy invite link</button>
          <button type="button" className="studio-button" onClick={() => copy(state.self.code, "Friend code copied.")}>Copy code</button>
          {copied && <span role="status">{copied}</span>}
        </div>
      </div>
      <div className="studio-people">
        <div>
          <h3>Waiting for you <span>{state.incoming.length}</span></h3>
          {!state.incoming.length ? <p>No new requests.</p> : <ul>{state.incoming.map(person => <li key={person.code}>
            <span className="studio-person"><b>{person.name}</b><span className="studio-person-code">{person.code}</span></span>
            <span className="studio-row-actions">
              <button type="button" className="studio-link" disabled={busy} onClick={() => act("/accept", "POST", { code: person.code })}>Accept</button>
              <button type="button" className="studio-link is-quiet" disabled={busy} onClick={() => act("/contact/" + encodeURIComponent(person.code), "DELETE")}>Decline</button>
            </span>
          </li>)}</ul>}
        </div>
        <div>
          <h3>Invites you sent <span>{state.outgoing.length}</span></h3>
          {!state.outgoing.length ? <p>None waiting.</p> : <ul>{state.outgoing.map(person => <li key={person.code}>
            <b>{person.name}</b>
            <button type="button" className="studio-link is-quiet" disabled={busy} onClick={() => act("/contact/" + encodeURIComponent(person.code), "DELETE")}>Cancel</button>
          </li>)}</ul>}
        </div>
        <div>
          <h3>Friends <span>{state.friends.length}</span></h3>
          {!state.friends.length ? <p>When someone accepts, your shared room shows up here.</p> : <ul>{state.friends.map(person => <li key={person.code}>
            <b>{person.name}</b>
            <span className="studio-row-actions">
              {/* The friend code rides in history.state, never in the URL. */}
              {messages && <a className="studio-link" href="/messages" aria-label={"Message " + person.name} onClick={go("/messages", { thread: person.code })}>Message</a>}
              <a className="studio-link" href={"/join/" + encodeURIComponent(person.roomCode)} onClick={go("/join/" + encodeURIComponent(person.roomCode))}>Draw together <span aria-hidden="true">↗</span></a>
            </span>
          </li>)}</ul>}
        </div>
      </div>
    </>}
  </section>;
}

// The board counter next to "My boards" (only where the limit is enforced).
function boardCounter(quota) {
  if (!quota?.enforced) return "";
  const { owned, limit, plan } = quota;
  if (limit == null) return `${owned} ${owned === 1 ? "board" : "boards"}`;
  if (owned > limit) return `${owned} boards · ${plan === "jam_pass" ? "a Jam Pass keeps" : "free accounts keep"} ${limit}`;
  return `${owned} of ${limit} boards`;
}

// Shown under the heading when "Start a new board" is tapped while full. It
// states facts and links to information; it never asks a child to buy anything
// or to get a grown-up to. The Jam Pass sentence only appears when Jam Pass can
// actually be bought right now (configured: true).
function BoardsFullNote({ quota, billingConfig, onNavigate }) {
  const { owned, limit, plan } = quota;
  let text;
  if (plan === "jam_pass") {
    text = owned > limit
      ? `Your ${owned} boards are all safe. A Jam Pass keeps ${limit} at a time, so to start a new one, delete boards until you have fewer than ${limit}.`
      : `You have ${limit} boards, the most a Jam Pass keeps. Delete one you’re finished with to start another.`;
  } else if (owned > limit) {
    text = `Your ${owned} boards are all safe. Free accounts keep ${limit} at a time, so to start a new one, delete boards until you have fewer than ${limit}.`;
  } else {
    text = `Your ${limit} free boards are full. Delete a board you’re finished with to start another.`;
  }
  const pass = billingConfig?.boards?.pass;
  const showPass = plan !== "jam_pass" && billingConfig?.configured === true && billingConfig?.boards;
  return <div className="studio-note studio-full-note" role="status">
    <p>{text}</p>
    {showPass ? <p>
      Jam Pass, the plan for grown-ups, keeps {Number(pass) > 0 ? `up to ${pass} boards` : "as many boards as you like"}.{" "}
      <a className="studio-link" href="/jam-pass" onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        onNavigate("/jam-pass");
      }}>About Jam Pass <span aria-hidden="true">↗</span></a>
    </p> : null}
  </div>;
}

// "My boards" and "Rooms you've been in": one rooms request feeds both lists.
function StudioRooms({ session, billingConfig, onNavigate }) {
  const token = session?.access_token || null;
  const rooms = useMyRooms({ token });
  const quota = token ? rooms.boards : null;
  const split = Boolean(quota?.enforced);
  const [fullQuota, setFullQuota] = useState(null);
  const [checking, setChecking] = useState(false);
  const join = code => onNavigate(`/join/${code}`);

  // A new board: signed in, ask the server first so a full account gets the
  // note instead of a refused room. If it can't be asked, go anyway and let
  // the server decide (the studio explains a refusal).
  const startBoard = async () => {
    if (checking) return;
    if (token) {
      setChecking(true);
      try {
        const fresh = await fetchBoardQuota(token);
        if (fresh.enforced && fresh.full) {
          setFullQuota(fresh);
          setChecking(false);
          return;
        }
      } catch { /* the server's door decides */ }
      setChecking(false);
    }
    setFullQuota(null);
    onNavigate(`/join/${createInviteCode()}`);
  };

  // /me#studio-rooms-title (the homepage's "All your rooms") and
  // /me#studio-boards-title (the studio's board limit card) land on their
  // section once the lists are in; with one combined list both land on it.
  const landed = useRef(false);
  useEffect(() => {
    if (landed.current || rooms.status !== "ready") return;
    const hash = window.location.hash.slice(1);
    if (hash !== "studio-rooms-title" && hash !== "studio-boards-title") return;
    landed.current = true;
    const target = document.getElementById(hash) || document.getElementById("studio-boards-title");
    if (!target) return;
    target.scrollIntoView({ block: "start" });
    target.focus({ preventScroll: true });
  }, [rooms.status]);

  const others = split ? filterRoomsByRoles(rooms.allRooms, ["owned", "cohost", "visited"]) : [];
  const counter = split ? boardCounter(quota) : "";
  const signInLine = !token && rooms.hiddenPrivate > 0
    ? <p className="studio-note">Sign in to see the private rooms you’ve been in.</p> : null;

  return <>
    <section className="studio-section" aria-labelledby="studio-boards-title">
      <div className="studio-heading">
        <h2 id="studio-boards-title" tabIndex={-1}>My boards</h2>
        <div className="studio-heading-side">
          {counter ? <p className="studio-board-count">{counter}</p> : null}
          <button type="button" className="studio-button" disabled={checking} onClick={startBoard}>Start a new board <span aria-hidden="true">＋</span></button>
        </div>
      </div>
      {fullQuota ? <BoardsFullNote quota={fullQuota} billingConfig={billingConfig} onNavigate={onNavigate} /> : null}
      {split
        ? <MyRooms data={rooms} variant="grid" token={token} onJoin={join} roles={["owner"]}
          onDelete={() => setFullQuota(null)}
          empty="No boards yet. Start a new board and it’ll show up here." />
        : <>
          <MyRooms data={rooms} variant="grid" token={token} onJoin={join} onHide={() => {}} />
          {signInLine}
        </>}
    </section>
    {split && others.length ? <section className="studio-section" aria-labelledby="studio-rooms-title">
      <div className="studio-heading">
        <h2 id="studio-rooms-title" tabIndex={-1}>Rooms you’ve been in</h2>
      </div>
      <MyRooms data={rooms} variant="grid" token={token} onJoin={join} roles={["owned", "cohost", "visited"]} onHide={() => {}} empty={null} />
    </section> : null}
  </>;
}

// Signed in only: one calm row of text links under the page header. With the account inbox on, its link (and
// count, which includes friend messages) takes the Messages link's place; friends' Message links stay below.
function QuickLinks({ inbox, inboxCount, onNavigate }) {
  const unread = inbox.enabled && !inbox.off ? inbox.count : 0;
  const inboxOn = inboxCount.state === "on";
  const plain = event => !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0);
  // Scroll to a section on this page without touching the URL; the heading
  // takes focus so a keyboard or screen-reader user lands there too.
  const jump = id => event => {
    if (!plain(event)) return;
    event.preventDefault();
    const target = document.getElementById(id);
    if (!target) return;
    target.scrollIntoView({ block: "start" });
    target.focus({ preventScroll: true });
  };
  return <nav className="studio-quick" aria-label="Quick links">
    {inboxOn ? <a className="studio-link" href="/inbox" onClick={event => { if (plain(event)) { event.preventDefault(); onNavigate("/inbox"); } }}>
      Inbox{inboxCount.count > 0 ? ` (${inboxCount.count > 99 ? "99+" : inboxCount.count} new)` : ""}</a>
      : inbox.enabled && <a className="studio-link" href="/messages" onClick={event => { if (plain(event)) { event.preventDefault(); onNavigate("/messages"); } }}>
        Messages{unread > 0 ? ` (${unread > 99 ? "99+" : unread} new)` : ""}</a>}
    <a className="studio-link" href="#studio-invites-title" onClick={jump("studio-invites-title")}>Invite a friend</a>
    <a className="studio-link" href="#studio-art-title" onClick={jump("studio-art-title")}>Share a picture</a>
  </nav>;
}

export default function MyStudioPage({ onNavigate }) {
  const [session, setSession] = useState(isCloudConfigured ? undefined : null);
  useEffect(() => {
    if (!isCloudConfigured) return undefined;
    let active = true;
    let changed = false;
    const unsubscribe = onAuthStateChange(value => { changed = true; if (active) setSession(value); });
    getSession().then(value => { if (active && !changed) setSession(value); });
    return () => { active = false; unsubscribe(); };
  }, []);
  const ready = session !== undefined;
  const billingConfig = useBillingConfig();
  // One poller at a time (useInboxCount): friend messages are asked only once the inbox says it is off.
  const inboxCount = useInboxCount(session);
  const inbox = useUnreadMessages(inboxCount.state === "off" ? session : null);
  const name = session?.user?.name || session?.user?.user_metadata?.name || "";

  return <div className="site-page my-studio">
    <SiteNav onNavigate={onNavigate} current="/me" />
    <main className="studio-main" id="main-content">
      <header className="studio-top">
        <h1>My studio</h1>
        <p>{session ? `${name ? name + ", your" : "Your"} boards, saved artwork and friends, in one place.`
          : isCloudConfigured ? "Boards and artwork from this device. Sign in to keep them on every device and invite friends."
          : "Boards and artwork from this device."}</p>
        {ready && !session && isCloudConfigured && <a className="studio-button is-loud" href="/signup?mode=login&return=%2Fme"
          onClick={event => { if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); onNavigate("/signup?mode=login&return=%2Fme"); } }}>Sign in or create an account</a>}
        {session && <QuickLinks inbox={inbox} inboxCount={inboxCount} onNavigate={onNavigate} />}
      </header>
      {!ready ? <p role="status">Checking your account…</p> : <>
        <Plan session={session} onNavigate={onNavigate} billingConfig={billingConfig} />
        <GiftsGiven session={session} billingConfig={billingConfig} onNavigate={onNavigate} />
        <StudioRooms key={session?.access_token || "device"} session={session} billingConfig={billingConfig} onNavigate={onNavigate} />
        <SketchbookCard key={"sketchbook-" + (session?.user?.id || "device")} session={session} onNavigate={onNavigate} />
        <OctoberSketchbookCard key={"october-" + (session?.user?.id || "device")} session={session} onNavigate={onNavigate} />
        <SavedArt key={"art-" + (session?.user?.id || "device")} session={session} />
        <Invites session={session} onNavigate={onNavigate} />
      </>}
    </main>
    <SiteFooter onNavigate={onNavigate} />
  </div>;
}
