/**
 * topology.js — animated SVG view of the agent network (no dependencies).
 */
const NS = 'http://www.w3.org/2000/svg';
const el = (name, attrs = {}, ...kids) => {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  for (const k of kids) if (k != null) n.append(k);
  return n;
};

const LAYOUT = {
  user: { x: 64, y: 58, io: true, label: 'Document' },
  guard: { x: 120, y: 208, glyph: 'G', lines: ['Privacy & Consent', 'Guard'], labelPos: 'below' },
  scout: { x: 320, y: 86, glyph: 'S', lines: ['Scout'], labelPos: 'above' },
  critic: { x: 320, y: 322, glyph: 'C', lines: ['Red-Team', 'Critic'], labelPos: 'below' },
  arbiter: { x: 520, y: 208, glyph: 'A', lines: ['Arbiter'], labelPos: 'above' },
  report: { x: 574, y: 360, io: true, label: 'Report' },
};
const R = 32;
const R_IO = 30;
const STATE_TEXT = { idle: 'IDLE', working: 'WORKING', waiting: 'WAITING', done: 'DONE', error: 'ERROR', retrying: 'RETRY' };

export function createTopology(svg, { edges }) {
  svg.replaceChildren();
  const defs = el('defs');
  defs.append(
    el('marker', { id: 'arrow', viewBox: '0 0 10 10', refX: '8', refY: '5', markerWidth: '6', markerHeight: '6', orient: 'auto-start-reverse' }, el('path', { d: 'M0 0 10 5 0 10z', class: 'arrow' })),
  );
  svg.append(defs);
  const gEdges = el('g', { class: 'edges' });
  const gNodes = el('g', { class: 'nodes' });
  const gPackets = el('g', { class: 'packets' });
  svg.append(gEdges, gNodes, gPackets);

  const radius = (id) => (LAYOUT[id].io ? R_IO : R);
  const pairKey = (a, b) => `${a}>${b}`;
  const have = new Set(edges.map((e) => pairKey(e.from, e.to)));
  const paths = new Map(); // "a>b" -> {path, el}

  for (const e of edges) {
    const A = LAYOUT[e.from];
    const B = LAYOUT[e.to];
    if (!A || !B) continue;
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const sx = A.x + ux * (radius(e.from) + 2);
    const sy = A.y + uy * (radius(e.from) + 2);
    const ex = B.x - ux * (radius(e.to) + 8);
    const ey = B.y - uy * (radius(e.to) + 8);
    const reverse = have.has(pairKey(e.to, e.from));
    const off = reverse ? (e.from < e.to ? 26 : -26) : 0;
    const nx = -uy;
    const ny = ux;
    const cx = (sx + ex) / 2 + nx * off * 2;
    const cy = (sy + ey) / 2 + ny * off * 2;
    const d = off ? `M${sx} ${sy} Q${cx} ${cy} ${ex} ${ey}` : `M${sx} ${sy} L${ex} ${ey}`;
    const path = el('path', { d, class: `edge ${e.kind || ''}`, 'marker-end': 'url(#arrow)', 'data-edge': pairKey(e.from, e.to) });
    gEdges.append(path);
    // label at the curve midpoint
    const mx = off ? 0.25 * sx + 0.5 * cx + 0.25 * ex : (sx + ex) / 2;
    const my = off ? 0.25 * sy + 0.5 * cy + 0.25 * ey : (sy + ey) / 2;
    const t = el('text', { x: mx + nx * 11, y: my + ny * 11 + 3, class: 'edge-label', 'text-anchor': 'middle' });
    t.textContent = e.message;
    gEdges.append(t);
    paths.set(pairKey(e.from, e.to), { path, len: path.getTotalLength?.() || len });
  }

  const nodes = {};
  for (const [id, n] of Object.entries(LAYOUT)) {
    const g = el('g', { class: `node state-idle ${n.io ? 'io' : 'agent'}`, 'data-agent': id, transform: `translate(${n.x} ${n.y})` });
    if (n.io) {
      g.append(el('rect', { x: -R_IO - 6, y: -17, width: (R_IO + 6) * 2, height: 34, rx: 10, class: 'body' }));
      const t = el('text', { class: 'io-label', 'text-anchor': 'middle', y: 5 });
      t.textContent = n.label;
      g.append(t);
      nodes[id] = { g, badge: null };
    } else {
      g.append(el('circle', { r: R + 7, class: 'ring' }), el('circle', { r: R, class: 'body' }));
      const gl = el('text', { class: 'glyph', 'text-anchor': 'middle', y: 9 });
      gl.textContent = n.glyph;
      g.append(gl);
      const above = n.labelPos === 'above';
      const baseY = above ? -R - 30 - (n.lines.length - 1) * 14 : R + 20;
      n.lines.forEach((ln, i) => {
        const t = el('text', { class: 'name', 'text-anchor': 'middle', y: baseY + i * 14 });
        t.textContent = ln;
        g.append(t);
      });
      const by = above ? -R - 12 : R + 20 + n.lines.length * 14 + 2;
      const bw = 62;
      const badgeG = el('g', { class: 'badge', transform: `translate(0 ${by})` });
      badgeG.append(el('rect', { x: -bw / 2, y: -10, width: bw, height: 16, rx: 8 }));
      const bt = el('text', { 'text-anchor': 'middle', y: 2 });
      bt.textContent = STATE_TEXT.idle;
      badgeG.append(bt);
      g.append(badgeG);
      nodes[id] = { g, badge: bt };
    }
    gNodes.append(g);
  }

  function setState(id, state) {
    const n = nodes[id];
    if (!n || n.io) return;
    n.g.setAttribute('class', `node agent state-${state}`);
    if (n.badge) n.badge.textContent = STATE_TEXT[state] || state.toUpperCase();
  }

  const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  function flash(id) {
    const n = nodes[id];
    if (!n) return;
    n.g.classList.add('hit');
    setTimeout(() => n.g.classList.remove('hit'), 450);
  }

  /**
   * Animate a packet between two nodes. kind: req | rep | sig | hand
   * Resolves when the animation ends (immediately when duration is 0).
   */
  function sendPacket(from, to, { kind = 'req', duration = 700, color } = {}) {
    let seg = paths.get(pairKey(from, to));
    let backwards = false;
    if (!seg) {
      seg = paths.get(pairKey(to, from));
      backwards = !!seg;
    }
    if (!seg) return Promise.resolve();
    seg.path.classList.add('hot');
    const done = () => {
      seg.path.classList.remove('hot');
      flash(backwards ? from : to);
    };
    if (!duration || reduced()) {
      setTimeout(done, 120);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const dot = el('circle', { r: kind === 'rep' ? 5 : 7, class: `packet ${kind}` });
      if (color) dot.style.fill = color;
      gPackets.append(dot);
      const t0 = performance.now();
      const step = (now) => {
        const p = Math.min(1, (now - t0) / duration);
        const k = backwards ? 1 - p : p;
        const pt = seg.path.getPointAtLength(seg.len * k);
        dot.setAttribute('cx', pt.x);
        dot.setAttribute('cy', pt.y);
        if (p < 1) requestAnimationFrame(step);
        else {
          dot.remove();
          done();
          resolve();
        }
      };
      requestAnimationFrame(step);
    });
  }

  function reset() {
    for (const id of Object.keys(nodes)) setState(id, 'idle');
    gPackets.replaceChildren();
    for (const { path } of paths.values()) path.classList.remove('hot');
  }

  return { setState, sendPacket, reset, nodes };
}
