// /inbox (chat spec 2.6): what was sent to a signed-in account while it was away, in one list. Friend requests,
// room invitations from friends, mentions of your name in a private room, and (only while friend messages are on)
// friends with unread messages. Accounts only; the server answers 503 inbox_disabled unless INBOX_ENABLED is on.
//
// Privacy rules this page keeps (as /messages does):
// - No ads: if an ad script is already in this document it reloads itself once before any request.
// - No browser storage: everything lives in React state; the badge count is module state (useInboxCount).
// - Text is plain text; nothing in a mentioned line becomes a link.
import { useCallback, useEffect, useRef, useState } from "react";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import { getSession, isCloudConfigured, onAuthStateChange } from "../utils/auth";
import { friendsApi } from "../utils/friendsApi";
import { inboxApi, publishInboxCount } from "../hooks/useInboxCount";
import "./friends-page.css";
import "./inbox-page.css";

const POLL_MS = 60_000;
const SIGN_IN = "/signup?mode=login&return=%2Finbox";

// Not exported (a component file may export only its component).
function reloadIfAdScriptLoaded() {
  if (!document.querySelector('script[src*="googlesyndication.com"], script[src*="doubleclick.net"]')) return false;
  const state = window.history.state || {};
  if (Date.now() - (state.adFreeAt || 0) < 5000) return false;
  window.history.replaceState({ ...state, adFreeAt: Date.now() }, "");
  window.location.reload();
  return true;
}

