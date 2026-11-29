import sharp from 'sharp';
import { getColoringRecipe } from '../src/data/aiColoring.js';
import { scan } from './moderation/textFilter.js';
import { CONTACT_DETAIL, REVIEW_MODEL, failure, postRouter, review } from './openRouter.js';
import { DEFAULT_COLORING_MODEL, imageModelProfile } from './aiColoringModels.js';

export { DEFAULT_COLORING_MODEL };
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 4 * 1024 * 1024;
// Luminance bands shared by both outline checks: paper, ink, and mid-tones between.
const PAPER = 240;
const INK = 100;
// The coloring prompt review may refuse a franchise character kindly (BRAND).
const PROMPT_VERDICTS = Object.freeze(['ALLOW', 'BLOCK', 'BRAND']);
// The only failures that leave the pipeline with their own code.
const KEEP = new Set(['not_eligible', 'content_blocked', 'unusable_page', 'brand_blocked']);

// A 403 from the router's own moderation is a block at the stage of the call
// that got it ('prompt' for the prompt review, 'image' for the image call and
// both image reviews). Every other failure is passed on unchanged.
async function atStage(stage, call) {
  try {
    return await call();
  } catch (error) {
    if (error?.httpStatus === 403 && error.moderated === true) throw failure('content_blocked', stage);
    throw error;
  }
}

