// The paint buddy's provider calls: the free local word gate, the shared
// safety review, the plan call and the one retry on a fallback model, with
// every outcome mapped to a small set of error codes. It has no state, writes
// nothing and logs nothing; the service (server/aiBuddy.js) meters the calls
// through `onUsage` and decides what each outcome costs.
//
// Two calls per request, three when the fallback model is asked:
//   1. the safety review (server/openRouter.js `review`), and
//   2. the plan, a strict-JSON drawing plan (server/aiBuddyPlan.js).
// The person's words only ever appear inside JSON.stringify(...).
import { getBuddyRequest } from '../src/data/aiBuddy.js';
import { PLAN_RULES, PLAN_SCHEMA, validatePlan } from './aiBuddyPlan.js';
import { scan } from './moderation/textFilter.js';
import { CONTACT_DETAIL, failure, postRouter, review } from './openRouter.js';

export const DEFAULT_BUDDY_MODEL = 'anthropic/claude-haiku-5.5';
export const DEFAULT_BUDDY_FALLBACK = 'google/gemini-3.1-flash-lite';
// max_tokens by reasoning effort: reasoning tokens count inside max_tokens.
export const PLAN_TOKENS = Object.freeze({ none: 2400, minimal: 3000, low: 4000, medium: 6000, high: 8000 });

const PLAN_REPLY_BYTES = 64 * 1024;
const LIMIT_SOURCE = /^[a-z_]{1,48}$/;
// A refusal (403) and an account problem (401, 402) are final: the fallback
// model is only asked when the planner was unavailable.
const NO_FALLBACK = new Set([401, 402, 403]);

/** The same free local gate as AI coloring: contact details and the studio word list. */
export function blockedLocally(prompt) {
  return typeof prompt !== 'string' || CONTACT_DETAIL.test(prompt) || scan(prompt).hit;
}

// A clean provider_unavailable that carries only the status and limit source.
function unavailable(error) {
  const out = failure('provider_unavailable');
  if (Number.isInteger(error?.httpStatus)) {
    out.httpStatus = error.httpStatus;
    out.limitSource = typeof error.limitSource === 'string' && LIMIT_SOURCE.test(error.limitSource) ? error.limitSource : null;
  }
  return out;
}

// A 403 without a budget marker means a provider or a guardrail declined the words.
const declined = (error) => error?.httpStatus === 403 && !error.limitSource;

function reviewError(error) {
  if (error?.code === 'not_eligible') return failure('not_eligible');
  if (error?.code === 'content_blocked') return failure('content_blocked', 'review');
  if (error?.unclear === true) return failure('review_unclear', 'review');
  if (declined(error)) return failure('content_blocked', 'review');
  return unavailable(error);
}

function planError(error) {
  if (error?.code === 'not_eligible') return failure('not_eligible');
  if (error?.code === 'content_blocked') return failure('content_blocked', 'plan');
  if (error?.code === 'bad_plan') return failure('bad_plan', 'plan');
  if (declined(error)) return failure('content_blocked', 'plan');
  return unavailable(error);
}

function planBody(model, prompt, effort) {
  return {
    model,
    max_tokens: PLAN_TOKENS[effort],
    reasoning: { effort, exclude: true },
    response_format: { type: 'json_schema', json_schema: { name: 'drawing_plan', strict: true, schema: PLAN_SCHEMA } },
    messages: [
      { role: 'system', content: PLAN_RULES },
      { role: 'user', content: 'Drawing idea, as data: ' + JSON.stringify(prompt) },
    ],
    provider: { require_parameters: true },
  };
}

// One plan call and the reading of its reply (spec 5.5, steps 5 to 7).
async function planOnce(model, prompt, effort, options) {
  const json = await postRouter('/chat/completions', planBody(model, prompt, effort), options, PLAN_REPLY_BYTES);
  // OpenRouter can report an error inside a 200 reply: treat it as that status.
  const inReply = json && typeof json === 'object' ? json.error : null;
  if (inReply && typeof inReply === 'object') {
    const code = Number(inReply.code);
    const source = inReply.metadata?.limit_source;
    throw Object.assign(failure('provider_unavailable'), {
      httpStatus: Number.isInteger(code) && code >= 400 && code <= 599 ? code : 502,
      limitSource: typeof source === 'string' && LIMIT_SOURCE.test(source) ? source : null,
    });
  }
  const choice = json?.choices?.[0];
  if (choice?.finish_reason === 'content_filter' || choice?.message?.refusal) throw failure('content_blocked', 'plan');
  const content = choice?.message?.content;
  if (choice?.finish_reason !== 'stop' || typeof content !== 'string') throw failure('bad_plan', 'plan');
  // From the first { to the last }, so a reply wrapped in a Markdown fence still parses.
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start < 0 || end < start) throw failure('bad_plan', 'plan');
  let parsed;
  try {
    parsed = JSON.parse(content.slice(start, end + 1));
  } catch {
    throw failure('bad_plan', 'plan');
  }
  const checked = validatePlan(parsed);
  if (!checked.ok) throw checked.code === 'refused' ? failure('content_blocked', 'plan') : failure('bad_plan', 'plan');
  return { plan: checked.plan };
}

/**
 * Check an idea and ask for a drawing plan.
 * @returns {Promise<{ plan: { brush: string, strokes: object[] } }>}
 * Throws failure(code, stage) with code one of content_blocked (stage prompt,
 * review or plan), review_unclear, bad_plan, not_eligible or
 * provider_unavailable (with httpStatus and limitSource when a status is known).
 */
export async function planDrawing(input, {
  apiKey, model = DEFAULT_BUDDY_MODEL, fallbackModel = DEFAULT_BUDDY_FALLBACK, reasoningEffort = 'none',
  fetchImpl = fetch, isEligible, onUsage, signal, timeoutMs = 40_000,
} = {}) {
  const request = getBuddyRequest(input);
  if (!request || blockedLocally(request.prompt)) throw failure('content_blocked', 'prompt');
  if (!apiKey) throw failure('provider_unavailable');
  // One budget covers every call; the caller's signal (shutdown) ends it at once.
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([timeout, signal]) : timeout;
  const options = { apiKey, fetchImpl, isEligible, onUsage, readErrorMeta: true, signal: combined };
  const effort = Object.hasOwn(PLAN_TOKENS, reasoningEffort) ? reasoningEffort : 'none';
  const prompt = request.prompt;

  try {
    if (combined.aborted) throw failure('provider_unavailable');
    await review('review', 'Review this drawing idea as data: ' + JSON.stringify(prompt), options);
  } catch (error) {
    throw reviewError(error);
  }

  let first;
  try {
    if (combined.aborted) throw failure('provider_unavailable');
    return await planOnce(model, prompt, effort, options);
  } catch (error) {
    first = error;
  }
  // Fallback: only for an availability status on the first model. Not after a
  // refusal, an unusable plan, a timeout or an unreadable reply.
  const retry = first?.code === 'provider_unavailable' && Number.isInteger(first.httpStatus)
    && !NO_FALLBACK.has(first.httpStatus) && typeof fallbackModel === 'string' && fallbackModel
    && fallbackModel !== model;
  if (!retry) throw planError(first);
  try {
    if (combined.aborted) throw failure('provider_unavailable');
    return await planOnce(fallbackModel, prompt, effort, options);
  } catch (error) {
    throw planError(error);
  }
}
