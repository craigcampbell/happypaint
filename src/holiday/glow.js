// The bulbs' glow (docs/specs/holiday.md 3.2): soft halos painted once into three
// canvases, a third of the bulbs each, whose opacity the CSS twinkles out of step,
// like a chaser string. Three layers for the compositor, not one per bulb.
const TWINKLE = [['2.6s', '0s'], ['3.1s', '-1.1s'], ['3.5s', '-2.3s']];

// glows: [{ at: [x, y], size, colour }] in the container's px; width x height the band
// they are painted in, from the container's top (so the layers are no bigger than needed).
export function paintGlows(container, before, glows, width, height) {
  for (const old of container.querySelectorAll('.xmas-glows')) old.remove();
  const layers = TWINKLE.map(([d, t], group) => {
    const canvas = document.createElement('canvas');
    canvas.className = 'xmas-glows';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    canvas.style.height = height + 'px';
    canvas.style.setProperty('--d', d);
    canvas.style.setProperty('--t', t);
    const ctx = canvas.getContext('2d');
    glows.forEach((glow, index) => {
      if (index % TWINKLE.length !== group || !ctx) return;
      const [x, y] = glow.at;
      const r = glow.size / 2;
      const fill = ctx.createRadialGradient(x, y, 0, x, y, r);
      fill.addColorStop(0, glow.colour);
      fill.addColorStop(0.68, glow.colour + '00');
      ctx.fillStyle = fill;
      ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
    });
    return canvas;
  });
  before.before(...layers);
}