function timeAgo(ts) {
  const s = Math.max(0, Math.round((Date.now() - Number(ts || 0)) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return m === 1 ? "1 minute ago" : `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 24) return h === 1 ? "1 hour ago" : `${h} hours ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

function PageLink({ href, onNavigate, state, children, ...props }) {
  return <a {...props} href={href} onClick={(event) => {
    if (!onNavigate || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(href, state);
  }}>{children}</a>;
}

const joinHref = (room) => "/join/" + encodeURIComponent(room);

function InboxList({ token, onNavigate }) {
  const [data, setData] = useState(null);
  const [problem, setProblem] = useState(""); // "" | "auth" | "disabled" | "blocked" | "network"
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [reported, setReported] = useState(() => new Set());
  const seenRead = useRef(0);
  const loaded = useRef(false);
  const inflight = useRef(null);

  const load = useCallback(async () => {
    inflight.current?.abort();
    const controller = new AbortController();
    inflight.current = controller;
    try {
      const value = await inboxApi(token, "", { signal: controller.signal });
      if (controller.signal.aborted) return;
      setData(value);
      setProblem("");
      publishInboxCount(token, value.unread);
      // Everything on screen now counts as read. Items newer than the read mark this page found keep their "new"
      // mark while the page is open.
      if (!loaded.current || value.unread > 0) seenRead.current = value.read || 0;
      loaded.current = true;
      if (value.unread > 0) {
        inboxApi(token, "/read", { method: "POST", body: { upTo: Date.now() } })
          .then((out) => publishInboxCount(token, out.unread)).catch(() => {});
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error?.status === 401) setProblem("auth");
      else if (error?.status === 403 && error.code === "blocked") setProblem("blocked");
      else if (error?.status === 503 && (error.code === "inbox_disabled" || error.code === "accounts_unconfigured")) setProblem("disabled");
      else setProblem("network");
    } finally {
      if (inflight.current === controller) inflight.current = null;
    }
  }, [token]);

  useEffect(() => {
    load();
    const tick = () => { if (!document.hidden) load(); };
    const timer = window.setInterval(tick, POLL_MS);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", tick);
      inflight.current?.abort();
    };
  }, [load]);

  const act = async (key, run, done) => {
    if (busy) return;
    setBusy(key);
    setNotice("");
    try {
      await run();
      if (done) setNotice(done);
      await load();
    } catch (error) {
      setNotice(error?.status === 429 ? "Please wait a moment before trying again." : error?.message || "That didn’t work. Try again.");
    } finally {
      setBusy("");
    }
  };
  const dismiss = (id) => act(id, () => inboxApi(token, "/items/" + encodeURIComponent(id), { method: "DELETE" }));
  const report = (id) => act("report:" + id, async () => {
    await inboxApi(token, "/items/" + encodeURIComponent(id) + "/report", { method: "POST", body: {} });
    setReported((prev) => new Set(prev).add(id));
  }, "Thanks for telling us. A moderator will look at it.");

  if (problem === "auth") return <section className="friends-account-invite inbox-state">
    <p>Sign in again to see your inbox.</p>
    <PageLink className="friends-primary" href={SIGN_IN + "&reauth=1"} onNavigate={onNavigate}>Sign in</PageLink>
  </section>;
  if (problem === "disabled") return <section className="friends-account-invite inbox-state"><p>The inbox isn’t available right now.</p></section>;
  if (problem === "blocked") return <section className="friends-account-invite inbox-state"><p>The inbox is unavailable for this account.</p></section>;
  if (!data) {
    return problem === "network"
      ? <div className="friends-error" role="alert"><p>The inbox couldn’t connect. Check your connection and try again.</p>
        <button type="button" className="friends-secondary" onClick={load}>Try again</button></div>
      : <p className="inbox-state" role="status">Opening your inbox…</p>;
  }

  const requests = data.requests || [];
  const invites = data.invites || [];
  const mentions = data.mentions || [];
  const messages = Array.isArray(data.messages) ? data.messages : [];
  const empty = !requests.length && !invites.length && !mentions.length && !messages.length;
  const isNew = (ts) => ts > seenRead.current;

  return <div className="inbox-body">
    {notice ? <p className="friends-notice" role="status">{notice}</p> : null}
    {problem === "network" ? <p className="friends-error" role="alert">The inbox couldn’t refresh. It tries again in a minute.</p> : null}
    {empty ? <p className="inbox-empty">Nothing new. 🎨</p> : null}

    {requests.length ? <section className="inbox-section" aria-labelledby="inbox-requests">
      <h2 id="inbox-requests">Friend requests</h2>
      <ul className="inbox-rows">{requests.map((r) => <li key={r.code} className="inbox-row">
        <p className="inbox-line"><strong>{r.name}</strong> wants to be friends.</p>
        <div className="inbox-actions">
          <button type="button" className="friends-primary" disabled={Boolean(busy)}
            onClick={() => act("accept:" + r.code, () => friendsApi(token, "/accept", { method: "POST", body: { code: r.code } }), `You and ${r.name} are friends now.`)}>Accept</button>
          <button type="button" className="friends-secondary" disabled={Boolean(busy)}
            onClick={() => act("decline:" + r.code, () => friendsApi(token, "/contact/" + encodeURIComponent(r.code), { method: "DELETE" }))}>Not now</button>
        </div>
      </li>)}</ul>
    </section> : null}

    {invites.length ? <section className="inbox-section" aria-labelledby="inbox-invites">
      <h2 id="inbox-invites">Invitations</h2>
      <ul className="inbox-rows">{invites.map((i) => <li key={i.id} className={`inbox-row${isNew(i.ts) ? " is-new" : ""}`}>
        <p className="inbox-line"><strong>{i.fromName}</strong> invited you to paint in {i.roomTitle || "a room"}. <span className="inbox-time">{timeAgo(i.ts)}</span></p>
        <div className="inbox-actions">
          <PageLink className="friends-primary" href={joinHref(i.room)} onNavigate={onNavigate}>Join</PageLink>
          <button type="button" className="friends-secondary" disabled={Boolean(busy)} onClick={() => dismiss(i.id)}>Dismiss</button>
        </div>
      </li>)}</ul>
    </section> : null}

    {mentions.length ? <section className="inbox-section" aria-labelledby="inbox-mentions">
      <h2 id="inbox-mentions">Mentions</h2>
      <ul className="inbox-rows">{mentions.map((m) => <li key={m.id} className={`inbox-row${isNew(m.ts) ? " is-new" : ""}`}>
        <p className="inbox-line"><strong>{m.fromName}</strong> mentioned you in {m.roomTitle || "a private room"} <span className="inbox-time">{timeAgo(m.ts)}</span></p>
        {typeof m.line === "string" && m.line
          ? <blockquote className="inbox-quote">“{m.line}”</blockquote>
          : <p className="inbox-gone">The message is no longer in the room’s recent chat.</p>}
        <div className="inbox-actions">
          <PageLink className="friends-primary" href={joinHref(m.room)} onNavigate={onNavigate}>Open room</PageLink>
          <button type="button" className="friends-secondary" disabled={Boolean(busy)} onClick={() => dismiss(m.id)}>Dismiss</button>
          {reported.has(m.id)
            ? <span className="inbox-reported">Reported</span>
            : <button type="button" className="friends-quiet inbox-report" disabled={Boolean(busy)} onClick={() => report(m.id)}>Report</button>}
        </div>
      </li>)}</ul>
    </section> : null}

    {messages.length ? <section className="inbox-section" aria-labelledby="inbox-messages">
      <h2 id="inbox-messages">Messages</h2>
      <ul className="inbox-rows">{messages.map((t) => <li key={t.code} className="inbox-row is-new">
        {/* The friend code rides in history.state, never in the URL (MessagesPage). */}
        <PageLink className="inbox-thread" href="/messages" state={{ thread: t.code }} onNavigate={onNavigate} aria-label={`${t.name}, ${t.unread} new`}>
          <span className="inbox-thread-head"><strong>{t.name}</strong> <span className="inbox-pill">{t.unread > 99 ? "99+" : t.unread} new</span></span>
          <span className="inbox-thread-preview">{t.preview}</span>
        </PageLink>
      </li>)}</ul>
    </section> : null}

    <footer className="inbox-foot">
      {data.messages !== null ? <PageLink className="friends-text-link" href="/messages" onNavigate={onNavigate}>All messages</PageLink> : null}
      <label className="inbox-toggle">
        <input type="checkbox" checked={data.prefs?.mentions !== false} disabled={Boolean(busy)}
          onChange={(event) => { const mentionsOn = event.target.checked; act("prefs", () => inboxApi(token, "/prefs", { method: "POST", body: { mentions: mentionsOn } })); }} />
        <span>Tell me when someone mentions me in a private room</span>
      </label>
    </footer>
  </div>;
}

export default function InboxPage({ onNavigate }) {
  const [reloading] = useState(reloadIfAdScriptLoaded);
  const [session, setSession] = useState(undefined);

  useEffect(() => {
    if (!isCloudConfigured || reloading) return undefined;
    let active = true;
    let changed = false;
    const unsubscribe = onAuthStateChange((value) => { changed = true; if (active) setSession(value); });
    getSession().then((value) => { if (active && !changed) setSession(value); });
    return () => { active = false; unsubscribe(); };
  }, [reloading]);

  if (reloading) return <main className="route-status" role="status" aria-live="polite"><h1>Opening your inbox…</h1></main>;

  const token = session?.access_token || "";
  return <div className="site-page discovery-page friends-page inbox-page">
    <SiteNav onNavigate={onNavigate} current="/inbox" />
    <main className="friends-main inbox-main" id="main-content">
      <header className="friends-heading inbox-heading"><h1>Inbox</h1></header>
      {!isCloudConfigured ? <section className="friends-account-invite inbox-state">
        <p>The inbox needs an account, and accounts aren’t available on this server.</p>
        <PageLink className="friends-primary" href="/" onNavigate={onNavigate}>Back to Drawesome</PageLink>
      </section>
        : session === undefined ? <p className="inbox-state" role="status">Checking your account…</p>
          : token ? <InboxList key={token} token={token} onNavigate={onNavigate} />
            : <section className="friends-account-invite inbox-state">
              <p>Sign in to see friend requests, invitations and mentions.</p>
              <PageLink className="friends-primary" href={SIGN_IN} onNavigate={onNavigate}>Sign in</PageLink>
            </section>}
    </main>
    <SiteFooter onNavigate={onNavigate} />
  </div>;
}
