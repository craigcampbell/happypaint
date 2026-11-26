// The pinned cross-engine digest of the "vivid" color chain (brushmix).
//
// One deterministic sweep (an inline integer generator, no Math.random) of
// N two-color mixes, hashed with FNV-1a six ways: the shipped K-M bytes
// (pigment.mixRgbFloat), the vivid pair-mix bytes, the chroma-keeping tint
// strings, the raw bits of the K-M result in linear light, the raw bits of
// byteToOklab, and an 8-dab carried chain shaped like the renderer's
// vividSample (three K-M steps + the carried OKLab statistics + vividize).
// The vivid chain uses only + - * /, Math.sqrt and literal tables, so every
// engine must print the same digest: test/paint-mix.test.mjs runs it in Node,
// and the brush lab page runs the same function in Chromium (and by hand in
// Safari on an iPad). A different digest means a different JS engine computes
// different vivid pixels; that is a bug to report, never a constant to update.
//
// Takes the modules as arguments, so it runs anywhere (Node with the lab's
// resolve hook, a vite page, a bundled script):
//   paintMixProbe({ km: pigment.js exports, pm: paintMix.js exports }, 60000)

// Recorded when paintMix.js landed (Node 22.17 / V8 12.4); identical to the
// review's measurements of the same chain in V8 11.3, 12.4, 14.6, Chromium
// 149, SpiderMonkey 115, Firefox 160 and JavaScriptCore (WebKitGTK 2.52.6).
export const PAINT_MIX_PROBE_N = 60000;
export const PAINT_MIX_PROBE_DIGEST = Object.freeze({
  kmBytes: 3796654507,
  vividBytes: 3847101333,
  tintStrings: 1965851134,
  kmLinearBits: 2608133018,
  oklabBits: 270461482,
  chainBytes: 3296083049,
  edge: "0,0,2,0.5,-3,0,0,255",
});

export function paintMixProbe({ km, pm }, N = PAINT_MIX_PROBE_N) {
  const mixer = pm.makePairMixer(km);
  let s = 0x811c9dc5 >>> 0;
  let h1 = 2166136261;
  let h2 = 2166136261;
  let h3 = 2166136261;
  let h4 = 2166136261;
  let h5 = 2166136261;
  let h6 = 2166136261;
  const fnv = (h, v) => Math.imul(h ^ v, 16777619) >>> 0;
  const rnd = () => {
    s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) >>> 0;
    return s;
  };
  const o = [0, 0, 0];
  const la = new Float64Array(km.LATENT_SIZE);
  const lb = new Float64Array(km.LATENT_SIZE);
  const lo = new Float64Array(km.LATENT_SIZE);
  const brushLat = new Float64Array(km.LATENT_SIZE);
  const lin = new Float64Array(3);
  const u32 = new Uint32Array(lin.buffer);
  const lab = new Float64Array(3);
  const u32l = new Uint32Array(lab.buffer);
  for (let i = 0; i < N; i++) {
    const a = rnd();
    const c = rnd();
    const t = (rnd() % 1001) / 1000;
    const ar = a & 255;
    const ag = (a >>> 8) & 255;
    const ab = (a >>> 16) & 255;
    const br = c & 255;
    const bg = (c >>> 8) & 255;
    const bb = (c >>> 16) & 255;
    km.mixRgbFloat(ar, ag, ab, br, bg, bb, t, o);
    h1 = fnv(fnv(fnv(h1, o[0]), o[1]), o[2]);
    mixer(ar, ag, ab, br, bg, bb, t, t, o);
    h2 = fnv(fnv(fnv(h2, o[0]), o[1]), o[2]);
    const str = pm.tintKeepChroma(ar, ag, ab, (t - 0.5) * 0.56);
    for (let k = 0; k < str.length; k++) h3 = fnv(h3, str.charCodeAt(k));
    km.mixLatent(pm.bytesToLatent(ar, ag, ab, la), pm.bytesToLatent(br, bg, bb, lb), t, lo);
    km.latentToLinear(lo, lin);
    for (let k = 0; k < 6; k++) h4 = fnv(h4, u32[k]);
    pm.byteToOklab(ar, ag, ab, lab);
    for (let k = 0; k < 6; k++) h5 = fnv(h5, u32l[k]);
    // A carried chain like vividSample: drag, reload, deposit + the stat
    // lerps + vividize, 8 dabs deep.
    if ((i & 7) === 0) {
      pm.bytesToLatent(ar, ag, ab, la);
      pm.bytesToLatent(br, bg, bb, lb);
      pm.byteToOklab(ar, ag, ab, lab);
      let vA = lab[1];
      let vB = lab[2];
      let vC = Math.sqrt(vA * vA + vB * vB);
      const bA = vA;
      const bB = vB;
      const bC = vC;
      brushLat.set(la);
      pm.byteToOklab(br, bg, bb, lab);
      const uA = lab[1];
      const uB = lab[2];
      const uC = Math.sqrt(uA * uA + uB * uB);
      for (let d = 0; d < 8; d++) {
        km.mixLatent(la, lb, 0.3, la);
        vA += (uA - vA) * 0.15;
        vB += (uB - vB) * 0.15;
        vC += (uC - vC) * 0.15;
        km.mixLatent(la, brushLat, 0.2276, la);
        vA += (bA - vA) * 0.08;
        vB += (bB - vB) * 0.08;
        vC += (bC - vC) * 0.08;
        km.mixLatent(la, lb, 0.42, lo);
        km.latentToLinear(lo, lin);
        pm.vividize(lin[0], lin[1], lin[2], vA + (uA - vA) * 0.35, vB + (uB - vB) * 0.35, vC + (uC - vC) * 0.35, o);
        h6 = fnv(fnv(fnv(h6, o[0]), o[1]), o[2]);
      }
    }
  }
  const edge = [pm.cbrtD(0), pm.cbrtD(NaN), pm.cbrtD(8), pm.cbrtD(0.125), pm.cbrtD(-27), pm.linearToByte(NaN), pm.linearToByte(-1), pm.linearToByte(2)].join(",");
  return { kmBytes: h1, vividBytes: h2, tintStrings: h3, kmLinearBits: h4, oklabBits: h5, chainBytes: h6, edge };
}
