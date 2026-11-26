// /messages (Connect): short text messages between two accounts that accepted
// each other as friends. REST plus polling, no socket.
//
// Privacy rules this page keeps:
// - No ads. It imports nothing from the ad code and mounts no sponsor slot, and
//   if an ad script is already in this document (the site is a single-page app
//   and /me loads one on demand) it reloads itself once before any request.
// - The open thread's friend code lives in history.state only, never in the
//   URL or the title (the site loads Google Analytics, which records both).
// - No browser storage: the list, the open thread and the unsent text live in
//   React state.
// - Text is shown as plain text; nothing in a message becomes a link.
import { useCallback, useEffect, useRef, useState } from "react";
import SiteNav from "./SiteNav";
import SiteFooter from "./SiteFooter";
import SocialHandles from "./SocialHandles";
import { getSession, isCloudConfigured, onAuthStateChange } from "../utils/auth";
import { messagesApi } from "../utils/messagesApi";
import { friendsApi } from "../utils/friendsApi";
import { publishUnread } from "../hooks/useUnreadMessages";
import "./friends-page.css";
import "./messages-page.css";

const FRIEND_CODE = /^[A-HJ-NP-Z2-9]{12}$/;
const LIST_POLL_MS = 30_000;
const THREAD_POLL_MS = 10_000;
const TEXT_LIMIT = 300;
const SIGN_IN = "/signup?mode=login&return=%2Fmessages";

// Not exported (a component file may export only its component).
function reloadIfAdScriptLoaded() {
  if (!document.querySelector('script[src*="googlesyndication.com"], script[src*="doubleclick.net"]')) return false;
  const state = window.history.state || {};
  if (Date.now() - (state.adFreeAt || 0) < 5000) return false; // reloaded a moment ago and it is back: do not loop
  window.history.replaceState({ ...state, adFreeAt: Date.now() }, "");
  window.location.reload();
  return true;
}

// A failure that ends the whole page view, or null for one the view handles itself.
function fatalKind(problem) {
  if (problem?.status === 401) return "auth";
  if (problem?.status === 403 && problem.code === "blocked") return "blocked";
  if (problem?.status === 503 && (problem.code === "messages_disabled" || problem.code === "accounts_unconfigured")) return "disabled";
  return null;
}

function threadCodeFromHistory() {
  const code = window.history.state?.thread;
  return typeof code === "string" && FRIEND_CODE.test(code) ? code : "";
}

