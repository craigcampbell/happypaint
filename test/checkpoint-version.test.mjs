import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkpointRendererVersion, CHECKPOINT_RENDERER_FILES } from '../server/checkpointVersion.js';
import { checkpointLayersKey } from '../src/utils/checkpointFormat.js';

test('checkpoint layer key tracks only ordered render state', () => {
  const a = [{ id: 'L0', visible: true, opacity: 1, name: 'A', locked: false }];
  assert.equal(checkpointLayersKey(a), checkpointLayersKey([{ ...a[0], name: 'B', locked: true }]));
  assert.notEqual(checkpointLayersKey(a), checkpointLayersKey([{ ...a[0], opacity: 0.5 }]));
});

test('checkpoint renderer fingerprint is a stable, source-derived SHA256', () => {
  const a = checkpointRendererVersion();
  assert.match(a, /^[a-f0-9]{64}$/);
  assert.equal(checkpointRendererVersion(), a);
  assert(CHECKPOINT_RENDERER_FILES.includes('src/utils/mixMap.js'));
  assert(CHECKPOINT_RENDERER_FILES.includes('src/utils/opReplay.js'));
  assert(CHECKPOINT_RENDERER_FILES.includes('src/utils/brushes.js'));
  assert(CHECKPOINT_RENDERER_FILES.includes('src/utils/paintMix.js'));
  assert(CHECKPOINT_RENDERER_FILES.includes('src/utils/srgbTables.js'));
});

// The checkpoint page is served ONLY the listed files (server/checkpointRenderer.mjs),
// so a renderer module imported by any of them but missing from the list makes
// every checkpoint render fail. Walk the static relative imports of the page's
// entry modules (read from the renderer's own `import('/m/...')` calls) and
// require every file reached to be listed.
const ROOT = fileURLToPath(new URL('../', import.meta.url));

function checkpointImportClosure() {
  const page = readFileSync(join(ROOT, 'server/checkpointRenderer.mjs'), 'utf8');
  const entries = [...page.matchAll(/import\(\s*['"]\/m\/([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
  assert(entries.length >= 3, 'found the checkpoint page entry modules');
  const seen = new Set();
  const walk = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const src = readFileSync(join(ROOT, rel), 'utf8');
    for (const m of src.matchAll(/(?:^|\n)\s*(?:import|export)[^'"]*?from\s*["'](\.{1,2}\/[^"']+)["']/g)) {
      let next = posix.normalize(posix.join(posix.dirname(rel), m[1]));
      if (!next.endsWith('.js')) next += '.js';
      walk(next);
    }
  };
  entries.forEach(walk);
  return { entries, closure: [...seen] };
}

test('every module the checkpoint page imports is in CHECKPOINT_RENDERER_FILES', () => {
  const { entries, closure } = checkpointImportClosure();
  for (const e of ['src/utils/opReplay.js', 'src/utils/layers.js', 'src/utils/checkpointFormat.js']) {
    assert(entries.includes(e), `entry ${e}`);
  }
  assert(closure.includes('src/utils/brushes.js'), 'the walk reaches the brush engine');
  assert(closure.includes('src/utils/pigment.js'), 'the walk reaches pigment.js');
  const missing = closure.filter((f) => !CHECKPOINT_RENDERER_FILES.includes(f));
  assert.deepEqual(missing, [], `imported by the checkpoint page but not served to it: ${missing.join(', ')}`);
});
