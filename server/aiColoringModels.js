// The image models an AI coloring page can be made with, each with its own
// request parameters and a cost ceiling, and the default reviewers. Imports
// nothing (no sharp), so server.js can load it statically while the provider
// itself stays behind a dynamic import.
//
// Parameter names and values per model follow OpenRouter's
// GET /api/v1/images/models/<id>/endpoints. `n: 1` is sent on every request by
// the provider. The Grok row reproduces the request sent before profiles
// existed, so a deployment that keeps the default sends the same parameters.
export const DEFAULT_COLORING_MODEL = 'x-ai/grok-imagine-image-2.0';

// The second image reviewer, from a different vendor than the shared Gemini
// reviewer (server/openRouter.js REVIEW_MODEL). AI_COLORING_SECOND_REVIEW_MODEL
// replaces it; an empty value turns the second review off.
export const DEFAULT_SECOND_REVIEW_MODEL = 'anthropic/claude-haiku-5.5';

const profile = (params, maxMicroUsd) => Object.freeze({ params: Object.freeze(params), maxMicroUsd });

export const IMAGE_MODEL_PROFILES = Object.freeze({
  'x-ai/grok-imagine-image-2.0': profile({ resolution: '1K', quality: 'low', aspect_ratio: '3:2' }, 60_000),
  'openai/gpt-image-1-mini': profile({ quality: 'medium', aspect_ratio: '3:2', output_format: 'png', background: 'opaque' }, 40_000),
  'google/gemini-3.1-flash-lite-image': profile({ resolution: '1K', aspect_ratio: '3:2' }, 60_000),
  'google/gemini-2.5-flash-image': profile({ aspect_ratio: '3:2' }, 60_000),
  'recraft/recraft-v4.1-flash': profile({ aspect_ratio: '3:2' }, 15_000),
});

// A model without a row gets only the aspect ratio and a high ceiling. Add a
// row before switching AI_COLORING_MODEL to it.
const FALLBACK_PROFILE = profile({ aspect_ratio: '3:2' }, 100_000);

// What the three reviews of one page may cost on top of the image.
export const REVIEWS_MICRO_USD = 6_000;

export function imageModelProfile(model) {
  return typeof model === 'string' && Object.hasOwn(IMAGE_MODEL_PROFILES, model) ? IMAGE_MODEL_PROFILES[model] : FALLBACK_PROFILE;
}

// The most one page attempt may cost, in micro-dollars: the reservation a
// spend meter holds until the attempt settles.
export const reserveMicroUsdFor = (model) => imageModelProfile(model).maxMicroUsd + REVIEWS_MICRO_USD;

// AI_COLORING_SECOND_REVIEW_MODEL: unset means the default reviewer, an empty
// (or blank) value turns the second review off, anything else is the model id.
export function secondReviewModelFrom(value) {
  if (value === undefined || value === null) return DEFAULT_SECOND_REVIEW_MODEL;
  return String(value).trim();
}
