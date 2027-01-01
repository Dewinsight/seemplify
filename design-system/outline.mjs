// The soft shape and the rounded strokes that every mark and icon is drawn with.

/** A closed soft outline on a 48 grid. waves: [count, depth, turn in degrees]. */
export function outline({ rx = 20.5, ry = 20.5, power = 2, waves = [], cy = 24, steps = 48 }) {
  const points = Array.from({ length: steps }, (_, i) => {
    const t = (i / steps) * Math.PI * 2;
    const c = Math.cos(t), s = Math.sin(t);
    const base = (Math.abs(c / rx) ** power + Math.abs(s / ry) ** power) ** (-1 / power);
    const r = base * waves.reduce((sum, [n, depth, turn]) => sum + depth * Math.cos(n * (t - (turn * Math.PI) / 180)), 1);
    return [24 + r * c, cy + r * s];
  });
  const f = (n) => n.toFixed(2).replace(/\.?0+$/, '');
  const at = (i) => points[(i + steps) % steps];
  let d = `M${f(at(0)[0])} ${f(at(0)[1])}`;
  for (let i = 0; i < steps; i += 1) {
    const [a, b, c, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    d += `C${[b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (e[0] - b[0]) / 6, c[1] - (e[1] - b[1]) / 6, c[0], c[1]].map(f).join(' ')}`;
  }
  return `${d}Z`;
}

export const bar = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.min(w, h) / 2}"/>`;
export const line = (d, w = 4) => `<path d="${d}" fill="none" stroke="#000" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
