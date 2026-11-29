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

// { loading, config, gifts }: `gifts` is the config's gifts object, or null. While `enabled` and no answer has
// come yet, `loading` is true from the very first render (the router must not flash another page meanwhile).
export function useGiftConfig(enabled = true) {
  const [state, setState] = useState({ answered: false, config: null, gifts: null });
  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    fetchBillingConfig().then((config) => {
      if (!active) return;
      const gifts = config?.gifts && typeof config.gifts === "object" ? config.gifts : null;
      setState({ answered: true, config, gifts });
    });
    return () => { active = false; };
  }, [enabled]);
  return { loading: Boolean(enabled) && !state.answered, config: enabled ? state.config : null, gifts: enabled ? state.gifts : null };
}
