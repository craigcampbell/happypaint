import { useCallback, useEffect, useRef, useState } from "react";
import "./AdminEmail.css";

// The "Email" page of /admin (docs/specs/email.md 5): whether email is on and why not, today's and this
// month's sends against the Resend limits, counts by kind, failures, the recent sends with their delivery
// status, a test send, and a composer that writes to ONE person (no bulk sends: those need an unsubscribe
// flow first). Everything comes from /api/admin/email; nothing is kept in browser storage.
const ENDPOINT = "/api/admin/email";
const POLL_MS = 20_000;
const SUBJECT_MAX = 150;
const BODY_MAX = 5000;

const REASONS = {
  switched_off: "Email is off. To switch it on, follow docs/EMAIL_SETUP.md: set EMAIL_ENABLED=true and RESEND_API_KEY in the server's .env, then restart the app.",
  missing_key: "EMAIL_ENABLED is on, but RESEND_API_KEY is missing, so nothing is sent.",
  bad_key: "RESEND_API_KEY does not look right (it has spaces or is too short), so nothing is sent.",
  bad_from: "EMAIL_FROM is not a valid sender at drawesome.art (or a domain in EMAIL_SENDER_DOMAINS), so nothing is sent.",
  bad_from_admin: "EMAIL_FROM_ADMIN is not a valid sender at drawesome.art (or a domain in EMAIL_SENDER_DOMAINS), so nothing is sent.",
  log_unreadable: "The email log in DATA_DIR/email/ cannot be read, so sending is stopped (the counts could be wrong) and account deletions wait too (they answer email_erasure_failed until it is fixed). Fix or remove DATA_DIR/email/log.json and restart: docs/EMAIL_SETUP.md, \"If the email log cannot be read\".",
};
const BLOCKS = {
  daily_limit: "the daily limit is reached",
  monthly_limit: "the monthly limit is reached",
  resend_daily_quota: "Resend refused a send for its daily quota",
  resend_monthly_quota: "Resend refused a send for its monthly quota",
  log_unreadable: "the email log cannot be read",
};
const KIND_LABEL = { welcome: "Welcome", admin: "From you", test: "Test" };
const ERRORS = {
  invalid_subject: `Write a subject (up to ${SUBJECT_MAX} characters).`,
  invalid_body: `Write a message (up to ${BODY_MAX.toLocaleString("en-US")} characters).`,
  invalid_to: "That email address does not look right.",
  unknown_account: "That account is no longer in the list. Search again.",
  email_disabled: "Email is off, so nothing was sent.",
  over_limit: "Not sent: the sending limit is reached.",
  rate_limited: "Not sent: too many emails from /admin in the last hour. Try again later.",
  rate_limited_recipient: "Not sent: this person already got three emails from /admin today.",
  no_test_address: "There is no address to send the test to. Type one, or set CONTACT_EMAIL.",
  in_progress: "That email is already being sent.",
  send_failed: "Resend did not accept the email. You can try again.",
  too_many_attempts: "Not sent after three tries. Check the address, then start again.",
  confirm_required: "Confirm the send first.",
  request_changed: "Not sent: this is a different email from the one you tried before (the address may have changed). Check the preview, then press Send again to send it as a new email.",
};

const count = (n) => Math.max(0, Math.round(Number(n) || 0)).toLocaleString("en-US");
const when = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const monthName = (key) => {
  const at = Date.parse(`${key}-01T00:00:00Z`);
  return Number.isFinite(at) ? new Date(at).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }) : key;
};

