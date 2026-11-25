// The social handles editor on /friends (Connect). Rendered only when the
// server says handles are on (`features.handles`). The handles live in the
// account's friends directory row on the server; nothing is kept in the
// browser beyond this form's React state.
//
// Props:
//   token: the PocketBase access token
//   self: the friends view's `self` ({ code, name, handles?, showOnStudios? })
//   onSaved(view): called with the full friends view the server answers
import { useState } from "react";
import { SOCIAL_PLATFORMS, normalizeHandle } from "../data/socialPlatforms";
import { friendsApi } from "../utils/friendsApi";

const fieldsFrom = (self) => Object.fromEntries(SOCIAL_PLATFORMS.map(({ id }) => [id, self?.handles?.[id] || ""]));
const savedKey = (self) => JSON.stringify([fieldsFrom(self), self?.showOnStudios === true]);
// "an Instagram", "an X", "a TikTok", "a YouTube".
const fieldError = (platform) => `That doesn’t look like a${/^(?:[aeiou]|x$)/i.test(platform) ? "n" : ""} ${platform} name. Use the name only, without a link.`;

export default function SocialHandlesEditor({ token, self, onSaved }) {
  const [fields, setFields] = useState(() => fieldsFrom(self));
  const [showOnStudios, setShowOnStudios] = useState(self?.showOnStudios === true);
  const [dirty, setDirty] = useState(false);
  const [seen, setSeen] = useState(() => savedKey(self));
  const [errors, setErrors] = useState({});
  const [status, setStatus] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  // A newer saved set (another tab, or this form's own save) replaces the
  // fields, unless the person is in the middle of editing them.
  const key = savedKey(self);
  if (key !== seen) {
    setSeen(key);
    if (!dirty) {
      setFields(fieldsFrom(self));
      setShowOnStudios(self?.showOnStudios === true);
    }
  }

  const count = Object.keys(self?.handles || {}).length;

  function edit(id, value) {
    setFields(current => ({ ...current, [id]: value }));
    setErrors(current => ({ ...current, [id]: "" }));
    setDirty(true);
    setStatus("");
    setProblem("");
  }

  async function save(event) {
    event.preventDefault();
    if (busy) return;
    const handles = {};
    const nextErrors = {};
    for (const { id, label } of SOCIAL_PLATFORMS) {
      const typed = fields[id].trim();
      if (!typed) continue;
      const name = normalizeHandle(id, typed);
      if (name === null) nextErrors[id] = fieldError(label);
      else handles[id] = name;
    }
    setErrors(nextErrors);
    setStatus("");
    setProblem("");
    const firstBad = SOCIAL_PLATFORMS.find(({ id }) => nextErrors[id]);
    if (firstBad) {
      document.getElementById("friends-handle-" + firstBad.id)?.focus();
      return;
    }
    setBusy(true);
    try {
      const view = await friendsApi(token, "/handles", { method: "POST", body: { handles, showOnStudios } });
      setDirty(false);
      setFields(fieldsFrom(view.self));
      setShowOnStudios(view.self?.showOnStudios === true);
      setSeen(savedKey(view.self));
      setStatus("Handles saved.");
      onSaved?.(view);
    } catch (err) {
      const platform = SOCIAL_PLATFORMS.find(({ id }) => id === err.data?.platform);
      if (err.code === "invalid_handle" && platform) {
        setErrors({ [platform.id]: fieldError(platform.label) });
        document.getElementById("friends-handle-" + platform.id)?.focus();
      } else if (err.status === 401) {
        setProblem("Sign in again to save your handles.");
      } else {
        setProblem(err instanceof TypeError ? "Friends couldn’t connect. Check your connection and try again." : err.message);
      }
    } finally {
      setBusy(false);
    }
  }

  return <details className="friends-handles">
    <summary>
      <span className="friends-handles-title">Social handles (optional)</span>
      <span className="friends-handles-count">{count ? `${count} added` : "none added"}</span>
    </summary>
    <form className="friends-handles-form" onSubmit={save} noValidate aria-busy={busy}>
      <p>Only friends you have accepted can see these. Type the account name only, not a link. Add only accounts you are allowed to share.</p>
      <div className="friends-handles-grid">
        {SOCIAL_PLATFORMS.map(({ id, label }) => <div key={id} className="friends-handles-field">
          <label htmlFor={"friends-handle-" + id}>{label}</label>
          <div className="friends-handles-input">
            <span aria-hidden="true">@</span>
            <input id={"friends-handle-" + id} type="text" value={fields[id]} maxLength={64}
              onChange={event => edit(id, event.target.value)} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
              aria-invalid={errors[id] ? "true" : undefined} aria-describedby={errors[id] ? "friends-handle-" + id + "-error" : undefined} />
          </div>
          {errors[id] ? <p id={"friends-handle-" + id + "-error"} className="friends-handles-error" role="alert">{errors[id]}</p> : null}
        </div>)}
      </div>
      <label className="friends-handles-check">
        <input type="checkbox" checked={showOnStudios} onChange={event => { setShowOnStudios(event.target.checked); setDirty(true); setStatus(""); }} />
        <span>Also show these on my artist studios. Anyone who opens one of my studios will see them.</span>
      </label>
      <div className="friends-actions">
        <button type="submit" className="friends-primary" disabled={busy}>{busy ? "Saving…" : "Save handles"}</button>
        {status ? <span role="status">{status}</span> : null}
      </div>
      {problem ? <p className="friends-handles-error" role="alert">{problem}</p> : null}
    </form>
  </details>;
}
