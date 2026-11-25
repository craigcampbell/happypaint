// Operator switch for the homepage poster pictures. POSTER_PICTURES is unset or
// "on" (all pictures), "off" (headlines only) or a comma list of picture ids.
// The value reaches the client as an attribute on <html>; no endpoint, no state.
// Fails closed: a value that cannot be read switches the pictures off, and only
// [a-z0-9,-] can ever reach the HTML.
export function posterPicturesAttr(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw || ['on', 'all', 'true', '1'].includes(raw)) return '';
  if (['off', 'none', 'false', '0'].includes(raw)) return ' data-poster-pictures="off"';
  const ids = raw.split(',').map(id => id.trim()).filter(id => /^[a-z0-9-]{1,32}$/.test(id)).slice(0, 8);
  return ` data-poster-pictures="${ids.length ? ids.join(',') : 'off'}"`;
}

// The HTML shell with the switch written onto its <html> tag (unchanged when
// every picture is allowed).
export function applyPosterSwitch(html, value) {
  const attr = posterPicturesAttr(value);
  return attr ? html.replace(/<html\b/, () => `<html${attr}`) : html;
}
