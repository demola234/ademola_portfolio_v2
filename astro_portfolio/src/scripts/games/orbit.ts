// Orbit — a one-button arcade game.
//
// A dot circles the centre on one of the rings. Tap (or press space) to hop
// to the next ring; ↑/↓ pick a direction. Dodge the red arcs, collect the
// green sparks. The game moves through levels: a third ring appears, arcs
// start to drift, and rare pickups show up (gold sparks, shields).
//
// Modes: "endless" is random every run; "daily" uses a seed from today's UTC
// date, so everyone gets the same run that day.

const TAU = Math.PI * 2;
import { store, type Game } from './common';
import { tone, isMuted, setMuted } from './sound';

const BEST_KEY = 'orbit:best';
const DAILY_KEY = 'orbit:daily:';
const SHARE_URL = 'https://demola.dev/?play=orbit';

// Geometry as fractions of the canvas size.
const RADII_2 = [0.25, 0.37];
const RADII_3 = [0.14, 0.25, 0.37];
const GAP = 0.11;
const PLAYER_R = 0.017;

// Difficulty in stages, reached by score.
const LEVELS = [
  { at: 0, speed: 1.2, spawn: 1.45, maxArcs: 3, len: [0.3, 0.45], rings: 2, spin: 0 },
  { at: 5, speed: 1.55, spawn: 1.2, maxArcs: 4, len: [0.3, 0.5], rings: 2, spin: 0 },
  { at: 10, speed: 1.8, spawn: 1.0, maxArcs: 6, len: [0.3, 0.55], rings: 3, spin: 0 },
  { at: 18, speed: 2.1, spawn: 0.85, maxArcs: 7, len: [0.35, 0.6], rings: 3, spin: 0.22 },
  { at: 30, speed: 2.45, spawn: 0.72, maxArcs: 9, len: [0.35, 0.65], rings: 3, spin: 0.3 },
  { at: 45, speed: 2.8, spawn: 0.6, maxArcs: 10, len: [0.4, 0.7], rings: 3, spin: 0.38 },
] as const;

type Arc = { a: number; len: number; ring: number; born: number; ttl: number; spin: number; near?: boolean };
type Pickup = { kind: 'spark' | 'gold' | 'shield'; a: number; ring: number; born: number; ttl: number };
type Particle = { x: number; y: number; vx: number; vy: number; life: number; max: number; color: string; r: number };
type Popup = { text: string; x: number; y: number; born: number; color: string };
type Wave = { r: number; born: number; color: string };

const mod = (x: number, m: number) => ((x % m) + m) % m;

// Small seeded PRNG so the daily run is the same for everyone.
function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const today = () => new Date().toISOString().slice(0, 10);
const hash = (s: string) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7);

// ── sound ───────────────────────────────────────────────────────────────
const sfx = {
  hop: () => tone(620, 0.05, 'sine', 0.035, 480),
  spark: (combo: number) => { const f = 660 * Math.pow(1.12, Math.min(combo - 1, 6)); tone(f, 0.08, 'triangle', 0.05); tone(f * 1.5, 0.1, 'triangle', 0.04, undefined, 0.05); },
  gold: () => [880, 1109, 1319, 1760].forEach((f, i) => tone(f, 0.12, 'triangle', 0.04, undefined, i * 0.05)),
  near: () => tone(1500, 0.09, 'sine', 0.03, 2200),
  shield: () => { tone(440, 0.2, 'sine', 0.04, 880); tone(660, 0.2, 'sine', 0.03, 1320, 0.04); },
  shieldBreak: () => tone(900, 0.25, 'square', 0.025, 200),
  crash: () => { tone(220, 0.45, 'sawtooth', 0.05, 40); tone(110, 0.5, 'square', 0.03, 30, 0.02); },
  level: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.14, 'triangle', 0.04, undefined, i * 0.07)),
};

