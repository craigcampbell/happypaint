// Automatic reports with budgets (chat spec D17): the friend-message gate's reports, moved here unchanged from
// server/messages.js so room chat can share them. One instance per caller: `label` names the source in each
// report's reason and in the log ("friend messages" for server/messages.js), and `fileArgs` builds the
// fileReport() argument from a resolved context (friend messages by default; room chat passes its own).
//
// A context (`ctx`) is what the caller resolved for one sender in one place:
//   { pid, key, mine, order, names, parties, contextLines(limit) }
// `key` is the place (a friend thread's code, a room), `pid` the sender's budget key, `order`/`names`/`parties`
// the members in a fixed order with `mine` the sender's index, and contextLines(limit) the newest stored lines.

const DAY = 86_400_000;
const HOUR = 3_600_000;
const DELETED = '[deleted account]';
// New automatic reports an hour, one budget per kind and two scopes. Each sender account has its own, so one
// person's many accounts cannot use up the room a real report needs; the site-wide one is a valve that keeps a
// flood from pushing people's own reports out of the moderators' queue. The kinds are separate, so ordinary
// flagged talk ("signals") never touches the room for a blocked word or an alert phrase. Adding lines to a report
// that is still open spends nothing. A report a budget holds back is not lost: it waits, with any refused
// message, and the thread's next message of any kind or the retry every few minutes files it.
export const AUTO_REPORT_CAPS = Object.freeze({
  blocked: Object.freeze({ sender: 4, site: 90 }),
  alert: Object.freeze({ sender: 4, site: 60 }),
  signals: Object.freeze({ sender: 4, site: 20 }),
});
// A second budget a strong report may use once its kind's usual one is full (gate round 3, SAFE2-10 and ORD2-22). The
// gate calls a report strong unless it came only from a known-ambiguous rule (everyday exaggeration, a bare disclosure,
// a death phrase games use too), so ordinary talk that trips those rules, however much of it, never delays a clear
// grooming, self-harm or contact report: not site-wide, and not for a child whose own everyday talk filed the first four.
export const STRONG_REPORT_RESERVE = Object.freeze({
  blocked: Object.freeze({ sender: 4, site: 40 }),
  alert: Object.freeze({ sender: 4, site: 40 }),
});
export const HELD_REPORT_RETRY_MS = 5 * 60_000;
const MAX_TRACKED = 5000; // per map: every stamp, held report and refused line here lives in memory only
const FIRST_LINES = 20; // lines in an automatic report's first snapshot
const MAX_LINES = 100; // lines an open automatic report can grow to
const REFUSED_KEPT = 3; // a sender's last refused messages in a thread, shown in the signals report

// A refusal by the AI check (server/chatCheck.js) shares the blocked kind with the word filter, but is no word list:
// its parts ("AI check: hate", "declined by the checking service") are named as they are.
const CHECK_PART = /^(AI check: |declined by the checking service)/;
const blockedReason = (parts) => {
  const words = parts.filter((p) => !CHECK_PART.test(p));
  const checks = parts.filter((p) => CHECK_PART.test(p));
  return [...(words.length ? [`blocked words: ${words.join(', ')}`] : []), ...(checks.length ? [checks.join(', ')] : [])].join('; ');
};
const reasonOf = (kind, parts) => (kind === 'blocked' ? blockedReason(parts)
  : kind === 'alert' ? `safety concern: ${parts.join('; ')}`
    : `repeated contact or concern signals (latest: ${parts.at(-1)})`);
const union = (a, b) => [...new Set([...a, ...b])];
// The fileReport() argument of a friend-message report: `lines` is the snapshot (stored lines and refused ones, in
// time order), `reason` the report's reason. The default fileArgs.
export const friendMessageFileArgs = (ctx, kind, parts, urgent, lines, reason) => ({ kind: 'dm', source: 'auto', urgent, reporterName: 'auto-mod', reason,
  chatContext: lines, dm: { reporter: null, about: ctx.mine, parties: ctx.parties.map((party) => ({ ...party })) } });

