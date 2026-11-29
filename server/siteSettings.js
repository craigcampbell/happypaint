// Site-wide switches an admin flips from /admin, kept in one small file:
//
//   DATA_DIR/.site-settings.json
//     { "version": 1, "publicRoomBots": false, "botsPaused": false, "seasonOverride": "auto" }
//
//   publicRoomBots  paint bots doodle in the featured public rooms (off by default)
//   botsPaused      every paint bot on the site stops at once
//   seasonOverride  the seasonal homepage (advent banner + snow): 'auto' follows
//                   each visitor's own date, 'on' / 'off' force it (server/advent.js)
//
// A missing or unreadable file means every switch is off (and the season is auto). A change is written
// to disk first (a temp file, then a rename) and only then becomes the value
// in memory, so a failed write never leaves the site in a state the file does
// not hold. Keys this module does not know are kept when it writes, so another
// feature can keep a switch of its own in the same file.

import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

const VERSION = 1;
const DEFAULTS = Object.freeze({ publicRoomBots: false, botsPaused: false, seasonOverride: 'auto' });
// Keys with a fixed list of values; every other key is a boolean.
const ENUMS = Object.freeze({ seasonOverride: Object.freeze(['auto', 'on', 'off']) });
const KEYS = Object.keys(DEFAULTS);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * createSiteSettings({ dataDir, onChange })
 *   get()        the switches: { publicRoomBots, botsPaused, seasonOverride }
 *   set(patch)   change any of them (booleans; seasonOverride one of its
 *                values). Saves first; throws when the file cannot be written,
 *                leaving memory as it was. Calls onChange(state, changedKeys)
 *                once when a value really changed.
 */
export function createSiteSettings({ dataDir, onChange = () => {} }) {
  const file = join(dataDir, '.site-settings.json');
  let state = { ...DEFAULTS };
  let others = {}; // keys in the file that belong to somebody else

  try {
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    if (!isPlainObject(stored)) {
      throw new Error('not an object');
    }
    for (const [key, value] of Object.entries(stored)) {
      if (Object.hasOwn(ENUMS, key)) {
        state[key] = ENUMS[key].includes(value) ? value : DEFAULTS[key];
      } else if (KEYS.includes(key)) {
        state[key] = value === true; // anything but true is off
      } else if (key !== 'version') {
        others[key] = value;
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn('[site-settings] could not read the settings file; every switch is off');
    }
    state = { ...DEFAULTS };
    others = {};
  }

  function persist(next) {
    mkdirSync(dataDir, { recursive: true });
    const temp = `${file}.${randomBytes(8).toString('hex')}.tmp`;
    let fd;
    try {
      fd = openSync(temp, 'wx', 0o600);
      writeFileSync(fd, JSON.stringify({ version: VERSION, ...others, ...next }));
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      renameSync(temp, file);
    } finally {
      if (fd !== undefined) {
        closeSync(fd);
      }
      try {
        unlinkSync(temp);
      } catch {
        // Renamed into place, or never created.
      }
    }
  }

  function get() {
    return { ...state };
  }

  function set(patch) {
    if (!isPlainObject(patch)) {
      throw new TypeError('site settings: a patch is an object');
    }
    const next = { ...state };
    for (const key of KEYS) {
      if (Object.hasOwn(patch, key)) {
        if (Object.hasOwn(ENUMS, key)) {
          if (!ENUMS[key].includes(patch[key])) {
            throw new TypeError(`site settings: ${key} is one of ${ENUMS[key].join(', ')}`);
          }
        } else if (typeof patch[key] !== 'boolean') {
          throw new TypeError(`site settings: ${key} is true or false`);
        }
        next[key] = patch[key];
      }
    }
    const changed = KEYS.filter((key) => next[key] !== state[key]);
    if (changed.length === 0) {
      return get(); // nothing changed: nothing to save, nobody to tell
    }
    persist(next); // throws when the disk says no; memory is untouched then
    state = next;
    try {
      onChange(get(), changed);
    } catch (error) {
      console.error(`[site-settings] a listener failed: ${error && error.message ? error.message : error}`);
    }
    return get();
  }

  return { get, set };
}
