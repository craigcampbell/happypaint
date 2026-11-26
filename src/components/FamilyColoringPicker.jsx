import { useEffect, useRef, useState } from "react";
import { AI_COLORING_CONSENT_VERSION, AI_COLORING_CREDIT_CONSENT_VERSION, COLORING_DETAILS, COLORING_IDEAS, MAX_COLORING_PROMPT } from "../data/aiColoring";
import { holdMessage } from "../data/coloringCredits";
import ColoringBook from "./ColoringBook";
import "./family-coloring.css";

function validPage(page) {
  return typeof page?.id === "string" && /^ai_[a-z0-9]+$/i.test(page.id)
    && typeof page.image === "string" && page.image.startsWith("data:image/png;base64,");
}

function creditCount(n) {
  return n + (n === 1 ? " page credit" : " page credits");
}

// The GET payload as the picker keeps it. `next` is the funding the button
// spends: "pass", "credit" or null (with a `reason`). `credits` is null while
// page credits are off, and the picker then reads exactly as it did before them.
function readStatus(data) {
  const credits = data.credits && typeof data.credits === "object" ? {
    balance: Number.isFinite(data.credits.balance) ? data.credits.balance : 0, purchases: data.credits.purchases === true,
  } : null;
  let next = data.next === "pass" || data.next === "credit" ? data.next : null;
  if (data.next === undefined && data.remaining > 0 && data.attemptsRemaining !== 0) next = "pass";
  return {
    enabled: data.enabled, remaining: data.remaining, limit: data.limit, attemptsRemaining: data.attemptsRemaining,
    pass: data.pass === true, credits, next, reason: typeof data.reason === "string" ? data.reason : null,
    hold: data.hold && typeof data.hold === "object" ? data.hold : null,
  };
}

function problemMessage(code, stage, hold) {
  switch (code) {
    case "content_blocked":
      if (stage === "image") return "The picture didn’t pass the safety check. Try another scene.";
      if (stage === "prompt") return "That description didn’t pass the safety check. Try a family-friendly scene.";
      if (stage === "contact") return "Leave out phone numbers, emails, web addresses and long runs of numbers, then try again. Nothing was used.";
      return "This page didn’t pass the safety check. Try a different idea.";
    case "consent_required": return "The generator has changed. Reload the studio to review how it uses your description.";
    case "character_not_allowed": return "We can’t make pages of characters owned by other companies. Describe your own character instead, like a brave robot with a cape.";
    case "unusable_page": return "The picture didn’t have enough clear outlines to color. Try another description.";
    case "page_removed": return "A moderator removed this coloring page.";
    case "attempt_limit": return "This account has reached its generation attempt limit until next month.";
    case "invalid_recipe": return "Enter a description and choose a detail level.";
    case "monthly_limit": return "You’ve used this month’s pages. Your allowance renews next month.";
    case "rate_limited": return "Please wait a little before generating another page.";
    case "busy": return "A page is already being made. Check again in a moment.";
    case "server_busy": return "Lots of pages are being made right now. Try again in a minute.";
    case "storage_full": return "There’s no space for a new page right now. Try again later.";
    case "unavailable": return "The generator is currently unavailable. The coloring library is open.";
    case "no_credits": return "You’re out of page credits.";
    case "funding_changed": return "Your pages changed while you were typing. Check the line above and try again.";
    case "daily_ceiling": return "Page making is resting for today. Your credits are safe. Try again tomorrow.";
    case "daily_limit": return "You’ve made a lot of pages today. Try again tomorrow.";
    case "cooling_off": return holdMessage(hold || { kind: "cooling_off" });
    case "review_hold": return holdMessage({ kind: "review" });
    default: return "Your page couldn’t be loaded. Try again with this idea.";
  }
}