export function mount(root: HTMLElement): Game {
  root.replaceChildren();
  const canvas = document.createElement('canvas');
  canvas.className = 'orbit-canvas';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Orbit game. Press space or tap to hop between rings.');
  const live = document.createElement('p');
  live.className = 'sr-only';
  live.setAttribute('aria-live', 'polite');

  // Controls under the canvas: mode, sound, share.
  const bar = document.createElement('div');
  bar.className = 'orbit-bar';
  const modes = document.createElement('div');
  modes.className = 'gz-seg';
  modes.setAttribute('role', 'group');
  modes.setAttribute('aria-label', 'Mode');
  const mk = (label: string) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'gz-seg__opt';
    b.textContent = label;
    return b;
  };
  const endlessBtn = mk('endless');
  const dailyBtn = mk('daily');
  modes.append(endlessBtn, dailyBtn);
  const right = document.createElement('div');
  right.className = 'orbit-right';
  const shareBtn = mk('share score');
  shareBtn.className = 'btn btn-sm';
  right.append(shareBtn);
  bar.append(modes, right);
  root.append(canvas, bar, live);
  const ctx = canvas.getContext('2d')!;

  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const C = {
    ink: v('--text-1', '#f4f4f3'),
    ink2: v('--text-2', '#f4f4f399'),
    dim: v('--text-3', '#f4f4f373'),
    faint: v('--line', '#f4f4f31a'),
    danger: v('--fail', '#ec6f5a'),
    good: v('--ok', '#3fbf75'),
    // Glaze: colour means status, so the rare gold spark is drawn in ink.
    gold: v('--text-1', '#f4f4f3'),
    sans: v('--font-sans', 'system-ui, sans-serif'),
    mono: v('--font-mono', 'ui-monospace, monospace'),
  };

  // ── sizing ────────────────────────────────────────────────────────────
  let S = 0;
  let dpr = 1;
  function resize() {
    S = Math.max(root.clientWidth, 200);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(S * dpr);
    canvas.height = Math.round(S * dpr);
    canvas.style.width = canvas.style.height = `${S}px`;
    draw();
  }
  const ro = new ResizeObserver(resize);

  // ── state ─────────────────────────────────────────────────────────────
  let mode: 'endless' | 'daily' = 'endless';
  let rand = Math.random;
  const rnd = (lo: number, hi: number) => lo + rand() * (hi - lo);
  const fx = (lo: number, hi: number) => lo + Math.random() * (hi - lo); // visuals only, never seeded

  let state: 'ready' | 'play' | 'dead' | 'over' = 'ready';
  let t = 0; // game seconds since run start
  let clock = 0; // real seconds, for visual effects
  let angle = -Math.PI / 2;
  let radii: number[] = [...RADII_2];
  let ringBorn = -10; // when the third ring appeared
  let ring = 1;
  let ringPos = 1;
  let hopDir = -1;
  let lastHop = -10;
  let fromRing = 1;
  let speed = 1.2;
  let level = 0;
  let score = 0;
  let combo = 0;
  let lastSpark = -10;
  let shield = false;
  let invuln = 0;
  let slow = 0; // slow-motion seconds left
  let arcs: Arc[] = [];
  let pickups: Pickup[] = [];
  let particles: Particle[] = [];
  let popups: Popup[] = [];
  let waves: Wave[] = [];
  let trail: { x: number; y: number }[] = [];
  let spawnIn = 1.4;
  let shake = 0;
  let deadAt = 0;
  let pulse = 0;
  let levelFlash = 0;
  let levelText = '';
  let raf = 0;
  let last = 0;
  let copied = 0;

  const bestKey = () => (mode === 'daily' ? DAILY_KEY + today() : BEST_KEY);
  let best = 0;
  const loadBest = () => { best = Number(store.get(bestKey()) ?? 0) || 0; };
  loadBest();

  const radiusAt = (pos: number) => {
    const i = Math.max(0, Math.min(radii.length - 1, pos));
    const lo = Math.floor(i), hi = Math.min(lo + 1, radii.length - 1);
    return radii[lo] + (radii[hi] - radii[lo]) * (i - lo);
  };
  const playerR = () => radiusAt(ringPos);
  const pos = (a: number, r: number) => ({ x: 0.5 + Math.cos(a) * r, y: 0.5 + Math.sin(a) * r });
  const ahead = (a: number) => mod(a - angle, TAU);
  const L = () => LEVELS[level];

  function reset() {
    rand = mode === 'daily' ? mulberry32(hash(today())) : Math.random;
    t = 0; angle = -Math.PI / 2; radii = [...RADII_2]; ringBorn = -10;
    ring = 1; ringPos = 1; hopDir = -1; lastHop = -10; fromRing = 1;
    speed = LEVELS[0].speed; level = 0; score = 0; combo = 0; lastSpark = -10;
    shield = false; invuln = 0; slow = 0;
    arcs = []; pickups = []; particles = []; popups = []; waves = []; trail = [];
    spawnIn = 1.4; shake = 0; pulse = 0; levelFlash = 0;
    loadBest();
  }

  // ── spawning ──────────────────────────────────────────────────────────
  function overlaps(a1: number, l1: number, a2: number, l2: number, pad: number) {
    return mod(a2 - (a1 - pad), TAU) < l1 + 2 * pad || mod(a1 - (a2 - pad), TAU) < l2 + 2 * pad;
  }

  function spawnArc() {
    const lv = L();
    if (arcs.length >= lv.maxArcs) return;
    const switchRoom = speed * 0.35 + 0.3; // radians needed to hop rings
    for (let tries = 0; tries < 14; tries++) {
      const len = rnd(lv.len[0], lv.len[1]);
      const a = mod(angle + rnd(1.1, TAU - 0.6), TAU);
      const r = Math.floor(rand() * radii.length);
      if (ahead(a) < 1.0) continue;
      if (arcs.some((o) => o.ring === r && overlaps(a, len, o.a, o.len, 0.15))) continue;
      // Always leave at least one ring open around this arc.
      const blocked = new Set(arcs.filter((o) => o.ring !== r && overlaps(a, len, o.a, o.len, switchRoom)).map((o) => o.ring));
      if (blocked.size >= radii.length - 1) continue;
      if (pickups.some((p) => p.ring === r && overlaps(a, len, p.a, 0, 0.2))) continue;
      const spin = lv.spin && rand() < 0.4 ? (rand() < 0.5 ? -1 : 1) * rnd(lv.spin * 0.5, lv.spin) : 0;
      arcs.push({ a, len, ring: r, born: t, ttl: rnd(4.5, 7.5), spin });
      return;
    }
  }

  function spawnPickup(kind: Pickup['kind'], ttl: number) {
    for (let tries = 0; tries < 20; tries++) {
      const a = mod(angle + rnd(1.3, TAU - 0.8), TAU);
      const r = Math.floor(rand() * radii.length);
      if (arcs.some((o) => o.ring === r && overlaps(o.a, o.len, a, 0, 0.25))) continue;
      if (pickups.some((p) => p.ring === r && Math.abs(mod(p.a - a + Math.PI, TAU) - Math.PI) < 0.4)) continue;
      pickups.push({ kind, a, ring: r, born: t, ttl });
      return;
    }
  }

  // Arcs warn for a moment before they become solid, and fade out harmlessly.
  const WARN = 0.55;
  const FADE = 0.4;
  const solid = (o: Arc) => t - o.born > WARN && t - o.born < o.ttl - FADE;

  // ── effects ───────────────────────────────────────────────────────────
  function burst(x: number, y: number, color: string, n: number, power: number) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU;
      const s = fx(0.1, 1) * power;
      const max = fx(0.4, 0.9);
      particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: max, max, color, r: fx(0.003, 0.007) });
    }
  }
  const popup = (text: string, p: { x: number; y: number }, color: string) =>
    popups.push({ text, x: p.x, y: p.y, born: clock, color });
  const wave = (r: number, color: string) => waves.push({ r, born: clock, color });

  // ── rules ─────────────────────────────────────────────────────────────
  function hop(dir?: 1 | -1) {
    let d = dir ?? hopDir;
    if (ring + d < 0 || ring + d >= radii.length) {
      if (dir) return; // explicit direction into a wall does nothing
      d = -d as 1 | -1;
    }
    hopDir = d as 1 | -1;
    fromRing = ring;
    ring += d;
    lastHop = t;
    sfx.hop();
  }

  function addScore(n: number, at: { x: number; y: number }, color: string, label?: string) {
    score += n;
    pulse = 1;
    popup(label ?? `+${n}`, at, color);
    live.textContent = `Score ${score}`;
    while (level < LEVELS.length - 1 && score >= LEVELS[level + 1].at) levelUp();
  }

  function levelUp() {
    level += 1;
    levelFlash = 1;
    levelText = `level ${level + 1}`;
    sfx.level();
    if (L().rings === 3 && radii.length === 2) {
      // A new inner ring: shift every ring index up by one.
      radii = [...RADII_3];
      ringBorn = clock;
      ring += 1; ringPos += 1; fromRing += 1;
      for (const o of arcs) o.ring += 1;
      for (const p of pickups) p.ring += 1;
      levelText = `level ${level + 1} · new ring`;
    } else if (L().spin && !LEVELS[level - 1].spin) {
      levelText = `level ${level + 1} · arcs drift`;
    }
    for (const r of radii) wave(r, C.ink);
  }

  function collect(p: Pickup) {
    const at = pos(p.a, radii[p.ring]);
    if (p.kind === 'shield') {
      shield = true;
      sfx.shield();
      burst(at.x, at.y, C.ink, 14, 0.25);
      popup('shield', at, C.ink);
      return;
    }
    combo = t - lastSpark < 3 ? combo + 1 : 1;
    lastSpark = t;
    const base = p.kind === 'gold' ? 3 : 1;
    const pts = base * Math.min(combo, 5);
    if (p.kind === 'gold') sfx.gold(); else sfx.spark(combo);
    burst(at.x, at.y, p.kind === 'gold' ? C.gold : C.good, p.kind === 'gold' ? 24 : 14, 0.28);
    wave(radii[p.ring], p.kind === 'gold' ? C.gold : C.good);
    addScore(pts, at, p.kind === 'gold' ? C.gold : C.good, combo > 1 ? `+${pts} ×${combo}` : undefined);
    speed = Math.min(L().speed + (score - L().at) * 0.02, 3.4);
  }

  function hit(o: Arc, p: { x: number; y: number }) {
    if (invuln > 0) return;
    if (shield) {
      shield = false;
      invuln = 1;
      arcs = arcs.filter((x) => x !== o);
      shake = 0.5;
      sfx.shieldBreak();
      burst(p.x, p.y, C.ink, 22, 0.4);
      popup('shield broke', p, C.ink2);
      return;
    }
    die(p);
  }

  function die(p: { x: number; y: number }) {
    state = 'dead';
    deadAt = performance.now();
    shake = 1;
    slow = 0;
    sfx.crash();
    burst(p.x, p.y, C.danger, 40, 0.5);
    burst(p.x, p.y, C.ink, 16, 0.35);
    if (score > best) { best = score; store.set(bestKey(), String(best)); }
    live.textContent = `Game over. Score ${score}. Best ${best}.`;
    shareBtn.disabled = false;
    setTimeout(() => { if (state === 'dead') state = 'over'; }, 700);
  }

  // ── update ────────────────────────────────────────────────────────────
  function update(realDt: number) {
    clock += realDt;
    for (const p of particles) {
      p.x += p.vx * realDt; p.y += p.vy * realDt;
      p.vx *= 0.96; p.vy *= 0.96;
      p.life -= realDt;
    }
    particles = particles.filter((p) => p.life > 0);
    popups = popups.filter((p) => clock - p.born < 0.9);
    waves = waves.filter((w) => clock - w.born < 0.7);
    shake = Math.max(0, shake - realDt * 2.5);
    pulse = Math.max(0, pulse - realDt * 3);
    levelFlash = Math.max(0, levelFlash - realDt * 0.6);
    copied = Math.max(0, copied - realDt);

    if (state === 'ready') { angle = mod(angle + 0.9 * realDt, TAU); return; }
    if (state !== 'play') return;

    // Slow motion after a near miss eases back to full speed.
    slow = Math.max(0, slow - realDt);
    const dt = realDt * (slow > 0 ? 0.35 + 0.65 * (1 - slow / 0.45) : 1);
    t += dt;
    invuln = Math.max(0, invuln - dt);
    angle = mod(angle + speed * dt, TAU);
    ringPos += (ring - ringPos) * Math.min(1, dt * 16);

    const pr = playerR();
    const p = pos(angle, pr);
    trail.push(p);
    if (trail.length > 18) trail.shift();

    for (const o of arcs) o.a = mod(o.a + o.spin * dt, TAU);
    arcs = arcs.filter((o) => t - o.born < o.ttl);
    pickups = pickups.filter((k) => t - k.born < k.ttl);

    spawnIn -= dt;
    if (spawnIn <= 0) { spawnArc(); spawnIn = L().spawn; }
    if (!pickups.some((k) => k.kind === 'spark')) spawnPickup('spark', 99);
    if (level >= 1 && !pickups.some((k) => k.kind === 'gold') && rand() < dt * 0.05) spawnPickup('gold', 3);
    if (level >= 2 && !shield && !pickups.some((k) => k.kind === 'shield') && rand() < dt * 0.045) spawnPickup('shield', 5);

    // Pickups
    for (const k of [...pickups]) {
      const d = Math.min(ahead(k.a), TAU - ahead(k.a));
      if (d < 0.11 && Math.abs(pr - radii[k.ring]) < GAP * 0.4) {
        pickups = pickups.filter((x) => x !== k);
        collect(k);
      }
    }

    // Collisions and near misses
    const pad = PLAYER_R / pr;
    for (const o of arcs) {
      if (!solid(o)) continue;
      const d = mod(angle - o.a, TAU);
      const inside = d < o.len + pad || d > TAU - pad;
      if (!inside) continue;
      if (Math.abs(pr - radii[o.ring]) < GAP * 0.32) return hit(o, p);
      // Just hopped off this arc's ring as it arrived: a near miss.
      if (!o.near && o.ring === fromRing && t - lastHop < 0.25 && d < 0.35) {
        o.near = true;
        slow = 0.45;
        sfx.near();
        addScore(1, p, C.ink, 'close! +1');
      }
    }
    if (t - lastSpark > 3) combo = 0;
  }

  // ── draw ──────────────────────────────────────────────────────────────
  function arcPath(a: number, len: number, r: number) {
    ctx.beginPath();
    ctx.arc(0.5 * S, 0.5 * S, r * S, a, a + len);
  }

  function centre(lines: { text: string; size: number; color: string; font?: string; dy: number }[]) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const l of lines) {
      ctx.fillStyle = l.color;
      ctx.font = `${l.font === 'mono' ? '' : '500 '}${S * l.size}px ${l.font === 'mono' ? C.mono : C.sans}`;
      ctx.fillText(l.text, 0.5 * S, 0.5 * S + l.dy * S);
    }
  }

  function draw() {
    if (!S) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, S, S);
    if (shake > 0) {
      const k = shake * shake * S * 0.02;
      ctx.translate(fx(-k, k), fx(-k, k));
    }

    // Rings; the one you're on glows.
    radii.forEach((r, i) => {
      const appear = radii.length === 3 && i === 0 ? Math.min(1, (clock - ringBorn) / 0.6) : 1;
      const onIt = state === 'play' && Math.abs(ringPos - i) < 0.5;
      ctx.globalAlpha = appear;
      ctx.lineWidth = onIt ? 2 : 1;
      ctx.strokeStyle = onIt ? '#f4f4f340' : C.faint;
      ctx.beginPath();
      ctx.arc(0.5 * S, 0.5 * S, r * S * (0.6 + 0.4 * appear), 0, TAU);
      ctx.stroke();
    });
    ctx.globalAlpha = 1;

    // Waves from pickups and level-ups
    for (const w of waves) {
      const k = (clock - w.born) / 0.7;
      ctx.globalAlpha = (1 - k) * 0.5;
      ctx.strokeStyle = w.color;
      ctx.lineWidth = 2 * (1 - k) + 0.5;
      ctx.beginPath();
      ctx.arc(0.5 * S, 0.5 * S, w.r * S * (1 + k * 0.12), 0, TAU);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Arcs
    ctx.lineCap = 'round';
    for (const o of arcs) {
      const age = t - o.born;
      const r = radii[o.ring];
      if (age < WARN) {
        ctx.globalAlpha = 0.25 + 0.25 * Math.sin(age * 30);
        ctx.lineWidth = 2;
        ctx.setLineDash([3, 5]);
        ctx.strokeStyle = C.danger;
        arcPath(o.a, o.len, r);
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        const out = Math.max(0, Math.min(1, (o.ttl - age) / FADE));
        const grow = Math.min(1, (age - WARN) / 0.15);
        ctx.globalAlpha = solid(o) ? 1 : out * 0.5;
        ctx.lineWidth = GAP * S * 0.34 * grow;
        ctx.strokeStyle = C.danger;
        arcPath(o.a, o.len, r);
        ctx.stroke();
        if (o.spin && solid(o)) {
          // Drifting arcs carry a small tick showing their direction.
          const tip = pos(o.spin > 0 ? o.a + o.len + 0.07 : o.a - 0.07, r);
          ctx.fillStyle = C.danger;
          ctx.beginPath();
          ctx.arc(tip.x * S, tip.y * S, S * 0.005, 0, TAU);
          ctx.fill();
        }
      }
    }
    ctx.globalAlpha = 1;

    // Pickups
    for (const k of pickups) {
      const p = pos(k.a, radii[k.ring]);
      const appear = Math.min(1, (t - k.born) / 0.3);
      const leaving = k.ttl < 50 ? Math.min(1, (k.ttl - (t - k.born)) / 0.6) : 1;
      const blink = leaving < 1 ? (Math.sin(clock * 30) > 0 ? 1 : 0.4) : 1;
      const a = appear * blink;
      const throb = 1 + Math.sin(clock * 6) * 0.15;
      if (k.kind === 'shield') {
        ctx.globalAlpha = a;
        ctx.strokeStyle = C.ink;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x * S, p.y * S, S * 0.018 * throb, 0, TAU);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(p.x * S, p.y * S, S * 0.006, 0, TAU);
        ctx.fillStyle = C.ink;
        ctx.fill();
      } else {
        const color = k.kind === 'gold' ? C.gold : C.good;
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.18 * a;
        ctx.beginPath();
        ctx.arc(p.x * S, p.y * S, S * (k.kind === 'gold' ? 0.038 : 0.03) * throb * appear, 0, TAU);
        ctx.fill();
        ctx.globalAlpha = a;
        ctx.beginPath();
        ctx.arc(p.x * S, p.y * S, S * (k.kind === 'gold' ? 0.014 : 0.011) * appear, 0, TAU);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    // Player: trail, dot, shield halo, hop direction
    if (state === 'play' || state === 'ready') {
      for (let i = 0; i < trail.length; i++) {
        const p = trail[i];
        const k = i / trail.length;
        ctx.globalAlpha = k * (slow > 0 ? 0.6 : 0.35);
        ctx.fillStyle = C.ink;
        ctx.beginPath();
        ctx.arc(p.x * S, p.y * S, PLAYER_R * S * k, 0, TAU);
        ctx.fill();
      }
      const p = pos(angle, state === 'ready' ? RADII_2[1] : playerR());
      const blink = invuln > 0 && Math.sin(clock * 40) < 0 ? 0.3 : 1;
      ctx.globalAlpha = blink;
      ctx.fillStyle = C.ink;
      ctx.beginPath();
      ctx.arc(p.x * S, p.y * S, PLAYER_R * S, 0, TAU);
      ctx.fill();
      if (shield) {
        ctx.strokeStyle = C.ink;
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = 0.6 + 0.3 * Math.sin(clock * 5);
        ctx.beginPath();
        ctx.arc(p.x * S, p.y * S, PLAYER_R * S * 2, 0, TAU);
        ctx.stroke();
      }
      if (state === 'play' && radii.length === 3) {
        // Which way a tap will hop
        const next = ring + hopDir < 0 || ring + hopDir >= radii.length ? -hopDir : hopDir;
        const tip = pos(angle, playerR() + next * 0.035);
        ctx.globalAlpha = 0.5;
        ctx.fillStyle = C.ink;
        ctx.beginPath();
        ctx.arc(tip.x * S, tip.y * S, S * 0.004, 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // Particles
    for (const p of particles) {
      ctx.globalAlpha = Math.max(0, p.life / p.max);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x * S, p.y * S, p.r * S, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Floating score popups
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const p of popups) {
      const k = (clock - p.born) / 0.9;
      ctx.globalAlpha = 1 - k;
      ctx.fillStyle = p.color;
      ctx.font = `500 ${S * 0.03}px ${C.mono}`;
      ctx.fillText(p.text, p.x * S, (p.y - 0.04 - k * 0.05) * S);
    }
    ctx.globalAlpha = 1;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Corner HUD
    if (state !== 'ready') {
      ctx.font = `${S * 0.028}px ${C.mono}`;
      ctx.fillStyle = C.dim;
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.fillText(`lvl ${level + 1}${mode === 'daily' ? ' · daily' : ''}`, S * 0.04, S * 0.04);
      ctx.textAlign = 'right';
      ctx.fillText(`best ${best}`, S * 0.96, S * 0.04);
    }

    // Centre
    const isBest = score >= best && score > 0;
    if (state === 'ready') {
      centre([
        { text: 'Orbit', size: 0.07, color: C.ink, dy: -0.05 },
        { text: mode === 'daily' ? `daily run · ${today()}` : 'tap or space to start', size: 0.028, color: C.ink2, font: 'mono', dy: 0.02 },
        { text: mode === 'daily' ? 'tap or space to start' : best ? `best ${best}` : '', size: 0.026, color: C.dim, font: 'mono', dy: 0.065 },
      ]);
    } else if (state === 'over') {
      centre([
        { text: String(score), size: 0.1, color: C.ink, dy: -0.04 },
        { text: isBest ? 'new best' : `best ${best}`, size: 0.028, color: isBest ? C.good : C.dim, font: 'mono', dy: 0.035 },
        { text: copied > 0 ? 'copied to clipboard' : 'tap to retry', size: 0.026, color: C.dim, font: 'mono', dy: 0.075 },
      ]);
    } else {
      ctx.globalAlpha = state === 'dead' ? 0.4 : 1;
      centre([{ text: String(score), size: 0.1 + pulse * 0.025, color: C.ink, dy: 0 }]);
      if (combo > 1) {
        ctx.globalAlpha = Math.max(0, 1 - (t - lastSpark) / 3);
        centre([{ text: `×${Math.min(combo, 5)} combo`, size: 0.026, color: C.good, font: 'mono', dy: 0.065 }]);
      }
      ctx.globalAlpha = 1;
      if (levelFlash > 0) {
        ctx.globalAlpha = Math.min(1, levelFlash * 2);
        ctx.font = `${S * 0.03}px ${C.mono}`;
        ctx.fillStyle = C.ink;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(levelText, S * 0.5, S * 0.04);
        ctx.globalAlpha = 1;
      }
    }
  }

  // ── loop ──────────────────────────────────────────────────────────────
  function frame(now: number) {
    const dt = Math.min((now - last) / 1000, 1 / 30);
    last = now;
    update(dt);
    draw();
    raf = requestAnimationFrame(frame);
  }

  function start() {
    reset();
    state = 'play';
    shareBtn.disabled = true;
  }

  function action(dir?: 1 | -1) {
    if (state === 'ready') start();
    else if (state === 'play') hop(dir);
    else if (state === 'over' && performance.now() - deadAt > 900) start();
  }

  // ── controls ──────────────────────────────────────────────────────────
  function syncBar() {
    endlessBtn.setAttribute('aria-pressed', String(mode === 'endless'));
    dailyBtn.setAttribute('aria-pressed', String(mode === 'daily'));
  }
  function setMode(m: typeof mode) {
    if (m === mode) return;
    mode = m;
    state = 'ready';
    reset();
    shareBtn.disabled = true;
    syncBar();
    root.focus();
  }
  endlessBtn.addEventListener('click', () => setMode('endless'));
  dailyBtn.addEventListener('click', () => setMode('daily'));
  shareBtn.disabled = true;
  shareBtn.addEventListener('click', async () => {
    const url = mode === 'daily' ? `${SHARE_URL}&daily=1` : SHARE_URL;
    const text = mode === 'daily'
      ? `I scored ${score} on today's Orbit daily run (${today()}). Same run for everyone, beat it:`
      : `I scored ${score} in Orbit. Beat it:`;
    try {
      if (navigator.share) await navigator.share({ title: 'Orbit', text, url });
      else { await navigator.clipboard.writeText(`${text} ${url}`); copied = 2.5; }
    } catch { /* share sheet dismissed */ }
  });

  canvas.addEventListener('pointerdown', (e) => { e.preventDefault(); action(); });
  root.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    const k = e.key;
    if (k === ' ' || k === 'Enter') action();
    else if (k === 'ArrowUp' || k === 'w' || k === 'W') action(1);
    else if (k === 'ArrowDown' || k === 's' || k === 'S') action(-1);
    else if (k === 'm' || k === 'M') setMuted(!isMuted());
    else return;
    e.preventDefault();
  });

  function resume() {
    cancelAnimationFrame(raf);
    last = performance.now();
    raf = requestAnimationFrame(frame);
    root.focus();
  }
  function pause() {
    cancelAnimationFrame(raf);
  }

  function destroy() {
    cancelAnimationFrame(raf);
    ro.disconnect();
  }

  syncBar();
  ro.observe(root);
  resize();
  resume();
  return Object.assign({ pause, resume, destroy }, { setMode });
}