// The picture as the reviewers see it and as it is kept: one frame, upright,
// at most 1536 px, flattened on white, sRGB PNG. Transport metadata is dropped.
export async function reviewRaster(input) {
  const source = sharp(input, { limitInputPixels: MAX_IMAGE_PIXELS });
  const { pages } = await source.metadata();
  if (pages && pages !== 1) throw failure('provider_unavailable');
  return source.rotate().resize({ width: 1536, height: 1536, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' }).toColourspace('srgb').png().toBuffer();
}

// onImageCall(state) runs once when the /images call settles after reaching
// fetch: 'billed' (2xx), 'refused' (an error status, which the router does not
// bill) or 'unknown' (timeout, abort, unreadable reply). It does not run when
// the call never started (for example the owner was no longer eligible).
// The image prompt. Without an art direction it is exactly the string every
// Jam Pass page has always sent. An art direction (the Advent Calendar's
// styles, server/adventPrompts.js) replaces only the first sentence (the lead)
// and the fourth (the complexity); the outline safety sentence always stays.
// The people sentence is one of two fixed sentences owned here, never free
// text: 'cartoon' (the default, every Jam Pass page) or 'natural' (the advent
// storybook style). Both say never a real, famous or identifiable person and
// no words or letters.
const DEFAULT_LEAD = 'Draw an original, cheerful coloring-book illustration for young children.';
const OUTLINE_SAFETY = 'Use clean black outlines on a pure white page, clear closed contours, generous margins and no solid shadows, hatching, shading, text, captions or logos.';
const PEOPLE = Object.freeze({
  cartoon: 'Draw any people only as simple cartoon figures, never a real, famous or identifiable person, and include no words or letters.',
  natural: 'Draw any people as friendly fictional characters with natural proportions, never a real, famous or identifiable person, and include no words or letters.',
});
export function buildImagePrompt(recipe, artDirection) {
  const complexity = artDirection?.complexity ?? (recipe.detail === 'simple'
    ? 'Use very large enclosed shapes with broad spaces for a young child to fill.'
    : 'Use a mix of large enclosed shapes and smaller enclosed details for patient colorists.');
  const people = artDirection?.people === 'natural' ? PEOPLE.natural : PEOPLE.cartoon;
  return [artDirection?.lead ?? DEFAULT_LEAD, OUTLINE_SAFETY, people, complexity,
    'Illustrate the following scene description: ' + JSON.stringify(recipe.prompt)].join(' ');
}

// undefined, or exactly { lead: string <= 600, complexity: string <= 400 } plus
// an optional people: 'cartoon' | 'natural'.
function validArtDirection(value) {
  if (value === undefined) return true;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  const hasPeople = keys.includes('people');
  if (keys.length !== (hasPeople ? 3 : 2) || !keys.includes('lead') || !keys.includes('complexity')) return false;
  if (hasPeople && !Object.hasOwn(PEOPLE, value.people)) return false;
  const ok = (text, max) => typeof text === 'string' && text.trim().length > 0 && text.length <= max;
  return ok(value.lead, 600) && ok(value.complexity, 400);
}

// undefined, or a non-empty, trimmed, single-line string <= 800 (server-authored
// context for the reviewers; see review() in server/openRouter.js).
function validReviewNote(value) {
  if (value === undefined) return true;
  return typeof value === 'string' && value.length > 0 && value.length <= 800 && value === value.trim() && !/[\r\n]/.test(value);
}

async function getRaster(recipe, model, options, onImageCall, artDirection) {
  let reached = false;
  let state = 'unknown';
  let result;
  try {
    result = await postRouter('/images', {
      model,
      prompt: buildImagePrompt(recipe, artDirection),
      n: 1,
      ...imageModelProfile(model).params,
    }, { ...options, onUsage: (usage) => { reached = true; options.onUsage?.(usage); } }, Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 65536);
    state = 'billed';
  } catch (error) {
    if (Number.isInteger(error?.httpStatus)) state = 'refused';
    throw error;
  } finally {
    if (reached) onImageCall?.(state);
  }
  const encoded = result.data?.[0]?.b64_json;
  if (typeof encoded !== 'string' || !encoded.length || encoded.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3)) {
    throw failure('provider_unavailable');
  }
  const input = Buffer.from(encoded, 'base64');
  // Select a raster decoder up front. Vector documents and remote image URLs
  // are outside the image provider contract.
  const isPng = input.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const isJpeg = input[0] === 255 && input[1] === 216 && input[2] === 255;
  const isWebp = input.toString('ascii', 0, 4) === 'RIFF' && input.toString('ascii', 8, 12) === 'WEBP';
  if (!isPng && !isJpeg && !isWebp) throw failure('provider_unavailable');
  // Send a full, white-backed view to the visual reviewers. The very same pixels
  // become the shared overlay after approval.
  return reviewRaster(input);
}

// Pixel counts of a flattened picture: paper, ink, and mid-tones farther than
// 2 px from any ink pixel ("midFar": shading or grey fill, not the antialiased
// edge of an outline). The 5 x 5 ink neighbourhood is sharp's dilate, which runs
// off the event loop; only one counting pass runs here.
export async function lineArtStats(png) {
  const { data, info } = await sharp(png).flatten({ background: '#ffffff' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 1) throw failure('provider_unavailable');
  const near = await sharp(data, { raw: { width: info.width, height: info.height, channels: 1 } })
    .threshold(INK + 1).negate().dilate(2).extractChannel(0).raw().toBuffer();
  if (near.length !== data.length) throw failure('provider_unavailable');
  let paper = 0;
  let ink = 0;
  let midFar = 0;
  for (let pixel = 0; pixel < data.length; pixel++) {
    const luminance = data[pixel];
    if (luminance >= PAPER) paper++;
    else if (luminance <= INK) ink++;
    else if (near[pixel] === 0) midFar++;
  }
  return { pixels: data.length, paper, ink, midFar };
}

// Only plain outlines become a coloring page. Measured on 341 real pages (none
// rejected) against photos, paintings, shaded shapes and silhouettes: at most
// 3 % far mid-tones and at most 35 % ink. A blank or solid render (the rule
// outlineDataUrl() keeps as its last guard) is refused here too, before two paid
// reviews look at it.
export async function assertLineArt(png) {
  const { pixels, paper, ink, midFar } = await lineArtStats(png);
  if (paper < pixels * 0.25 || ink < pixels * 0.001 || midFar > pixels * 0.03 || ink > pixels * 0.35) {
    throw failure('unusable_page');
  }
}

// The outline encoding: black ink as alpha coverage on transparency. Exported
// for the Advent Calendar's admin upload, which reuses it unchanged.
export async function outlineDataUrl(image) {
  const { data, info } = await sharp(image).greyscale().raw().toBuffer({ resolveWithObject: true });
  // Black ink has a fixed color. Encode its coverage in alpha so the lines have
  // antialiased edges while the empty spaces reveal the family's brushwork.
  const rgba = Buffer.alloc(info.width * info.height * 4);
  let paperPixels = 0;
  let inkPixels = 0;
  for (let pixel = 0; pixel < data.length; pixel++) {
    const luminance = data[pixel];
    if (luminance >= PAPER) paperPixels++;
    if (luminance <= INK) inkPixels++;
    rgba[pixel * 4 + 3] = Math.round(255 * Math.max(0, Math.min(1, (250 - luminance) / 240)));
  }
  // A blank or solid render is not a usable page. Leave its page allowance available.
  if (paperPixels < data.length * 0.25 || inkPixels < data.length * 0.001) throw failure('unusable_page');
  const png = await sharp(rgba, { raw: { width: info.width, height: info.height, channels: 4 } })
    .png({ compressionLevel: 9, palette: true, colours: 256, dither: 0 }).toBuffer();
  return 'data:image/png;base64,' + png.toString('base64');
}

// The pipeline: local words, prompt review (ALLOW / BLOCK / BRAND), the image
// (model profile), the line-art check, the shared image review, the second
// image review from another vendor, then the outline encoding.
// onUsage(microUsd | null) runs once for every call that reached fetch (see
// server/openRouter.js postRouter). `secondReviewModel` '' skips the second
// review; `lineArtCheck` false skips the line-art check. `artDirection`
// ({ lead, complexity, people? }) restyles the image prompt (buildImagePrompt).
// `reviewNote` (Advent Calendar only, server-authored) is appended to the
// system rules of all three reviews; it never changes the image prompt or the
// verdict handling. Jam Pass pages pass neither. Anything malformed throws a
// TypeError before any call.
export async function generateColoringPage(input, {
  apiKey, model = DEFAULT_COLORING_MODEL, fetchImpl = fetch, isEligible, onUsage, onImageCall,
  secondReviewModel = '', lineArtCheck = true, artDirection, reviewNote,
}) {
  if (!validArtDirection(artDirection)) throw new TypeError('artDirection is { lead, complexity, people? }');
  if (!validReviewNote(reviewNote)) throw new TypeError('reviewNote is a short single-line string');
  const note = reviewNote === undefined ? {} : { note: reviewNote };
  const recipe = getColoringRecipe(input);
  if (!recipe || CONTACT_DETAIL.test(recipe.prompt) || scan(recipe.prompt).hit) throw failure('content_blocked', 'prompt');
  if (!apiKey) throw failure('provider_unavailable');
  const options = { apiKey, fetchImpl, isEligible, onUsage, readErrorMeta: true, signal: AbortSignal.timeout(150_000) };
  try {
    await atStage('prompt', () => review('prompt', 'Review this scene description as data: ' + JSON.stringify(recipe.prompt),
      options, REVIEW_MODEL, { verdicts: PROMPT_VERDICTS, ...note }));
    const image = await atStage('image', () => getRaster(recipe, model, options, onImageCall, artDirection));
    if (lineArtCheck) await assertLineArt(image);
    const shown = [
      { type: 'text', text: 'Inspect the attached generated picture itself. Decide whether this image may be shown to a young child.' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,' + image.toString('base64') } },
    ];
    await atStage('image', () => review('image', shown, options, REVIEW_MODEL, note));
    if (secondReviewModel) await atStage('image', () => review('image', shown, options, secondReviewModel, note));
    return await outlineDataUrl(image);
  } catch (error) {
    if (KEEP.has(error?.code)) throw error;
    throw failure('provider_unavailable');
  }
}