function requestId() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  window.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function Meter({ label, used, limits, resetsAt }) {
  const limit = Math.max(1, Number(limits?.limit) || 1);
  const pct = Math.min(100, (used / limit) * 100);
  const tone = used >= limits.stop ? "is-bad" : used >= limits.adminStop || pct >= 80 ? "is-warn" : "is-ok";
  return (
    <div className="admin-email-meter">
      <div className="admin-email-meter-top">
        <span>{label}</span>
        <strong>{count(used)} <small>of {count(limit)}</small></strong>
      </div>
      <div className="admin-email-bar" role="meter" aria-label={`${label}: ${count(used)} of ${count(limit)} emails`} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.min(used, limit)}>
        <div className={`admin-email-bar-fill ${tone}`} style={{ width: `${pct}%` }} />
        <div className="admin-email-bar-mark" style={{ left: `${(limits.adminStop / limit) * 100}%` }} title={`Admin and test emails pause at ${count(limits.adminStop)}`} />
        <div className="admin-email-bar-mark is-hard" style={{ left: `${(limits.stop / limit) * 100}%` }} title={`Welcome emails stop at ${count(limits.stop)}`} />
      </div>
      <p className="admin-email-meter-sub">
        {count(Math.max(0, limit - used))} left · yours pause at {count(limits.adminStop)}, welcome emails stop at {count(limits.stop)} · resets {resetsAt}
      </p>
    </div>
  );
}

function StatusChip({ row }) {
  if (row.status === "failed" && row.uncertain) {
    return <span className="admin-email-chip is-failed" title="No clear answer from Resend: it may have gone out, so it counts toward the limits until a retry settles it.">Unclear{row.error ? `: ${row.error}` : ""}</span>;
  }
  if (row.status === "failed") return <span className="admin-email-chip is-failed" title={row.message || ""}>Failed{row.error ? `: ${row.error}` : ""}</span>;
  if (row.lastEvent) return <span className={`admin-email-chip is-event is-${row.lastEvent}`}>{row.lastEvent.replace(/_/g, " ")}</span>;
  return <span className="admin-email-chip is-sent">Sent</span>;
}