function newClientId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
function dayLabel(ts) {
  const day = new Date(ts);
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (sameDay(day, today)) return "Today";
  if (sameDay(day, yesterday)) return "Yesterday";
  return day.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", ...(day.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) });
}
const timeLabel = (ts) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const listTime = (ts) => (sameDay(new Date(ts), new Date()) ? timeLabel(ts) : new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" }));

function PageLink({ href, onNavigate, children, ...props }) {
  return <a {...props} href={href} onClick={(event) => {
    if (!onNavigate || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(href);
  }}>{children}</a>;
}

function FatalState({ kind, onRetry, onNavigate }) {
  if (kind === "auth") return <section className="friends-account-invite messages-state">
    <p>Sign in again to see your messages.</p>
    <PageLink className="friends-primary" href={SIGN_IN + "&reauth=1"} onNavigate={onNavigate}>Sign in</PageLink>
  </section>;
  if (kind === "disabled") return <section className="friends-account-invite messages-state"><p>Messages aren’t available right now.</p></section>;
  if (kind === "blocked") return <section className="friends-account-invite messages-state"><p>Messages are unavailable for this account.</p></section>;
  return <div className="friends-error" role="alert">
    <p>Messages couldn’t connect. Check your connection and try again.</p>
    <button type="button" className="friends-secondary" onClick={onRetry}>Try again</button>
  </div>;
}

function rowPreview(thread) {
  if (!thread.canMessage) return "Not taking messages";
  if (thread.lastKind === "invite") return thread.lastMine ? "You sent a draw invite" : "Invited you to draw";
  if (thread.lastKind === "text") return thread.preview;
  return "";
}

function ThreadRow({ thread, current, onOpen }) {
  const label = thread.name + (thread.unread > 0 ? `, ${thread.unread} unread` : "");
  return <li>
    <button type="button" className={"messages-row" + (current ? " is-current" : "")} aria-current={current ? "true" : undefined}
      aria-label={label} onClick={() => onOpen(thread.code)}>
      <span className="messages-row-top">
        <strong className="messages-row-name">{thread.name}</strong>
        {thread.lastTs ? <span className="messages-row-time">{listTime(thread.lastTs)}</span> : null}
      </span>
      <span className="messages-row-bottom">
        <span className="messages-row-preview">{rowPreview(thread)}</span>
        {thread.unread > 0 ? <span className="messages-pill" aria-hidden="true">{thread.unread > 99 ? "99+" : thread.unread}</span> : null}
      </span>
    </button>
  </li>;
}

function InviteCard({ message, name, roomCode, onNavigate }) {
  const room = roomCode ? "/join/" + encodeURIComponent(roomCode) : "";
  if (message.mine) return <div className="messages-invite">
    <p>You invited {name} to draw.</p>
    {room ? <PageLink className="friends-text-link" href={room} onNavigate={onNavigate}>Open the room</PageLink> : null}
  </div>;
  return <div className="messages-invite">
    <p>{name} invited you to draw together.</p>
    {room ? <PageLink className="friends-primary" href={room} onNavigate={onNavigate}>Draw together</PageLink> : null}
  </div>;
}

function Thread({ token, code, summary, onBack, onLeave, onChanged, onRead, onFatal, onNavigate }) {
  const [friend, setFriend] = useState(summary ? { code, name: summary.name, roomCode: summary.roomCode, canMessage: summary.canMessage, handles: summary.handles } : null);
  const [messages, setMessages] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const loadedRef = useRef(false);
  const [loadError, setLoadError] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [alert, setAlert] = useState("");
  const [status, setStatus] = useState("");
  const [inviteNote, setInviteNote] = useState("");
  const [panel, setPanel] = useState(null); // 'report' | 'remove' | null
  const [reason, setReason] = useState("");
  const [reportState, setReportState] = useState(""); // '' | 'busy' | 'done' | 'again'
  const [removing, setRemoving] = useState(false);
  const last = useRef(0);
  const readUpTo = useRef(0);
  const reading = useRef(false);
  const loading = useRef(null);
  const attempt = useRef(null); // { text, id }: a retried unchanged draft keeps its client id
  const logRef = useRef(null);
  const headingRef = useRef(null);
  const panelRef = useRef(null);
  const composeRef = useRef(null);
  const atBottom = useRef(true);
  const mounted = useRef(false);
  const name = friend?.name || summary?.name || "your friend";

  const handleProblem = useCallback((problem) => {
    const fatal = fatalKind(problem);
    if (fatal) { onFatal(fatal); return true; }
    if (problem?.status === 404 && problem.code === "thread_unavailable") { onLeave("That conversation isn’t available any more."); return true; }
    if (problem?.status === 403 && problem.code === "messages_off") { onChanged(); onLeave(""); return true; }
    return false;
  }, [onChanged, onFatal, onLeave]);

  // Post the read marker when the friend's messages are on screen and the tab is visible.
  const markRead = useCallback(async (list) => {
    if (reading.current || document.hidden) return;
    const upTo = last.current;
    if (upTo <= readUpTo.current || !list.some((m) => !m.mine && m.id > readUpTo.current)) return;
    reading.current = true;
    try {
      const answer = await messagesApi(token, "/" + code + "/read", { method: "POST", body: { upTo } });
      readUpTo.current = Math.max(readUpTo.current, upTo);
      if (mounted.current) onRead(code, answer.unread);
    } catch (problem) {
      if (mounted.current) handleProblem(problem);
    } finally {
      reading.current = false;
    }
  }, [code, handleProblem, onRead, token]);

  const load = useCallback(async () => {
    if (loading.current || (document.hidden && loadedRef.current)) return;
    const controller = new AbortController();
    loading.current = controller;
    try {
      const answer = await messagesApi(token, "/" + code + "?after=" + last.current, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (answer.friend) setFriend(answer.friend);
      setLoadError(false);
      setLoaded(true);
      loadedRef.current = true;
      const fresh = Array.isArray(answer.messages) ? answer.messages.filter((m) => typeof m?.id === "number" && m.id > last.current) : [];
      last.current = Math.max(last.current, Number(answer.last) || 0);
      if (fresh.length) {
        setMessages((old) => {
          const seen = new Set(old.map((m) => m.id));
          return [...old, ...fresh.filter((m) => !seen.has(m.id))];
        });
        markRead(fresh);
      }
    } catch (problem) {
      if (controller.signal.aborted) return;
      if (!handleProblem(problem) && !loadedRef.current) setLoadError(true);
    } finally {
      if (loading.current === controller) loading.current = null;
    }
  }, [code, handleProblem, markRead, token]);

  // Opening a thread moves focus to its name, so a screen reader hears where it is.
  useEffect(() => { headingRef.current?.focus(); }, []);
  // An opened Report or Remove panel is brought into view inside the thread (which scrolls as one box then).
  useEffect(() => { if (panel) panelRef.current?.scrollIntoView?.({ block: "nearest" }); }, [panel]);
  // A refusal or a "words were hidden" note sits just above the composer and can push it below the thread box on a
  // short screen (a phone with the keyboard open). Bring the composer back into view, the note above it.
  useEffect(() => { if (alert || status) composeRef.current?.scrollIntoView?.({ block: "nearest" }); }, [alert, status]);

  useEffect(() => {
    mounted.current = true;
    load();
    const whenVisible = () => { if (!document.hidden) load(); };
    window.addEventListener("focus", whenVisible);
    document.addEventListener("visibilitychange", whenVisible);
    const timer = window.setInterval(whenVisible, THREAD_POLL_MS);
    return () => {
      mounted.current = false;
      loading.current?.abort();
      loading.current = null;
      window.removeEventListener("focus", whenVisible);
      document.removeEventListener("visibilitychange", whenVisible);
      window.clearInterval(timer);
    };
  }, [load]);

  // A message the tab received while hidden is marked read once it is visible again.
  useEffect(() => {
    const onVisible = () => { if (!document.hidden) markRead(messages); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [markRead, messages]);

  // Keep the newest message in view unless the person scrolled up to read.
  useEffect(() => {
    const log = logRef.current;
    if (log && atBottom.current) log.scrollTop = log.scrollHeight;
  }, [messages]);

  const append = (message) => {
    if (!message || typeof message.id !== "number") return;
    last.current = Math.max(last.current, message.id);
    readUpTo.current = Math.max(readUpTo.current, message.id); // my own message is never unread for me
    atBottom.current = true;
    setMessages((old) => (old.some((m) => m.id === message.id) ? old : [...old, message]));
  };

  const sendProblem = (problem) => {
    if (handleProblem(problem)) return;
    const error = problem?.code;
    if (error === "contact_details") setAlert("That message looks like it has contact details, a link or an account on another app, so it wasn’t sent. Take that out and try again.");
    else if (error === "language") setAlert("That message has words we don’t allow, so it wasn’t sent.");
    else if (error === "too_long") setAlert("Messages can be up to 300 characters.");
    else if (error === "empty_message") setAlert("");
    else if (error === "slow_down" || error === "rate_limited") setAlert("You’re sending messages quickly. Wait a moment and try again.");
    else if (error === "friend_messages_off") { setFriend((f) => (f ? { ...f, canMessage: false } : f)); setAlert(`${name} has friend messages turned off right now.`); onChanged(); }
    else if (error === "messages_full") setAlert("Messages are full right now. Please try again later.");
    else setAlert("Messages couldn’t connect. Check your connection and try again.");
  };

  async function send(event) {
    event.preventDefault();
    const text = draft;
    if (sending || !text.trim()) return;
    if (!attempt.current || attempt.current.text !== text) attempt.current = { text, id: newClientId() };
    setSending(true);
    setAlert("");
    setStatus("");
    try {
      const answer = await messagesApi(token, "/" + code, { method: "POST", body: { text, clientId: attempt.current.id } });
      if (!mounted.current) return;
      attempt.current = null;
      append(answer.message);
      setDraft((current) => (current === text ? "" : current));
      setStatus(answer.masked ? "Some words were hidden." : "");
      onChanged();
    } catch (problem) {
      if (mounted.current) sendProblem(problem);
    } finally {
      if (mounted.current) setSending(false);
    }
  }

  async function invite() {
    if (sending) return;
    setSending(true);
    setAlert("");
    setInviteNote("");
    try {
      const answer = await messagesApi(token, "/" + code + "/invite", { method: "POST", body: {} });
      if (!mounted.current) return;
      append(answer.message);
      onChanged();
      if (answer.roomCode) onNavigate("/join/" + encodeURIComponent(answer.roomCode));
    } catch (problem) {
      if (!mounted.current) return;
      if (problem?.status === 429 && problem.code === "slow_down") setInviteNote(`You invited ${name} a moment ago.`);
      else sendProblem(problem);
    } finally {
      if (mounted.current) setSending(false);
    }
  }

  async function report(event) {
    event.preventDefault();
    if (reportState === "busy") return;
    setReportState("busy");
    try {
      await messagesApi(token, "/" + code + "/report", { method: "POST", body: { reason: reason.trim().slice(0, 300) } });
      if (mounted.current) { setReportState("done"); setReason(""); }
    } catch (problem) {
      if (!mounted.current) return;
      if (problem?.status === 429) setReportState("again");
      else { setReportState(""); if (!handleProblem(problem)) setAlert("Messages couldn’t connect. Check your connection and try again."); }
    }
  }

  async function removeFriend() {
    if (removing) return;
    setRemoving(true);
    try {
      await friendsApi(token, "/contact/" + encodeURIComponent(code), { method: "DELETE" });
      if (mounted.current) onLeave("Friend removed.");
    } catch (problem) {
      if (!mounted.current) return;
      setRemoving(false);
      if (!handleProblem(problem)) setAlert(problem instanceof TypeError ? "Messages couldn’t connect. Check your connection and try again." : problem.message);
    }
  }

  const canMessage = friend ? friend.canMessage !== false : true;
  const roomCode = friend?.roomCode || summary?.roomCode || "";
  const room = roomCode ? "/join/" + encodeURIComponent(roomCode) : "";
  const left = TEXT_LIMIT - draft.length;
  let previousDay = "";

  return <section className="messages-thread" aria-label={"Messages with " + name} data-panel={panel || undefined}>
    <header className="messages-thread-head">
      <div className="messages-thread-title">
        <button type="button" className="friends-quiet messages-back" aria-label="Back to all messages" onClick={onBack}><span aria-hidden="true">←</span> Messages</button>
        <div className="messages-thread-name">
          <h2 ref={headingRef} tabIndex={-1}>{name}</h2>
        </div>
      </div>
      {friend?.handles ? <SocialHandles handles={friend.handles} /> : null}
      <div className="friends-actions messages-thread-actions">
        <button type="button" className="friends-secondary" disabled={!canMessage || sending || !loaded} onClick={invite}>Invite to draw</button>
        <button type="button" className="friends-quiet" aria-expanded={panel === "report"} onClick={() => { setPanel(panel === "report" ? null : "report"); setReportState(""); }}>Report</button>
        <button type="button" className="friends-quiet" aria-expanded={panel === "remove"} onClick={() => setPanel(panel === "remove" ? null : "remove")}>Remove</button>
      </div>
      {inviteNote ? <p className="messages-note" role="status">{inviteNote} {room ? <PageLink className="friends-text-link" href={room} onNavigate={onNavigate}>Open the room</PageLink> : null}</p> : null}
    </header>

    <div className="messages-log" role="log" aria-live="polite" aria-label={"Conversation with " + name} ref={logRef}
      onScroll={(event) => { const el = event.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48; }}>
      {!loaded && !loadError ? <p className="messages-empty" role="status">Opening your messages…</p> : null}
      {loadError ? <div className="friends-error" role="alert">
        <p>Messages couldn’t connect. Check your connection and try again.</p>
        <button type="button" className="friends-secondary" onClick={() => load()}>Try again</button>
      </div> : null}
      {loaded && !messages.length ? <p className="messages-empty">No messages yet. Say hi, or invite {name} to draw.</p> : null}
      {messages.map((message) => {
        const day = dayLabel(message.ts);
        const separator = day !== previousDay ? <p className="messages-day" key={"d" + message.id}><span>{day}</span></p> : null;
        previousDay = day;
        return [separator, <div key={message.id} className={"messages-bubble-row" + (message.mine ? " is-mine" : "")}>
          {message.kind === "invite"
            ? <InviteCard message={message} name={name} roomCode={roomCode} onNavigate={onNavigate} />
            : <p className="messages-bubble">{message.text}</p>}
          <span className="messages-time">{timeLabel(message.ts)}</span>
        </div>];
      })}
    </div>

    {panel === "report" ? <div className="messages-panel" role="group" aria-labelledby="messages-report-title" ref={panelRef}>
      <h3 id="messages-report-title">Report this conversation</h3>
      {reportState === "done" ? <>
        <p role="status">Thanks. A moderator will take a look. If you feel unsafe, tell a grown-up you trust.</p>
        <div className="friends-actions">
          <button type="button" className="friends-secondary" onClick={() => setPanel("remove")}>Remove {name}</button>
          <button type="button" className="friends-quiet" onClick={() => setPanel(null)}>Close</button>
        </div>
      </> : reportState === "again" ? <>
        <p role="status">You already reported this conversation a moment ago. A moderator will take a look.</p>
        <div className="friends-actions"><button type="button" className="friends-quiet" onClick={() => setPanel(null)}>Close</button></div>
      </> : <form onSubmit={report}>
        <label htmlFor="messages-report-reason">A moderator will be able to read this conversation with {name} (up to the last 100 messages). What’s wrong? (optional)</label>
        <textarea id="messages-report-reason" maxLength={300} rows={3} placeholder="Tell us what happened" value={reason} onChange={(event) => setReason(event.target.value)} />
        <div className="friends-actions">
          <button type="submit" className="friends-primary" disabled={reportState === "busy"}>Send report</button>
          <button type="button" className="friends-quiet" onClick={() => setPanel(null)}>Cancel</button>
        </div>
      </form>}
    </div> : null}

    {panel === "remove" ? <div className="messages-panel" role="group" aria-label={"Remove " + name} ref={panelRef}>
      <p>Remove {name}? You won’t be friends any more, and this conversation is deleted for both of you.</p>
      <div className="friends-actions">
        <button type="button" className="friends-quiet" disabled={removing} onClick={removeFriend}>Remove friend</button>
        <button type="button" className="friends-secondary" disabled={removing} onClick={() => setPanel(null)}>Keep friend</button>
      </div>
    </div> : null}

    {alert ? <p className="messages-alert" role="alert">{alert}</p> : null}
    {status ? <p className="messages-status" role="status">{status}</p> : null}

    {/* The composer is put away while the Report or Remove panel is open, so the conversation keeps its room. */}
    {panel ? null : canMessage ? <form className="messages-compose" onSubmit={send} ref={composeRef}>
      <div className="friends-input-action">
        <input type="text" value={draft} maxLength={TEXT_LIMIT} enterKeyHint="send" autoComplete="off" aria-label={"Message " + name}
          aria-describedby="messages-compose-hint" onChange={(event) => setDraft(event.target.value)} disabled={!loaded} />
        <button type="submit" className="friends-primary" disabled={sending || !draft.trim() || !loaded}>{sending ? "Sending…" : "Send"}</button>
      </div>
      <p id="messages-compose-hint" className="messages-hint">
        No phone numbers, emails, links or usernames.{left <= 40 ? <span className="messages-left"> {left} left</span> : null}
      </p>
    </form> : <p className="messages-compose messages-closed">{name} has friend messages turned off right now.</p>}
  </section>;
}

function Inbox({ token, onNavigate, onThreadView, listNonce }) {
  const [list, setList] = useState(null);
  const [fatal, setFatal] = useState("");
  const [connectError, setConnectError] = useState(false);
  const [notice, setNotice] = useState("");
  const [openCode, setOpenCode] = useState(threadCodeFromHistory);
  const [confirmOff, setConfirmOff] = useState(false);
  const [prefsBusy, setPrefsBusy] = useState(false);
  const [prefsError, setPrefsError] = useState("");
  const pushed = useRef(false); // true only when this page instance pushed the open thread's history entry
  const instance = useRef(newClientId());
  const reading = useRef(null);
  const listRef = useRef(null);

  const refresh = useCallback(async () => {
    if (fatal) return;
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    try {
      const answer = await messagesApi(token, "", { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!Array.isArray(answer.threads)) throw new TypeError("bad list");
      setList(answer);
      setConnectError(false);
      publishUnread(token, { enabled: true, off: answer.off === true, count: answer.unread });
    } catch (problem) {
      if (controller.signal.aborted) return;
      const kind = fatalKind(problem) || (problem?.status === 404 ? "disabled" : "");
      if (kind) setFatal(kind);
      else setConnectError(true);
    } finally {
      if (reading.current === controller) reading.current = null;
    }
  }, [fatal, token]);

  useEffect(() => {
    refresh();
    const whenVisible = () => { if (!document.hidden) refresh(); };
    window.addEventListener("focus", whenVisible);
    const timer = window.setInterval(whenVisible, LIST_POLL_MS);
    return () => {
      reading.current?.abort();
      reading.current = null;
      window.removeEventListener("focus", whenVisible);
      window.clearInterval(timer);
    };
  }, [refresh]);

  // The browser's Back and Forward buttons move between the list and a thread.
  useEffect(() => {
    const onPop = () => {
      const code = threadCodeFromHistory();
      pushed.current = Boolean(code) && window.history.state?.by === instance.current;
      setOpenCode(code);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // The site navigation's own Messages link on this page pushes a plain /messages entry without a popstate:
  // show the list, as a fresh visit would.
  const seenNonce = useRef(listNonce);
  useEffect(() => {
    if (seenNonce.current === listNonce) return;
    seenNonce.current = listNonce;
    pushed.current = false;
    setOpenCode(threadCodeFromHistory());
  }, [listNonce]);

  const open = useCallback((code) => {
    setNotice("");
    if (threadCodeFromHistory()) {
      // Switching friends while a thread is open (the desktop list) keeps one thread entry.
      window.history.replaceState({ ...(window.history.state || {}), thread: code }, "", "/messages");
    } else {
      window.history.pushState({ thread: code, by: instance.current }, "", "/messages");
      pushed.current = true;
    }
    setOpenCode(code);
  }, []);

  // "← Messages": back to the list, never off this page.
  const back = useCallback(() => {
    const state = window.history.state || {};
    // Go Back only from the very thread entry this page pushed; anything else (a thread opened by a
    // reload, or a later entry the site navigation pushed) is replaced by the list instead.
    if (pushed.current && state.by === instance.current && FRIEND_CODE.test(state.thread || "")) {
      pushed.current = false;
      window.history.back();
      return;
    }
    window.history.replaceState({}, "", "/messages");
    setOpenCode("");
    window.requestAnimationFrame(() => listRef.current?.querySelector(".messages-row")?.focus());
  }, []);

  const leave = useCallback((message) => {
    back();
    setNotice(message || "");
    refresh();
  }, [back, refresh]);

  const onRead = useCallback((code, total) => {
    if (typeof total === "number") publishUnread(token, { enabled: true, off: false, count: total });
    setList((old) => (old ? {
      ...old,
      unread: typeof total === "number" ? total : old.unread,
      threads: old.threads.map((t) => (t.code === code ? { ...t, unread: 0 } : t)),
    } : old));
  }, [token]);

  async function setMessagesOff(messagesOff) {
    if (prefsBusy) return;
    setPrefsBusy(true);
    setPrefsError("");
    try {
      await friendsApi(token, "/prefs", { method: "POST", body: { messagesOff } });
      setConfirmOff(false);
      if (messagesOff && openCode) back();
      await refresh();
    } catch (problem) {
      const kind = fatalKind(problem);
      if (kind) setFatal(kind);
      else setPrefsError(problem instanceof TypeError ? "Messages couldn’t connect. Check your connection and try again." : problem.message);
    } finally {
      setPrefsBusy(false);
    }
  }

  // The page leaves the site footer out while a thread is on screen, so the composer stays at the bottom.
  const threadVisible = Boolean(openCode) && !fatal && Boolean(list?.self) && !list?.off;
  useEffect(() => { onThreadView(threadVisible); }, [onThreadView, threadVisible]);
  useEffect(() => () => onThreadView(false), [onThreadView]);

  if (fatal) return <FatalState kind={fatal} onNavigate={onNavigate} />;
  if (!list) return connectError
    ? <FatalState kind="network" onRetry={() => { setConnectError(false); refresh(); }} onNavigate={onNavigate} />
    : <p className="messages-state" role="status">Opening your messages…</p>;

  const prefsAlert = prefsError ? <p className="messages-alert" role="alert">{prefsError}</p> : null;
  if (!list.self) return <section className="friends-account-invite messages-state" aria-labelledby="messages-setup-title">
    <h2 id="messages-setup-title">Set up Friends first</h2>
    <p>Messages are only for friends who have accepted each other. Pick a nickname and get your friend code to start.</p>
    <PageLink className="friends-primary" href="/friends" onNavigate={onNavigate}>Set up Friends</PageLink>
  </section>;
  if (list.off) return <section className="friends-account-invite messages-state" aria-labelledby="messages-off-title">
    <h2 id="messages-off-title">Friend messages are off</h2>
    <p>Nobody can message you and you can’t send messages. Your friends and shared rooms are still there.</p>
    {prefsAlert}
    <button type="button" className="friends-primary" disabled={prefsBusy} onClick={() => setMessagesOff(false)}>Turn messages on</button>
  </section>;

  const threads = list.threads;
  const current = openCode ? threads.find((t) => t.code === openCode) : null;
  const showThread = Boolean(openCode);
  return <>
    {notice ? <p className="friends-notice" role="status">{notice}</p> : null}
    {connectError ? <p className="messages-alert" role="alert">Messages couldn’t connect. Check your connection and try again.</p> : null}
    <div className="messages-layout" data-view={showThread ? "thread" : "list"}>
      <div className="messages-list-pane" ref={listRef}>
        <p className="messages-safety">Messages are just between you and a friend you accepted. Keep your address, school and phone number to yourself. If a message worries you, tap Report or tell a grown-up you trust.</p>
        {threads.length ? <ul className="messages-rows" aria-label="Friends">
          {threads.map((thread) => <ThreadRow key={thread.code} thread={thread} current={thread.code === openCode} onOpen={open} />)}
        </ul> : <section className="messages-state" aria-labelledby="messages-nofriends-title">
          <h2 id="messages-nofriends-title">No friends yet</h2>
          <p>When you and someone you know accept each other as friends, you can message them here.</p>
          <PageLink className="friends-primary" href="/friends" onNavigate={onNavigate}>Add a friend</PageLink>
        </section>}
        <div className="messages-switch">
          {confirmOff ? <>
            <p>Turn off friend messages? Nobody will be able to message you, and you won’t be able to send messages. You can turn them back on here.</p>
            <div className="friends-actions">
              <button type="button" className="friends-primary" disabled={prefsBusy} onClick={() => setMessagesOff(true)}>Turn off</button>
              <button type="button" className="friends-secondary" disabled={prefsBusy} onClick={() => setConfirmOff(false)}>Keep on</button>
            </div>
          </> : <p>Friend messages are on for this account. <button type="button" className="friends-quiet" onClick={() => setConfirmOff(true)}>Turn off</button></p>}
          {prefsAlert}
        </div>
        <p className="messages-moderation">A filter checks every message, and it can miss things. Moderators can read a conversation only if one of you reports it or the filter flags a safety concern. Drawesome staff and paint bots never send messages here.</p>
      </div>
      <div className="messages-thread-pane">
        {showThread
          ? <Thread key={openCode} token={token} code={openCode} summary={current} onBack={back} onLeave={leave} onChanged={refresh}
              onRead={onRead} onFatal={setFatal} onNavigate={onNavigate} />
          : threads.length ? <p className="messages-pick">Pick a friend to see your messages.</p> : null}
      </div>
    </div>
  </>;
}

export default function MessagesPage({ onNavigate }) {
  // Before any request: an ad script already in this document means reload once.
  const [reloading] = useState(reloadIfAdScriptLoaded);
  const [session, setSession] = useState(undefined);
  const [threadOpen, setThreadOpen] = useState(false);
  const [listNonce, setListNonce] = useState(0);
  const navigate = useCallback((nextPath, state) => {
    onNavigate(nextPath, state);
    if (nextPath === "/messages") setListNonce((n) => n + 1);
  }, [onNavigate]);

  useEffect(() => {
    if (!isCloudConfigured || reloading) return undefined;
    let active = true;
    let changed = false;
    const unsubscribe = onAuthStateChange((value) => { changed = true; if (active) setSession(value); });
    getSession().then((value) => { if (active && !changed) setSession(value); });
    return () => { active = false; unsubscribe(); };
  }, [reloading]);

  if (reloading) return <main className="route-status" role="status" aria-live="polite"><h1>Opening your messages…</h1></main>;

  const token = session?.access_token || "";
  return <div className="site-page discovery-page friends-page messages-page" data-thread={threadOpen && token ? "open" : undefined}>
    <SiteNav onNavigate={navigate} current="/messages" />
    <main className="friends-main messages-main" id="main-content">
      <header className="friends-heading messages-heading"><h1>Messages</h1></header>
      {!isCloudConfigured ? <section className="friends-account-invite messages-state">
        <p>Messages need an account, and accounts aren’t available on this server.</p>
        <PageLink className="friends-primary" href="/" onNavigate={onNavigate}>Back to Drawesome</PageLink>
      </section>
        : session === undefined ? <p className="messages-state" role="status">Checking your account…</p>
          : token ? <Inbox key={token} token={token} onNavigate={navigate} onThreadView={setThreadOpen} listNonce={listNonce} />
            : <section className="friends-account-invite messages-state">
              <p>Sign in to read messages from friends you have accepted.</p>
              <PageLink className="friends-primary" href={SIGN_IN} onNavigate={onNavigate}>Sign in</PageLink>
            </section>}
    </main>
    {threadOpen && token ? null : <SiteFooter onNavigate={navigate} />}
  </div>;
}
