// GET /api/billing/config for pages that only show something while Jam Pass
// gifts are live (docs/specs/gift.md 9.1, 12.2). The `gifts` key is there only
// then; without it nothing about gifts appears anywhere. One request per page
// load, shared by every caller; no browser storage.
import { useEffect, useState } from "react";

let pending = null;

export function fetchBillingConfig() {
  if (!pending) {
    pending = fetch("/api/billing/config", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((value) => (value && typeof value === "object" ? value : null))
      .catch(() => null)
      .finally(() => {
        // A later page asks again (prices or the switch may have changed).
        window.setTimeout(() => { pending = null; }, 0);
      });
  }
  return pending;
}

// { loading, config, gifts }: `gifts` is the config's gifts object, or null.
export function useGiftConfig(enabled = true) {
  const [state, setState] = useState({ loading: Boolean(enabled), config: null, gifts: null });
  useEffect(() => {
    if (!enabled) { setState({ loading: false, config: null, gifts: null }); return undefined; }
    let active = true;
    setState((current) => ({ ...current, loading: true }));
    fetchBillingConfig().then((config) => {
      if (!active) return;
      const gifts = config?.gifts && typeof config.gifts === "object" ? config.gifts : null;
      setState({ loading: false, config, gifts });
    });
    return () => { active = false; };
  }, [enabled]);
  return state;
}
