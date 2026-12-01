// A small WebSocket client for the after-deploy checks (independent of the test harness).
import { WebSocket } from 'ws';
import { gunzipSync } from 'node:zlib';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const isBot = (id) => typeof id === 'string' && id.startsWith('bot:');

let seq = 0;
// A fresh private room code (8 letters/digits) that no person is using.
export function code(prefix = 'T') {
  seq += 1;
  return `${prefix}${Date.now().toString(36).slice(-4)}${seq}`.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

export class Client {
  constructor(base, room, opts = {}) {
    this.base = base.replace(/^http/, 'ws');
    this.room = room;
    this.opts = opts;
    this.messages = [];
    this.waiters = [];
    this.closed = false;
    this.closeInfo = null;
    this.label = opts.name || 'client';
  }

  connect({ timeoutMs = 6000 } = {}) {
    const params = new URLSearchParams();
    params.set('room', this.room);
    params.set('gz', '1');
    this.ws = new WebSocket(`${this.base}/ws?${params.toString()}`);
    this.ws.on('message', (raw, isBinary) => {
      let msg;
      try {
        msg = JSON.parse(isBinary ? gunzipSync(raw).toString('utf8') : raw.toString());
      } catch {
        return;
      }
      this.messages.push(msg);
      this.drain();
    });
    this.ws.on('close', (c, reason) => {
      this.closed = true;
      this.closeInfo = { code: c, reason: reason ? reason.toString() : '' };
      this.drain();
    });
    this.ws.on('error', () => {});
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.label}: connect timed out`)), timeoutMs);
      this.ws.once('open', () => {
        const auth = { type: 'auth', token: null };
        if (this.opts.userKey) auth.userKey = this.opts.userKey;
        this.ws.send(JSON.stringify(auth));
        this.waitFor((m) => ['connected', 'room_blocked', 'signin_required'].includes(m.type), { timeoutMs, label: 'connected' })
          .then((m) => { clearTimeout(timer); resolve(m); })
          .catch((e) => { clearTimeout(timer); reject(e); });
      });
      this.ws.once('error', (err) => { clearTimeout(timer); reject(new Error(`${this.label}: socket error ${err.message}`)); });
    });
  }

  drain() {
    for (const waiter of [...this.waiters]) {
      let hit = null;
      for (let i = waiter.from; i < this.messages.length; i += 1) {
        if (waiter.test(this.messages[i], i)) { hit = this.messages[i]; break; }
      }
      waiter.from = this.messages.length;
      if (hit) {
        clearTimeout(waiter.timer);
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        waiter.resolve(hit);
      } else if (this.closed) {
        clearTimeout(waiter.timer);
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        waiter.reject(new Error(`${this.label}: socket closed while waiting for ${waiter.label} (${JSON.stringify(this.closeInfo)})`));
      }
    }
  }

  // Resolve with the first message (from index `from`, default: all so far) passing `test`.
  waitFor(test, { timeoutMs = 8000, label = 'a message', from = 0 } = {}) {
    return new Promise((resolve, reject) => {
      const waiter = { test, resolve, reject, label, from };
      waiter.timer = setTimeout(() => {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        reject(new Error(`${this.label}: timed out after ${timeoutMs} ms waiting for ${label}`));
      }, timeoutMs);
      this.waiters.push(waiter);
      this.drain();
    });
  }

  send(message) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(message));
  }

  bots(action) { this.send({ type: 'bots', action }); }
  last(type) { for (let i = this.messages.length - 1; i >= 0; i -= 1) if (this.messages[i].type === type) return this.messages[i]; return null; }
  close() {
    return new Promise((resolve) => {
      if (!this.ws || this.closed) { resolve(); return; }
      this.ws.once('close', () => resolve());
      try { this.ws.close(); } catch { resolve(); }
      setTimeout(resolve, 1500);
    });
  }
}