export default function FamilyColoringPicker({ roomCode, token, onApply, removedAiSheets, initialMakePage, children }) {
  const [availability, setAvailability] = useState(null);
  const [checkFailed, setCheckFailed] = useState(false);
  const [check, setCheck] = useState(0);
  const [source, setSource] = useState(initialMakePage ? "generate" : "library");
  const [prompt, setPrompt] = useState("");
  const [detail, setDetail] = useState(COLORING_DETAILS[0].id);
  const [preview, setPage] = useState(null);
  const removed = Boolean(preview && removedAiSheets?.has(preview.id));
  const page = removed ? null : preview;
  const [editing, setEditing] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [canCheckLatest, setCanCheckLatest] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [creditsLeft, setCreditsLeft] = useState(null);
  const idea = useRef(0);
  const generation = useRef(null);
  const generationNumber = useRef(0);
  const retryRequest = useRef(null);
  const url = `/api/rooms/${encodeURIComponent(roomCode)}/ai-coloring`;

  useEffect(() => {
    // Also discard a late HTTP result if its removal won the race over WS.
    if (!removed) return;
    setPage(null);
    setEditing(true);
    setCanCheckLatest(false);
    setProblem(problemMessage("page_removed"));
  }, [removed]);

  useEffect(() => {
    const controller = new AbortController();
    const version = generationNumber.current;
    setCheckFailed(false);
    fetch(url, {
      headers: { Authorization: "Bearer " + token }, cache: "no-store", signal: controller.signal,
    }).then(async response => {
      if ([401, 403, 404].includes(response.status)) return { enabled: false };
      if (!response.ok) throw new Error("check_failed");
      return response.json();
    }).then(data => {
      if (controller.signal.aborted || version !== generationNumber.current) return;
      setAvailability(readStatus(data));
      if (validPage(data.page)) {
        setProblem("");
        setCanCheckLatest(false);
        setCreditsLeft(null);
        setPage(data.page);
        setEditing(false);
      }
    }).catch(() => {
      if (!controller.signal.aborted && version === generationNumber.current) setCheckFailed(true);
    });
    return () => controller.abort();
  }, [url, token, check]);

  // A quieter re-check that only updates the line above the form (never the
  // preview): after a page, a credits answer, and when the tab comes back,
  // so a purchase in another tab shows up.
  useEffect(() => {
    if (!refresh) return undefined;
    const controller = new AbortController();
    const version = generationNumber.current;
    // page=0: the server leaves out the newest page picture, which this check never shows.
    fetch(url + "?page=0", {
      headers: { Authorization: "Bearer " + token }, cache: "no-store", signal: controller.signal,
    }).then(async response => {
      if ([401, 403, 404].includes(response.status)) return { enabled: false };
      if (!response.ok) throw new Error("check_failed");
      return response.json();
    }).then(data => {
      if (!controller.signal.aborted && version === generationNumber.current) setAvailability(readStatus(data));
    }).catch(() => { /* the line keeps its last answer */ });
    return () => controller.abort();
  }, [url, token, refresh]);

  useEffect(() => {
    const resume = () => { if (!document.hidden && !generation.current) setRefresh(n => n + 1); };
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);

  useEffect(() => () => generation.current?.abort(), []);

  const generate = async event => {
    event.preventDefault();
    const description = prompt.trim();
    const funding = availability?.next;
    if (!description || !availability?.enabled || !funding || generation.current) return;
    // The funding the button showed travels with the request; the server
    // answers funding_changed rather than spend from anything else.
    const consentVersion = funding === "credit" ? AI_COLORING_CREDIT_CONSENT_VERSION : AI_COLORING_CONSENT_VERSION;
    const body = JSON.stringify({ prompt: description, detail, consentVersion, funding });
    // An interrupted response can follow a successful, billable generation.
    // Keep its key for an explicit retry of the same request.
    if (retryRequest.current?.body !== body) {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      retryRequest.current = { body, key: Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("") };
    }
    const controller = new AbortController();
    generation.current = controller;
    generationNumber.current += 1;
    setBusy(true);
    setCanCheckLatest(false);
    setProblem("");
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token, "Content-Type": "application/json",
          "Idempotency-Key": retryRequest.current.key,
        },
        body, signal: controller.signal, cache: "no-store",
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        setAvailability({ enabled: false });
        setPage(null);
        setSource("library");
        return;
      }
      if (!response.ok) {
        if (data.error === "page_removed") retryRequest.current = null;
        if (data.error === "monthly_limit") setAvailability(current => ({ ...current, remaining: 0 }));
        if (data.error === "attempt_limit") setAvailability(current => ({ ...current, attemptsRemaining: 0 }));
        if (data.error === "monthly_limit" || data.error === "attempt_limit") {
          setAvailability(current => current.credits ? current : { ...current, next: null, reason: "pass_used" });
        }
        if (data.error === "funding_changed") {
          if (data.status && typeof data.status === "object") setAvailability(readStatus(data.status));
          else setRefresh(n => n + 1);
        }
        if (["no_credits", "cooling_off", "review_hold", "daily_limit"].includes(data.error)) {
          setAvailability(current => ({ ...current, next: null, reason: data.error, hold: data.hold || current.hold }));
          setRefresh(n => n + 1);
        } else if ((availability.credits || funding === "credit") && !(data.error === "funding_changed" && data.status)) {
          // A refusal or a miss can be the one that starts a pause (cooling
          // off, the daily limit, a review hold), so ask again rather than
          // keep offering a page the server will turn down.
          setRefresh(n => n + 1);
        }
        setCanCheckLatest(data.error === "busy");
        setProblem(problemMessage(data.error, data.stage, data.hold));
        return;
      }
      if (!validPage(data)) throw new Error("bad_page");
      retryRequest.current = null;
      const balance = data.funding === "credit" && Number.isFinite(data.credits?.balance) ? data.credits.balance : null;
      setAvailability(current => {
        const next = { ...current, enabled: true, remaining: data.remaining, limit: data.limit, attemptsRemaining: data.attemptsRemaining };
        if (current.credits && Number.isFinite(data.credits?.balance)) next.credits = { ...current.credits, balance: data.credits.balance };
        // Without page credits the pass allowance alone decides, as before them.
        if (!current.credits) next.next = data.remaining > 0 && data.attemptsRemaining !== 0 ? "pass" : null;
        return next;
      });
      if (availability.credits) setRefresh(n => n + 1);
      setCreditsLeft(balance);
      setPage({ id: data.id, title: data.title, image: data.image });
      setEditing(false);
    } catch {
      if (!controller.signal.aborted) {
        setProblem(problemMessage());
        setCanCheckLatest(true);
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      generation.current = null;
    }
  };

  const showGenerator = source === "generate" && availability?.enabled;
  const usingCredit = availability?.next === "credit";
  const credits = availability?.credits;
  let status;
  if (!showGenerator) status = null;
  else if (!credits) {
    status = availability.attemptsRemaining === 0 && availability.remaining > 0 ? problemMessage("attempt_limit")
      : `Your Jam Pass has ${availability.remaining} of ${availability.limit} pages left this month.`;
  } else if (availability.next === "pass") {
    status = `Your Jam Pass has ${availability.remaining} of ${availability.limit} pages left this month.`
      + (credits.balance > 0 ? ` You also have ${creditCount(credits.balance)}.` : "");
  } else if (usingCredit) {
    status = availability.pass ? `This month’s Jam Pass pages are used. You have ${creditCount(credits.balance)}; each page uses 1.`
      : `You have ${creditCount(credits.balance)}. Each page uses 1.`;
  } else if (availability.reason === "no_credits") {
    status = <>You’re out of page credits. {credits.purchases
      ? <a href="/credits" target="_blank" rel="noopener">Add page credits</a>
      : "Page credits aren’t on sale right now."}</>;
  } else if (availability.reason === "cooling_off") status = holdMessage(availability.hold || { kind: "cooling_off" });
  else if (availability.reason === "review_hold") status = holdMessage({ kind: "review" });
  else if (availability.reason === "daily_limit") status = problemMessage("daily_limit");
  else status = problemMessage("unavailable");
  return <>
    <div className="ai-sheet-switch" role="group" aria-label="Coloring page source">
      <button type="button" aria-pressed={source === "library"} onClick={() => setSource("library")}>Sheet library</button>
      <button type="button" aria-pressed={source === "book"} onClick={() => setSource("book")}>My Coloring Book</button>
      {availability?.enabled && <button type="button" aria-pressed={showGenerator} onClick={() => setSource("generate")}>Make an AI page</button>}
    </div>
    {checkFailed && <p className="ai-sheet-retry" role="status">
      Couldn’t check the page generator. <button type="button" onClick={() => setCheck(n => n + 1)}>Try again</button>
    </p>}
    {source === "book" ? <div className="book-embedded">
      <ColoringBook token={token} inRoom removedAiSheets={removedAiSheets} onUse={page => onApply(page, true)}
        onCreate={availability?.enabled ? () => setSource("generate") : undefined} />
    </div> : !showGenerator ? children : <div className="ai-sheet-body">
      <p className="ai-sheet-quota" role="status">{status}</p>
      {editing ? <form onSubmit={generate} className="ai-sheet-form">
        <label htmlFor="ai-sheet-prompt">What would you like to color?</label>
        <textarea id="ai-sheet-prompt" rows={3} maxLength={MAX_COLORING_PROMPT}
          value={prompt} disabled={busy} placeholder="A dragon tending a rooftop garden…"
          aria-describedby="ai-sheet-privacy" onChange={event => { setPrompt(event.target.value); setProblem(""); }} />
        <div className="ai-sheet-prompt-tools">
          <button type="button" disabled={busy} onClick={() => {
            setPrompt(COLORING_IDEAS[idea.current % COLORING_IDEAS.length]);
            idea.current += 1;
            setProblem("");
          }}>Try a drawing idea</button>
          <small>{prompt.length}/{MAX_COLORING_PROMPT}</small>
        </div>
        <label htmlFor="ai-sheet-detail">Line art detail</label>
        <select id="ai-sheet-detail" value={detail} disabled={busy} onChange={event => setDetail(event.target.value)}>
          {COLORING_DETAILS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
        {usingCredit
          ? <p className="ai-sheet-note" id="ai-sheet-privacy">For grown-ups. Choosing Generate sends this description to OpenRouter to check it and make one page. You only use a credit when you get a page. Site moderators can review your preview. Leave out names, real people, contact details, sexual content and violence.</p>
          : <p className="ai-sheet-note" id="ai-sheet-privacy">For grown-ups. Choosing Generate sends this description to OpenRouter to check it and make one page. Site moderators can review your preview. Leave out names, contact details, sexual content and violence.</p>}
        <div className="ai-sheet-actions">
          <button type="submit" className="primary-action" disabled={busy || !prompt.trim() || !availability.next} aria-describedby="ai-sheet-privacy">
            {busy ? "Making your page…" : usingCredit ? "Generate with OpenRouter · 1 credit" : "Generate with OpenRouter"}
          </button>
          {page && <button type="button" disabled={busy} onClick={() => { setEditing(false); setProblem(""); }}>Back to preview</button>}
        </div>
        {busy && <p role="status" className="ai-sheet-note">Drawing the outlines and checking the image. This can take a minute.</p>}
      </form> : page && <div className="ai-sheet-result">
        <p className="ai-sheet-note">Saved in My Coloring Book.{creditsLeft !== null && ` ${creditCount(creditsLeft)} left.`}</p>
        <figure><img src={page.image} alt="Preview of your generated coloring page" /></figure>
        <div className="ai-sheet-actions">
          <button type="button" className="primary-action" onClick={() => onApply(page, true)}>Use in this room</button>
          <a href={page.image} download="drawesome-coloring-page.png">Download PNG</a>
        </div>
        {availability.next && <button className="ai-sheet-another" type="button" onClick={() => { setEditing(true); setProblem(""); }}>Make another page</button>}
      </div>}
      {problem && <div role="alert" className="ai-sheet-problem">
        {problem}
        {canCheckLatest && <button type="button" className="ai-sheet-another" onClick={() => setCheck(n => n + 1)}>Check latest page</button>}
      </div>}
    </div>}
  </>;
}