export default function AdminEmail({ adminKey, onUnauthorized }) {
  const [status, setStatus] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkNote, setCheckNote] = useState("");
  const mounted = useRef(true);
  const newest = useRef(0);

  const call = useCallback(async (path, { method = "GET", body } = {}) => {
    const response = await fetch(path, {
      method,
      cache: "no-store",
      redirect: "error",
      headers: { "x-admin-key": adminKey, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (response.status === 401) {
      onUnauthorized();
      throw new Error("unauthorized");
    }
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, data };
  }, [adminKey, onUnauthorized]);

  const load = useCallback(async () => {
    newest.current += 1;
    const mine = newest.current;
    try {
      const { ok, data } = await call(ENDPOINT);
      if (!ok || !data || typeof data.limits !== "object") throw new Error("bad answer");
      if (mounted.current && mine === newest.current) {
        setStatus(data);
        setLoadFailed(false);
      }
    } catch {
      if (mounted.current && mine === newest.current) setLoadFailed(true);
    }
  }, [call]);

  useEffect(() => {
    mounted.current = true;
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      mounted.current = false;
      clearInterval(timer);
    };
  }, [load]);

  const checkDelivery = async () => {
    if (checking) return;
    setChecking(true);
    setCheckNote("");
    try {
      const { ok, data } = await call(`${ENDPOINT}/refresh-status`, { method: "POST" });
      if (ok && data.status) setStatus(data.status);
      if (!ok) setCheckNote(data.error === "rate_limited" ? "Checked a moment ago. Try again in a minute." : "Could not check right now.");
      else if (data.restricted) setCheckNote("Your Resend key is sending-only (the safer choice), so it cannot read delivery status. See each email in the Resend dashboard under Emails.");
      else setCheckNote(data.checked ? `Checked ${data.checked} email${data.checked === 1 ? "" : "s"}.` : "Everything shown was checked in the last five minutes.");
    } catch {
      setCheckNote("Could not check right now.");
    } finally {
      if (mounted.current) setChecking(false);
    }
  };

  if (!status) {
    return (
      <section className="admin-section admin-email" aria-labelledby="admin-email-title">
        <h2 id="admin-email-title">Email</h2>
        {loadFailed ? <p className="admin-error" role="alert">Could not load the email status. It tries again every 20 seconds.</p> : <p className="admin-empty" role="status">Loading email status…</p>}
      </section>
    );
  }

  const { limits, today, month } = status;
  const on = status.enabled;
  const blockedAdmin = status.blocked?.admin && on ? BLOCKS[status.blocked.admin] : null;
  const blockedWelcome = status.blocked?.welcome && on ? BLOCKS[status.blocked.welcome] : null;
  // Sent, plus sends with no clear answer (they may have gone out), plus sends on the wire.
  const usedToday = (today.used ?? today.sent) + (today.pending || 0);
  const usedMonth = (month.used ?? month.sent) + (month.pending || 0);
  return (
    <section className="admin-section admin-email" aria-labelledby="admin-email-title">
      <header className="admin-email-head">
        <h2 id="admin-email-title">
          Email <span className={`admin-email-pill ${on ? "is-on" : "is-off"}`}>{on ? "On" : "Off"}</span>
        </h2>
        <button type="button" onClick={load}>Refresh</button>
      </header>
      {loadFailed && <p className="admin-error" role="alert">The last refresh failed; showing the previous numbers.</p>}

      <div className={`admin-email-state ${on ? "is-on" : "is-off"}`}>
        {on ? (
          <>
            <p>Sending through Resend.</p>
            <ul className="admin-email-senders">
              <li>Welcome emails come from <strong>{status.senders?.welcome || status.from}</strong>.</li>
              <li>Emails you send here and test emails come from <strong>{status.senders?.admin || status.fromAdmin || status.from}</strong>.</li>
            </ul>
            <p>Replies go to <strong>{status.replyTo || "nobody yet"}</strong>{status.replyTo ? "" : " (set EMAIL_REPLY_TO or CONTACT_EMAIL)"}.</p>
            <p>
              Welcome emails: {status.welcome?.on
                ? <>on for accounts created since {status.welcome.since ? dateOnly.format(new Date(status.welcome.since)) : "now"}, within {status.welcome.windowHours} hours of sign-up, once each.</>
                : "off, because accounts (PocketBase) are not configured on this server."}
            </p>
          </>
        ) : (
          <p>{REASONS[status.reason] || `Email is off (${status.reason}).`}</p>
        )}
        {status.replyToIgnored && <p className="admin-email-warn">The reply-to address in the settings is not a valid email, so replies have nowhere to go.</p>}
      </div>

      {(blockedAdmin || blockedWelcome) && (
        <p className="admin-email-banner" role="status">
          {blockedWelcome
            ? `All sending is stopped: ${blockedWelcome}. It starts again when the ${status.blocked.welcome.includes("monthly") ? "month" : "day"} resets (UTC).`
            : `Your sends and tests are paused: ${blockedAdmin}. Welcome emails still go out until the hard stop.`}
        </p>
      )}

      <div className="admin-email-meters">
        <Meter label="Today (UTC)" used={usedToday} limits={limits.daily} resetsAt="at midnight UTC" />
        <Meter label={`This month (${monthName(month.month)})`} used={usedMonth} limits={limits.monthly} resetsAt="on the 1st (UTC)" />
      </div>
      <p className="admin-email-note">
        Resend&apos;s free plan allows {count(limits.daily.limit)} a day and {count(limits.monthly.limit)} a month, counting every recipient and
        any mail sent outside this server. The last {limits.safetyPercent}% is kept free for that, and your own sends pause
        {" "}{limits.adminHeadroomPercent}% early so welcome emails keep going. Resend&apos;s dashboard is the final word.
      </p>

      <div className="admin-email-table-wrap">
        <table className="admin-email-table">
          <caption>By kind</caption>
          <thead><tr><th scope="col">Kind</th><th scope="col">Today</th><th scope="col">This month</th></tr></thead>
          <tbody>
            {["welcome", "admin", "test"].map((kind) => (
              <tr key={kind}><th scope="row">{KIND_LABEL[kind]}</th><td>{count(today[kind])}</td><td>{count(month[kind])}</td></tr>
            ))}
            <tr className={today.failed || month.failed ? "is-failed" : ""}><th scope="row">Failed</th><td>{count(today.failed)}</td><td>{count(month.failed)}</td></tr>
            <tr><th scope="row" title="Welcome emails held back by a limit">Welcome held back</th><td>{count(today.held)}</td><td>{count(month.held)}</td></tr>
            {(today.uncertain > 0 || month.uncertain > 0) && (
              <tr><th scope="row" title="Failed with no clear answer from Resend (a timeout or a server error): they may have gone out, so they count toward the limits">Unclear, counted</th><td>{count(today.uncertain)}</td><td>{count(month.uncertain)}</td></tr>
            )}
          </tbody>
        </table>
        <table className="admin-email-table">
          <caption>Past months</caption>
          <thead><tr><th scope="col">Month</th><th scope="col">Sent</th><th scope="col">Failed</th></tr></thead>
          <tbody>
            {status.months.slice().reverse().map((m) => (
              <tr key={m.month}><th scope="row">{monthName(m.month)}</th><td>{count(m.sent)}</td><td>{count(m.failed)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>

      <TestSend status={status} call={call} onSent={load} />
      <Composer status={status} call={call} onSent={load} />

      <div className="admin-email-recent">
        <div className="admin-email-subhead">
          <h3>Recent emails</h3>
          {on && status.recent.some((r) => r.resendId) && (
            <button type="button" onClick={checkDelivery} disabled={checking}>{checking ? "Checking…" : "Check delivery status"}</button>
          )}
        </div>
        {checkNote && <p className="admin-email-note" role="status">{checkNote}</p>}
        {status.statusAccess === "restricted" && !checkNote && (
          <p className="admin-email-note">Delivery status needs a full-access key; the sending-only key is the safer choice. Each email&apos;s status is in the Resend dashboard.</p>
        )}
        {status.failures.length > 0 && (
          <p className="admin-email-warn">{status.failures.length} recent failure{status.failures.length === 1 ? "" : "s"}. The newest: {status.failures[0].error || "unknown"}{status.failures[0].message ? ` (${status.failures[0].message.replace(/[.\s]+$/, "")})` : ""}.</p>
        )}
        {status.recent.length === 0 ? (
          <p className="admin-empty">No emails sent yet.</p>
        ) : (
          <ul className="admin-email-list">
            {status.recent.map((row) => (
              <li key={row.id}>
                <div className="admin-email-row-top">
                  <span className={`admin-email-kind is-${row.kind}`}>{KIND_LABEL[row.kind] || row.kind}</span>
                  <StatusChip row={row} />
                  <time dateTime={new Date(row.at).toISOString()}>{when.format(new Date(row.at))}</time>
                </div>
                <p className="admin-email-to">{row.name ? <>{row.name} · </> : null}{row.to}</p>
                <p className="admin-email-subject">{row.subject}</p>
              </li>
            ))}
          </ul>
        )}
        <p className="admin-email-note">
          Kept for {status.retention.sendsDays} days (at most {status.retention.sendsMax}). {count(status.accounts)} account{status.accounts === 1 ? "" : "s"} known for the composer.
          Deleting an account removes its rows here.
        </p>
      </div>
    </section>
  );
}

function TestSend({ status, call, onSent }) {
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  // One request id per address until its test is sent: trying again after a lost answer, even after typing
  // something else in between, can never send a second test, and a new address is always a new email.
  const pending = useRef(new Map());
  const send = async () => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    const target = to.trim();
    const slot = target.toLowerCase();
    if (!pending.current.has(slot)) pending.current.set(slot, requestId());
    try {
      const { ok, data } = await call(`${ENDPOINT}/test`, { method: "POST", body: { requestId: pending.current.get(slot), ...(target ? { to: target } : {}) } });
      if (ok) {
        setNote({ ok: true, text: `Test sent to ${data.send?.to}. Check that inbox (and its spam folder).` });
        pending.current.delete(slot);
      } else {
        // The same request id again is safe: the server never sends one twice.
        if (data.error === "request_changed") pending.current.delete(slot);
        setNote({ ok: false, text: `${ERRORS[data.error] || "Not sent."}${data.reason ? ` (${BLOCKS[data.reason] || data.reason})` : ""}` });
      }
      onSent();
    } catch {
      setNote({ ok: false, text: "Could not reach the server. Try again." });
    } finally {
      setBusy(false);
    }
  };
  const disabled = !status.enabled || Boolean(status.blocked?.admin);
  return (
    <div className="admin-email-box admin-email-test">
      <h3>Send a test email to me</h3>
      <p className="admin-email-note">
        Goes to {status.testAddress ? <strong>{status.testAddress}</strong> : "the address you type (CONTACT_EMAIL is not set)"}. Counts as one email.
      </p>
      <div className="admin-email-inline">
        <label>
          <span>Or send it to</span>
          <input type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="another address (optional)" autoComplete="off" />
        </label>
        <button type="button" className="admin-email-primary" onClick={send} disabled={busy || disabled}>{busy ? "Sending…" : "Send test email"}</button>
      </div>
      {note && <p className={note.ok ? "admin-email-ok" : "admin-email-warn"} role="status">{note.text}</p>}
    </div>
  );
}

function Composer({ status, call, onSent }) {
  const [mode, setMode] = useState("account");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState(null);
  const [account, setAccount] = useState(null);
  const [address, setAddress] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  // One request id per message (recipient, subject and words) until it is sent, so going back to editing and
  // sending the same message again after a lost answer can never send it twice; a changed message is new.
  const pendingIds = useRef(new Map());

  useEffect(() => {
    if (mode !== "account" || account) return undefined;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const { ok, data } = await call(`${ENDPOINT}/accounts?q=${encodeURIComponent(query.trim())}`);
        if (current) setResults({ q: query.trim(), accounts: ok && Array.isArray(data.accounts) ? data.accounts : [] });
      } catch {
        if (current) setResults({ q: query.trim(), accounts: [] });
      }
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [mode, query, account, call]);

  // Only answers for what is typed now: a list left over from an earlier search must never be clicked.
  const shown = results && results.q === query.trim() ? results.accounts : null;
  const recipient = mode === "account" ? (account ? { profileId: account.id } : null) : (address.trim() ? { to: address.trim() } : null);
  const edit = () => setPreview(null);
  const draftKey = () => JSON.stringify([recipient?.profileId || "", (recipient?.to || "").toLowerCase(), subject.trim(), body.replace(/\r\n?/g, "\n").trim()]);

  const showPreview = async () => {
    if (busy) return;
    setNote(null);
    if (!recipient) { setNote({ ok: false, text: mode === "account" ? "Pick an account first." : "Type an email address first." }); return; }
    setBusy(true);
    try {
      const { ok, data } = await call(`${ENDPOINT}/preview`, { method: "POST", body: { ...recipient, subject, body } });
      if (!ok) { setNote({ ok: false, text: ERRORS[data.error] || "Could not make the preview." }); return; }
      const key = draftKey();
      if (!pendingIds.current.has(key)) pendingIds.current.set(key, requestId());
      setPreview({ ...data, draftKey: key });
    } catch {
      setNote({ ok: false, text: "Could not reach the server. Try again." });
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    if (busy || !preview) return;
    setBusy(true);
    setNote(null);
    if (!pendingIds.current.has(preview.draftKey)) pendingIds.current.set(preview.draftKey, requestId());
    try {
      const { ok, data } = await call(`${ENDPOINT}/send`, { method: "POST", body: { ...recipient, subject, body, requestId: pendingIds.current.get(preview.draftKey), confirm: true } });
      if (ok) {
        setNote({ ok: true, text: `Sent to ${data.send?.to}.` });
        setPreview(null);
        setSubject("");
        setBody("");
        setAccount(null);
        setAddress("");
        pendingIds.current.delete(preview.draftKey);
      } else {
        setNote({ ok: false, text: `${ERRORS[data.error] || "Not sent."}${data.reason ? ` (${BLOCKS[data.reason] || data.reason})` : ""}` });
        if (data.error === "request_changed") {
          // The server sees a different email under this id (say the account's address changed): give the
          // message a new id and show the preview again, so the next Send is a new email to what is shown now.
          pendingIds.current.set(preview.draftKey, requestId());
          const fresh = await call(`${ENDPOINT}/preview`, { method: "POST", body: { ...recipient, subject, body } }).catch(() => null);
          if (fresh?.ok) setPreview({ ...fresh.data, draftKey: preview.draftKey });
          else setPreview(null);
        }
      }
      onSent();
    } catch {
      setNote({ ok: false, text: "Could not reach the server. Nothing was sent twice: pressing Send again is safe." });
    } finally {
      setBusy(false);
    }
  };

  const pick = (row) => {
    setAccount(row);
    if (!body.trim()) setBody(`Hi ${row.name || "there"},\n\n`);
  };
  const canSend = status.enabled && !status.blocked?.admin;

  return (
    <div className="admin-email-box admin-email-composer">
      <h3>Send an email to one person</h3>
      <p className="admin-email-note">One person at a time, written by you, in the Drawesome look. Logged here as &quot;From you&quot;. Up to three a day to the same address.</p>
      {!preview ? (
        <>
          <div className="admin-email-modes" role="group" aria-label="Who gets it">
            <button type="button" aria-pressed={mode === "account"} onClick={() => setMode("account")}>An account</button>
            <button type="button" aria-pressed={mode === "address"} onClick={() => setMode("address")}>An email address</button>
          </div>
          {mode === "account" ? (
            account ? (
              <p className="admin-email-picked">
                <span><strong>{account.name || "No name"}</strong> · {account.email}</span>
                <button type="button" onClick={() => setAccount(null)}>Change</button>
              </p>
            ) : (
              <div className="admin-email-search">
                <label>
                  <span>Find an account</span>
                  <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="name or email" autoComplete="off" />
                </label>
                {shown && shown.length === 0 && (
                  <p className="admin-email-note">{query.trim() ? "No account matches." : "No accounts yet: accounts appear here after they sign in while email is on."}</p>
                )}
                {shown && shown.length > 0 && (
                  <ul className="admin-email-results">
                    {shown.slice(0, 8).map((row) => (
                      <li key={row.id}>
                        <button type="button" onClick={() => pick(row)}>
                          <strong>{row.name || "No name"}</strong>
                          <span>{row.email}</span>
                          <small>{row.createdAt ? `joined ${dateOnly.format(new Date(row.createdAt))}` : ""}{row.welcomed === "sent" ? " · welcomed" : ""}</small>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )
          ) : (
            <label className="admin-email-field">
              <span>Email address</span>
              <input type="email" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="name@example.com" autoComplete="off" />
            </label>
          )}
          <label className="admin-email-field">
            <span>Subject</span>
            <input type="text" value={subject} maxLength={SUBJECT_MAX} onChange={(e) => setSubject(e.target.value)} placeholder="A quick note about your Drawesome room" />
          </label>
          <label className="admin-email-field">
            <span>Message <small>{body.length.toLocaleString("en-US")} / {BODY_MAX.toLocaleString("en-US")} · plain text, blank lines make paragraphs</small></span>
            <textarea rows={8} value={body} maxLength={BODY_MAX} onChange={(e) => setBody(e.target.value)} />
          </label>
          <div className="admin-email-actions">
            <button type="button" className="admin-email-primary" onClick={showPreview} disabled={busy}>{busy ? "Working…" : "Preview"}</button>
          </div>
        </>
      ) : (
        <div className="admin-email-preview">
          <dl>
            <div><dt>To</dt><dd>{preview.name ? `${preview.name} · ` : ""}{preview.to}</dd></div>
            <div><dt>Subject</dt><dd>{preview.subject}</dd></div>
          </dl>
          <iframe title="Email preview" sandbox="" srcDoc={preview.html} className="admin-email-frame" />
          <p className="admin-email-confirm">Send this email to <strong>{preview.to}</strong>? It cannot be taken back.</p>
          {!canSend && <p className="admin-email-warn">{status.enabled ? "Your sends are paused by the limit." : "Email is off, so it cannot be sent."}</p>}
          <div className="admin-email-actions">
            <button type="button" onClick={edit} disabled={busy}>Back to editing</button>
            <button type="button" className="admin-email-primary" onClick={send} disabled={busy || !canSend}>{busy ? "Sending…" : `Send to ${preview.to}`}</button>
          </div>
        </div>
      )}
      {note && <p className={note.ok ? "admin-email-ok" : "admin-email-warn"} role="status">{note.text}</p>}
    </div>
  );
}
