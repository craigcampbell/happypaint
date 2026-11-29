// Painterly falling snow (docs/specs/advent.md 6.5). One fixed canvas under the
// nav, pointer-events none. Six soft, brushy flake sprites are painted once
// into small offscreen canvases (watercolor blobs, six-armed crystals, a dotted
// cluster, a feathery star), each a white core with a pale blue rim so it reads
// on cream as well as on the night sky. At most 70 flakes, 30 fps, paused when
// the tab is hidden, stopped on unmount. canvas.dataset.frames is a test hook.
import { useEffect, useRef } from "react";

const CORE = "rgba(255,255,255,0.95)";
const RIM = "rgba(110,150,190,0.55)";
const SPRITE = 64;

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function paint(kind, seed) {
  const c = document.createElement("canvas");
  c.width = c.height = SPRITE;
  const g = c.getContext("2d");
  const r = rng(seed);
  g.translate(SPRITE / 2, SPRITE / 2);
  g.lineCap = "round";
  if (kind === "blob") {
    for (let i = 0; i < 5; i++) {
      const x = (r() - 0.5) * 14, y = (r() - 0.5) * 14, rad = 9 + r() * 9;
      const grad = g.createRadialGradient(x, y, rad * 0.2, x, y, rad);
      grad.addColorStop(0, CORE);
      grad.addColorStop(0.7, "rgba(255,255,255,0.55)");
      grad.addColorStop(0.92, RIM);
      grad.addColorStop(1, "rgba(110,150,190,0)");
      g.globalAlpha = 0.45 + r() * 0.25;
      g.fillStyle = grad;
      g.beginPath();
      g.arc(x, y, rad, 0, Math.PI * 2);
      g.fill();
    }
    return c;
  }
  const stroke = (draw, width) => {
    g.strokeStyle = RIM; g.lineWidth = width + 2.6; draw();
    g.strokeStyle = CORE; g.lineWidth = width; draw();
  };
  if (kind === "dots") {
    const pts = Array.from({ length: 7 }, () => [(r() - 0.5) * 34, (r() - 0.5) * 34, 2.5 + r() * 3.5]);
    for (const [fill, grow] of [[RIM, 1.4], [CORE, 0]]) {
      g.fillStyle = fill;
      for (const [x, y, d] of pts) { g.beginPath(); g.arc(x, y, d + grow, 0, Math.PI * 2); g.fill(); }
    }
    return c;
  }
  const arms = kind === "star" ? 10 : 6;
  const draw = () => {
    for (let a = 0; a < arms; a++) {
      g.save();
      g.rotate((a / arms) * Math.PI * 2 + r() * 0.06);
      const len = kind === "star" ? 14 + r() * 13 : 25 + r() * 3;
      g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -len); g.stroke();
      if (kind === "crystal2") {
        g.beginPath(); g.moveTo(0, -len * 0.55); g.lineTo(-7, -len * 0.8); g.moveTo(0, -len * 0.55); g.lineTo(7, -len * 0.8); g.stroke();
      }
      g.restore();
    }
  };
  stroke(draw, kind === "star" ? 1.6 : 3.4);
  if (kind !== "star") {
    for (const [fill, grow] of [[RIM, 1.3], [CORE, 0]]) {
      g.fillStyle = fill;
      for (let a = 0; a < 6; a++) {
        const t = (a / 6) * Math.PI * 2;
        g.beginPath(); g.arc(Math.sin(t) * 26, -Math.cos(t) * 26, 2.6 + grow, 0, Math.PI * 2); g.fill();
      }
      g.beginPath(); g.arc(0, 0, 4 + grow, 0, Math.PI * 2); g.fill();
    }
  }
  return c;
}

export default function SeasonSnow({ paused = false }) {
  const ref = useRef(null);
  const control = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!ctx) return undefined;
    const sprites = [paint("blob", 3), paint("blob", 11), paint("crystal", 5), paint("crystal2", 9), paint("dots", 21), paint("star", 17)];
    const r = rng(Date.now() & 0xffff);
    let w = 0, h = 0, dpr = 1, flakes = [], raf = 0, last = 0, frames = 0, resizeTimer = 0;
    let running = false;
    let wantRun = true;

    const makeFlake = (top) => {
      const small = w < 600;
      const size = small ? 5 + r() * 9 : 6 + r() * 14;
      const k = (size - (small ? 5 : 6)) / (small ? 9 : 14);
      return {
        x: r() * w, y: top ? -size - r() * 40 : r() * h, size,
        speed: 14 + k * 28 + r() * 4, amp: 8 + r() * 16, period: 3 + r() * 4, phase: r() * Math.PI * 2,
        rot: r() * Math.PI * 2, spin: (r() - 0.5) * 0.6, alpha: 0.45 + r() * 0.45, sprite: sprites[Math.floor(r() * sprites.length)],
      };
    };
    const resize = () => {
      w = window.innerWidth; h = window.innerHeight;
      dpr = Math.min(1.5, window.devicePixelRatio || 1);
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      let count = Math.max(18, Math.min(70, Math.round((w * h) / 18000)));
      if ((navigator.hardwareConcurrency || 4) <= 2) count = Math.round(count / 2);
      while (flakes.length < count) flakes.push(makeFlake(false));
      flakes.length = count;
    };
    const frame = (t) => {
      raf = window.requestAnimationFrame(frame);
      if (last && t - last < 31) return; // ~30 fps
      const dt = Math.min(50, last ? t - last : 16) / 1000;
      last = t;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const seconds = t / 1000;
      for (const f of flakes) {
        f.y += f.speed * dt;
        f.rot += f.spin * dt;
        if (f.y - f.size > h) Object.assign(f, makeFlake(true));
        const x = f.x + Math.sin(seconds * (Math.PI * 2 / f.period) + f.phase) * f.amp;
        const cos = Math.cos(f.rot) * dpr, sin = Math.sin(f.rot) * dpr;
        ctx.setTransform(cos, sin, -sin, cos, x * dpr, f.y * dpr);
        ctx.globalAlpha = f.alpha;
        ctx.drawImage(f.sprite, -f.size / 2, -f.size / 2, f.size, f.size);
      }
      ctx.globalAlpha = 1;
      canvas.dataset.frames = String(++frames);
    };
    const start = () => {
      if (running || !wantRun || document.visibilityState === "hidden") return;
      running = true; last = 0;
      raf = window.requestAnimationFrame(frame);
    };
    const stop = () => {
      running = false;
      window.cancelAnimationFrame(raf);
    };
    const onVisibility = () => (document.visibilityState === "hidden" ? stop() : start());
    const onResize = () => { window.clearTimeout(resizeTimer); resizeTimer = window.setTimeout(resize, 150); };
    control.current = (pause) => {
      wantRun = !pause;
      if (pause) {
        stop();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      } else start();
    };
    resize();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("resize", onResize);
    start();
    return () => {
      stop();
      control.current = null;
      window.clearTimeout(resizeTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  useEffect(() => { control.current?.(paused); }, [paused]);

  return <canvas ref={ref} className="season-snow" aria-hidden="true" data-frames="0" />;
}
