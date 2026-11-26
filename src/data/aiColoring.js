export const AI_COLORING_CONSENT_VERSION = 'family-page-2026-11-21';
// A page paid for with a page credit carries its own request version. Both
// versions are written into the page entry's filename (the consent slot in
// server/aiColoringStore.js), which is how a page's funding is known later, so
// a version must only ever use [a-zA-Z0-9_-] and at most 48 characters.
export const AI_COLORING_CREDIT_CONSENT_VERSION = 'credit-page-2026-12-01';
export const MAX_COLORING_PROMPT = 300;

// 'credit' for a page made with a page credit, 'pass' for everything else
// (every entry written before credits existed carries the Jam Pass version).
export function fundingOfConsent(version) {
  return typeof version === 'string' && version.startsWith('credit-page-') ? 'credit' : 'pass';
}

export const COLORING_DETAILS = [
  { id: 'simple', label: 'Big shapes' },
  { id: 'detailed', label: 'More detail' },
];

export const COLORING_IDEAS = [
  'A sleepy dragon curled up inside a teacup garden',
  'Two otters delivering postcards in a little rowboat',
  'A robot tending a greenhouse on the moon',
  'A bakery inside a tree where forest animals meet',
];

export function getColoringRecipe(input) {
  if (!input || typeof input.prompt !== 'string' || input.prompt.length > MAX_COLORING_PROMPT) return null;
  const prompt = input.prompt.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  const detail = input.detail === undefined ? 'simple' : input.detail;
  if (!prompt || prompt.length > MAX_COLORING_PROMPT || !COLORING_DETAILS.some(choice => choice.id === detail)) return null;
  return { title: 'Custom coloring page', prompt, detail };
}