// The automatic reports of one registration. `ctx` is a resolved thread (resolve() in server/messages.js): the sender, the
// pair, both names and the stored conversation. Refused messages are never stored or delivered; the moderator's
// copy of a report is the only place they are kept, and the lines held here wait for that copy in memory.
export function createAutoReports({ now, fileReport, updateReport, warn, label = 'friend messages', fileArgs = friendMessageFileArgs }) {
  const last = new Map(); // `${kind}:${key}:${pid}` -> { ts, id, parts }: the report that sender last caused of that kind there
  const held = new Map(); // same key -> { ctx, kind, parts, urgent, lines, strong }: a report a budget held back
  const refused = new Map(); // `${key}:${pid}` -> [{ text, ts }]: that sender's last refused messages in that thread
  const spent = new Map(); // budget key -> report times inside the last hour
  const keep = (map) => { if (map.size > MAX_TRACKED) map.delete(map.keys().next().value); };

  // Spends one report from the first of these scope sets with room in every scope; returns the full scope or null.
  function spend(t, scopes) {
    const windows = scopes.map(([key]) => (spent.get(key) || []).filter((ts) => t - ts < HOUR));
    const full = scopes.find(([, cap], i) => windows[i].length >= cap);
    scopes.forEach(([key], i) => {
      if (!full) windows[i].push(t);
      if (windows[i].length) spent.set(key, windows[i]); else spent.delete(key);
    });
    return full || null;
  }
  function takeBudget(kind, pid, strong) {
    const t = now();
    const caps = AUTO_REPORT_CAPS[kind];
    let full = spend(t, [[`${kind}:site`, caps.site, 'site'], [`${kind}:${pid}`, caps.sender, 'sender']]);
    const reserve = strong ? STRONG_REPORT_RESERVE[kind] : null;
    if (full && reserve) {
      warn(kind, full[2], 'reserve');
      full = spend(t, [[`${kind}:reserve:site`, reserve.site, 'reserve site'], [`${kind}:reserve:${pid}`, reserve.sender, 'reserve sender']]);
    }
    if (spent.size > MAX_TRACKED) for (const [key, times] of spent) if (!times.some((ts) => t - ts < HOUR)) spent.delete(key);
    if (full) warn(kind, full[2], 'held');
    return !full;
  }
  const refusedLine = (ctx, text, ts = now()) => ({ name: ctx.names[ctx.mine], message: text, ts, by: ctx.mine, refused: true });
  // The stored conversation and the extra (refused) lines, in time order, the newest `limit`.
  const snapshot = (ctx, extra, limit = FIRST_LINES) => [...ctx.contextLines(limit), ...extra].sort((a, b) => a.ts - b.ts).slice(-limit).map((line) => ({ ...line }));

  function file(ctx, kind, parts, urgent, lines, strong = false) {
    const id = `${kind}:${ctx.key}:${ctx.pid}`;
    if (!takeBudget(kind, ctx.pid, strong)) {
      held.delete(id);
      held.set(id, { ctx, kind, parts, urgent, lines: lines.slice(-MAX_LINES), strong });
      if (held.size > MAX_TRACKED) {
        held.delete(held.keys().next().value);
        console.error(`[auto-reports] too many held automatic reports (${label}): the oldest was dropped`);
      }
      return 'held';
    }
    try {
      const report = fileReport(fileArgs(ctx, kind, parts, urgent, snapshot(ctx, lines), `auto: ${label}, ${reasonOf(kind, parts)}`));
      last.set(id, { ts: now(), id: report?.id ?? null, kind, parts });
      keep(last);
      return 'filed';
    } catch {
      console.error(`[auto-reports] an automatic report (${label}) could not be filed`);
      return 'failed';
    }
  }
  // A later blocked word, alert or signal from the same sender in the same thread the same day: the report that is still
  // open grows (its newer lines and its reason), so the moderator's copy shows the escalation. A closed one is not
  // reopened; the caller files a new report instead (an alert or a blocked word) or nothing (signals, one a day). A signals
  // report's reason names the latest signal.
  function extend(ctx, prev, parts, lines) {
    if (!updateReport || !prev.id) return false;
    const grown = prev.kind === 'signals' ? [...prev.parts.filter((part) => !parts.includes(part)), ...parts] : union(prev.parts, parts);
    const done = updateReport(prev.id, (report) => {
      const context = Array.isArray(report.chatContext) ? report.chatContext : [];
      const seen = new Set(context.map((c) => `${c.ts}|${c.by}|${c.message}`));
      const after = context.at(-1)?.ts ?? 0;
      const newer = snapshot(ctx, lines, MAX_LINES).filter((c) => c.ts >= after && !seen.has(`${c.ts}|${c.by}|${c.message}`));
      report.chatContext = [...context, ...newer].slice(-MAX_LINES);
      report.reason = `auto: ${label}, ${reasonOf(prev.kind, grown)}`.slice(0, 300);
      report.updatedTs = now();
    });
    if (done) prev.parts = grown;
    return Boolean(done);
  }

  return {
    refusedLine,
    // kind: 'blocked' | 'alert' | 'signals'; parts: the matched words (blocked), the alert classes (alert) or what
    // the latest signal was (signals); lines: refused messages to show after the stored conversation; strong: the gate's
    // word that this report may use the reserve (STRONG_REPORT_RESERVE).
    report(ctx, kind, parts, urgent, lines = [], strong = false) {
      const id = `${kind}:${ctx.key}:${ctx.pid}`;
      const pending = held.get(id);
      if (pending) {
        held.delete(id);
        return file(ctx, kind, union(pending.parts, parts), urgent || pending.urgent, [...pending.lines, ...lines], strong || pending.strong);
      }
      const prev = last.get(id);
      if (prev && now() - prev.ts < DAY) {
        if (!updateReport) return 'skipped';
        if (extend(ctx, prev, parts, lines)) return 'updated';
        if (kind === 'signals') return 'skipped'; // one signals report per sender, thread and day
      }
      return file(ctx, kind, parts, urgent, lines, strong);
    },
    // A refused message, kept (in memory, at most three a sender and thread, for a day) for the signals report.
    remember(ctx, text) {
      const id = `${ctx.key}:${ctx.pid}`;
      const t = now();
      const list = [...(refused.get(id) || []).filter((r) => t - r.ts < DAY), { text, ts: t }].slice(-REFUSED_KEPT);
      refused.delete(id);
      refused.set(id, list);
      keep(refused);
    },
    refusedLines(ctx) {
      const t = now();
      return (refused.get(`${ctx.key}:${ctx.pid}`) || []).filter((r) => t - r.ts < DAY).map((r) => refusedLine(ctx, r.text, r.ts));
    },
    // Held reports of one thread (its next message), or of every thread (the retry timer), oldest first.
    retry(key = null) {
      let filed = 0;
      for (const [id, pending] of [...held]) {
        if (key !== null && pending.ctx.key !== key) continue;
        held.delete(id);
        if (file(pending.ctx, pending.kind, pending.parts, pending.urgent, pending.lines, pending.strong) === 'filed') filed += 1;
      }
      return filed;
    },
    held: () => held.size,
    // An account is being deleted: drop its stamps and refused lines, and take its name and key out of any held
    // report (the report itself still files, like a filed report keeps its text: scrubMessageReports).
    forget(profileId) {
      const pid = String(profileId);
      for (const map of [last, refused]) for (const id of [...map.keys()]) if (id.endsWith(`:${pid}`)) map.delete(id);
      for (const id of [...spent.keys()]) if (id.endsWith(`:${pid}`)) spent.delete(id);
      for (const pending of held.values()) {
        const i = pending.ctx.order.indexOf(pid);
        if (i < 0) continue;
        pending.ctx.names[i] = DELETED;
        pending.ctx.parties[i] = { key: null, name: DELETED };
        for (const line of pending.lines) if (line.by === i) line.name = DELETED;
      }
    },
  };
}
