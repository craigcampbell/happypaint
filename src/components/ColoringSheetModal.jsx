// Coloring-sheet picker modal. Fetches the filename-derived search index once
// (cached across opens), then lets kids browse by CATEGORY chips and/or search
// in-browser over 6k+ sheets. Shows a thumbnail grid + preview, and applies the
// chosen sheet via onApply({id, title}).

import { useEffect, useMemo, useState } from "react";
import { sheetThumbUrl } from "../utils/sheetAssets";
import FamilyColoringPicker from "./FamilyColoringPicker";

let cachedSheets = null; // module-level cache so reopening is instant

// Keys match scripts/prep-sheets.mjs CATEGORY_KEYWORDS. "all" is the default.
const CATEGORIES = [
  { key: "all", label: "All", emoji: "✨" },
  { key: "animals", label: "Animals", emoji: "🐾" },
  { key: "fantasy", label: "Fantasy", emoji: "🦄" },
  { key: "holidays", label: "Holidays", emoji: "🎉" },
  { key: "nature", label: "Nature", emoji: "🌳" },
  { key: "food", label: "Food", emoji: "🍰" },
  { key: "vehicles", label: "Vehicles", emoji: "🚗" },
  { key: "sports", label: "Sports", emoji: "⚽" },
  { key: "people", label: "People", emoji: "👧" },
  { key: "birthday", label: "Birthday", emoji: "🎂" },
  { key: "learning", label: "ABC & 123", emoji: "🔤" },
  { key: "other", label: "More", emoji: "🎨" },
];

// "medium · ages 6-9 · 64 areas" for the preview panel. Returns "" when the
// index has no metadata yet (an older index.json), so the UI degrades quietly.
function metaLine(s) {
  return [
    s?.difficulty ? `${s.difficulty}` : null,
    s?.age ? `ages ${s.age}` : null,
    s?.areas ? `${s.areas} areas to color` : null,
  ].filter(Boolean).join(" · ");
}

// Deterministic shuffle so the default browse view is varied (not a wall of
// alphabetical birthdays) but stable within a session.
function shuffled(arr) {
  const a = arr.slice();
  let seed = 1337;
  for (let i = a.length - 1; i > 0; i -= 1) {
    seed = (seed * 9301 + 49297) % 233280;
    const j = Math.floor((seed / 233280) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function SheetLibrary({ onClose, onApply }) {
  const [all, setAll] = useState(cachedSheets || []);
  const [loading, setLoading] = useState(!cachedSheets);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [selected, setSelected] = useState(null);
  const [broken, setBroken] = useState(() => new Set());

  useEffect(() => {
    if (cachedSheets) return undefined;
    let active = true;
    fetch("/api/coloring-sheets")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!active) return;
        cachedSheets = Array.isArray(d?.sheets) ? d.sheets : [];
        setAll(cachedSheets);
        setLoading(false);
      })
      .catch(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, []);

  // Shuffle once so the default + category views feel varied.
  const browseOrder = useMemo(() => shuffled(all), [all]);

  // How many sheets fall in each category (to hide empty chips + show counts).
  const catCounts = useMemo(() => {
    const m = { all: all.length };
    for (const s of all) for (const c of s.cats || []) m[c] = (m[c] || 0) + 1;
    return m;
  }, [all]);

  // Filter by category AND token-AND search; cap the rendered set.
  const results = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const out = [];
    for (const s of browseOrder) {
      if (category !== "all" && !(s.cats || []).includes(category)) continue;
      if (tokens.length) {
        const hay = `${s.q} ${s.title.toLowerCase()}`;
        if (!tokens.every((t) => hay.includes(t))) continue;
      }
      out.push(s);
      if (out.length >= 240) break;
    }
    return out;
  }, [query, category, browseOrder]);

  return <>
    <input
      className="sheet-search"
      type="search"
      value={query}
      onChange={(e) => setQuery(e.target.value)}
      placeholder={loading ? "Loading sheets…" : `Search ${all.length.toLocaleString()} sheets, try “dinosaur”, “butterfly”…`}
    />

    <div className="sheet-cats" role="tablist" aria-label="Categories">
      {CATEGORIES.filter((c) => c.key === "all" || (catCounts[c.key] || 0) > 0).map((c) => (
        <button
          key={c.key}
          type="button"
          role="tab"
          aria-selected={category === c.key}
          className={`sheet-cat ${category === c.key ? "is-active" : ""}`}
          onClick={() => setCategory(c.key)}
        >
          <span aria-hidden="true">{c.emoji}</span> {c.label}
        </button>
      ))}
    </div>

    <p className="sheet-count">
      {loading
        ? "Loading…"
        : `${results.length}${results.length >= 240 ? "+" : ""} ${results.length === 1 ? "sheet" : "sheets"}`}
    </p>

    <div className="sheet-grid">
      {results.map((s, i) => (
        <button
          key={s.id}
          type="button"
          className={`sheet-card ${selected?.id === s.id ? "is-selected" : ""}${broken.has(s.id) ? " img-broken" : ""}`}
          onClick={() => setSelected(s)}
          title={s.title}
        >
          <img
            src={sheetThumbUrl(s.id)}
            alt={s.title}
            // First screenful pops immediately; the rest stream in as the
            // kid scrolls. A missing thumb collapses to a placeholder
            // instead of the broken-image glyph.
            loading={i < 12 ? "eager" : "lazy"}
            onError={() => setBroken((prev) => (prev.has(s.id) ? prev : new Set(prev).add(s.id)))}
          />
          <span>{s.title}</span>
        </button>
      ))}
      {!loading && results.length === 0 ? (
        <p className="sheet-empty">No sheets here. Try another category or search word.</p>
      ) : null}
    </div>

    <div className="sheet-footer">
      {selected ? (
        <>
          <div className="sheet-preview">
            <img src={sheetThumbUrl(selected.id)} alt={selected.title} />
            <div className="sheet-preview-text">
              <span className="sheet-selected-name">{selected.title}</span>
              {/*
                sheet metadata from coloring-library/index.json (built by
                scripts/enrich-index.py): the measured number of enclosed
                areas is the honest difficulty signal for a coloring page.
              */}
              {metaLine(selected) ? (
                <span className="sheet-meta" title={selected.desc || undefined}>
                  {metaLine(selected)}
                </span>
              ) : null}
            </div>
          </div>
          <div className="sheet-footer-actions">
            <button type="button" onClick={onClose}>
              Cancel
            </button>
            {/* A one-page print of this sheet, in a new tab (the canvas stays as it is). */}
            <button type="button" onClick={() => window.open(`/print/sheet/${encodeURIComponent(selected.id)}`, "_blank", "noopener")}>
              Print
            </button>
            <button type="button" className="primary-action" onClick={() => onApply(selected)}>
              Use this sheet
            </button>
          </div>
        </>
      ) : (
        <span className="sheet-hint">Pick a category or search, tap a sheet to preview, then add it.</span>
      )}
    </div>
  </>;
}

export default function ColoringSheetModal({ onClose, onApply, roomCode, ownerToken, removedAiSheets, initialMakePage }) {
  const library = <SheetLibrary onClose={onClose} onApply={onApply} />;
  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <section
        className="studio-modal sheet-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheet-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-title-row">
          <h2 id="sheet-modal-title">🎨 Coloring sheets</h2>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>
        {ownerToken ? (
          <FamilyColoringPicker key={roomCode + ownerToken} roomCode={roomCode} token={ownerToken} onApply={onApply} removedAiSheets={removedAiSheets} initialMakePage={initialMakePage}>
            {library}
          </FamilyColoringPicker>
        ) : library}
      </section>
    </div>
  );
}
