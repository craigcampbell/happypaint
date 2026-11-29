// "Seasonal homepage" on the /admin overview (docs/specs/advent.md 6.7): the
// advent banner, countdown and snow follow each visitor's own date (Auto), or
// are forced on or off. Saved with PUT /api/admin/advent/season; the server
// writes it onto <html> for every page, so it takes effect on the next load.
import { useCallback, useEffect, useState } from "react";
import { localParts } from "../data/advent";
import { seasonActive } from "../data/season";
import "./admin-advent.css";

const CHOICES = [
  { value: "auto", label: "Auto", help: "Show the advent banner and snow from November 28 through December 30, by each visitor’s own date. From December 31 only the Explore menu’s “Holidays 2026” link stays." },
  { value: "on", label: "On", help: "Always show them." },
  { value: "off", label: "Off", help: "Never show them. The /advent page stays open (and from December 31 the “Holidays 2026” link)." },
];

export default function AdminSeason({ adminKey, onUnauthorized }) {
  const [override, setOverride] = useState(null);
  const [state, setState] = useState("loading");

  const call = useCallback(async (path, options = {}) => {
    const res = await fetch(path, {
      cache: "no-store", redirect: "error", ...options,
      headers: { "x-admin-key": adminKey, ...(options.body ? { "Content-Type": "application/json" } : {}) },
    });
    if (res.status === 401 || res.status === 403) { onUnauthorized(); throw new Error("unauthorized"); }
    if (!res.ok) throw new Error(`status ${res.status}`);
    return res.json();
  }, [adminKey, onUnauthorized]);

  useEffect(() => {
    let live = true;
    call("/api/admin/advent").then((doc) => {
      if (!live) return;
      setOverride(doc?.season?.override || "auto");
      setState("ready");
    }).catch(() => { if (live) setState("error"); });
    return () => { live = false; };
  }, [call]);

  const choose = async (value) => {
    if (value === override || state === "saving") return;
    const before = override;
    setOverride(value);
    setState("saving");
    try {
      const body = await call("/api/admin/advent/season", { method: "PUT", body: JSON.stringify({ override: value }) });
      setOverride(body.override);
      setState("saved");
    } catch {
      setOverride(before);
      setState("failed");
    }
  };

  const effective = override ? seasonActive(localParts(), override) : null;
  return (
    <section className="admin-section admin-season" aria-labelledby="admin-season-title">
      <h2 id="admin-season-title">Seasonal homepage</h2>
      {override === null ? (
        <p className="admin-empty" role="status">{state === "error" ? "Could not load the setting." : "Loading…"}</p>
      ) : (
        <>
          <fieldset className="admin-season-choices">
            <legend className="admin-muted">Advent banner, Christmas countdown and falling snow</legend>
            {CHOICES.map((choice) => (
              <label key={choice.value} className={`admin-season-choice${override === choice.value ? " is-on" : ""}`}>
                <input type="radio" name="season-override" value={choice.value} checked={override === choice.value} onChange={() => choose(choice.value)} />
                <span><strong>{choice.label}</strong><span>{choice.help}</span></span>
              </label>
            ))}
          </fieldset>
          <p className="admin-muted" role="status">
            {state === "saving" ? "Saving…" : state === "failed" ? "Could not save. Try again." : `By your own clock, the seasonal homepage is ${effective ? "showing" : "hidden"} right now.`}
          </p>
        </>
      )}
    </section>
  );
}
