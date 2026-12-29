// Sequence Recall — watch a growing pattern of flashes, then repeat it.
//
// Modes:
//   classic  the same sequence grows by one each round
//   reverse  repeat it back to front
//   chaos    a brand-new sequence every round (one longer each time)
//
// The board grows as you go (2×2 → 3×3 → 4×4). You get one replay per run.
// A slip ends the run and replays the right answer so you see where it went.
import { el, button, getBest, saveBest, replay, store, type Game } from './common';
import { tone, bad, win } from './sound';

type Mode = 'classic' | 'reverse' | 'chaos';
const MODES: { id: Mode; label: string; blurb: string; mult: number }[] = [
  { id: 'classic', label: 'classic', blurb: 'Repeat the pattern. It grows by one each round.', mult: 1 },
  { id: 'reverse', label: 'reverse', blurb: 'Repeat the pattern backwards, last flash first.', mult: 1.5 },
  { id: 'chaos', label: 'chaos', blurb: 'A brand-new pattern every round, one longer each time.', mult: 2 },
];
const MODE_KEY = 'sequence:mode';
const bestKey = (m: Mode) => (m === 'classic' ? 'sequence:best' : `sequence:best:${m}`);

// Notes from a pentatonic scale over two octaves, so any run sounds musical.
const NOTES = [262, 294, 330, 392, 440, 523, 587, 659, 784, 880, 988, 1047, 1175, 1319, 1568, 1760];

const sizeFor = (len: number) => (len >= 10 ? 4 : len >= 5 ? 3 : 2);
const vibrate = (ms: number | number[]) => { try { navigator.vibrate?.(ms); } catch {} };

export function mount(root: HTMLElement): Game {
  const wrap = el('div', 'gm seq');

  // Mode picker
  const modeBar = el('div', 'gz-seg');
  modeBar.setAttribute('role', 'group');
  modeBar.setAttribute('aria-label', 'Mode');
  const modeBtns = MODES.map((m) => {
    const b = button('gz-seg__opt', m.label, () => setMode(m.id));
    modeBar.append(b);
    return b;
  });

  const stats = el('div', 'gm-stats');
  const scoreEl = el('span');
  const lenEl = el('span');
  const bestEl = el('span', 'gm-dim');
  stats.append(scoreEl, lenEl, bestEl);

  const dots = el('div', 'seq-dots');
  dots.setAttribute('aria-hidden', 'true');
  const board = el('div', 'seq-board');
  const grid = el('div', 'seq-grid');
  const overlay = el('div', 'seq-overlay');
  board.append(grid, overlay);

  const status = el('p', 'gm-status');
  status.setAttribute('aria-live', 'polite');
  const actions = el('div', 'gm-actions');
  const startBtn = button('glass gm-start', 'Start', () => start());
  const replayBtn = button('btn btn-sm', 'Replay (1)', () => useReplay());
  actions.append(startBtn, replayBtn);
  wrap.append(modeBar, stats, dots, board, status, actions);
  root.append(wrap);

  // ── state ─────────────────────────────────────────────────────────────
  let mode: Mode = (store.get(MODE_KEY) as Mode) || 'classic';
  if (!MODES.some((m) => m.id === mode)) mode = 'classic';
  let size = 2;
  let pads: HTMLButtonElement[] = [];
  let seq: number[] = [];
  let expected: number[] = []; // what the player must enter this round
  let at = 0;
  let score = 0;
  let replays = 1;
  let phase: 'idle' | 'count' | 'show' | 'input' | 'over' = 'idle';
  let token = 0; // bumps to cancel any playback in progress
  let best = getBest(bestKey(mode));

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const multiplier = () => MODES.find((m) => m.id === mode)!.mult;

  function buildGrid(n: number) {
    size = n;
    grid.style.setProperty('--n', String(n));
    pads = [];
    grid.replaceChildren();
    for (let i = 0; i < n * n; i++) {
      const b = button('seq-pad', '', () => press(i));
      b.setAttribute('aria-label', `Pad ${i + 1}`);
      if (n <= 3) b.dataset.key = String(i + 1);
      pads.push(b);
      grid.append(b);
    }
    replay(grid, 'seq-grow');
  }

  function render() {
    scoreEl.textContent = `score ${score}`;
    lenEl.textContent = `length ${seq.length}`;
    bestEl.textContent = `best ${best}`;
    pads.forEach((p) => (p.disabled = phase !== 'input'));
    startBtn.hidden = !(phase === 'idle' || phase === 'over');
    replayBtn.hidden = !(phase === 'input' || phase === 'show') ;
    replayBtn.disabled = phase !== 'input' || replays === 0;
    replayBtn.textContent = `Replay (${replays})`;
    modeBtns.forEach((b, i) => {
      b.setAttribute('aria-pressed', String(MODES[i].id === mode));
      b.disabled = phase !== 'idle' && phase !== 'over';
    });
  }

  function renderDots(filled: number, total: number, wrongAt = -1) {
    dots.replaceChildren(
      ...Array.from({ length: total }, (_, i) =>
        el('span', `seq-dot${i < filled ? ' is-on' : ''}${i === wrongAt ? ' is-wrong' : ''}`),
      ),
    );
  }

  function light(i: number, ms: number, cls = 'is-lit') {
    const p = pads[i];
    if (!p) return;
    p.classList.add(cls);
    tone(NOTES[i], Math.min(ms / 1000, 0.4) + 0.05, 'triangle', 0.05);
    setTimeout(() => p.classList.remove(cls), ms);
  }

  // ── flow ──────────────────────────────────────────────────────────────
  async function playback(my: number) {
    phase = 'show';
    render();
    status.textContent = mode === 'reverse' ? 'Watch. You\'ll enter it backwards.' : 'Watch…';
    const on = Math.max(220, 540 - seq.length * 20);
    const gap = Math.max(90, 160 - seq.length * 4);
    await sleep(450);
    for (let k = 0; k < seq.length; k++) {
      if (my !== token) return;
      renderDots(k + 1, seq.length);
      light(seq[k], on);
      await sleep(on + gap);
    }
    if (my !== token) return;
    phase = 'input';
    at = 0;
    renderDots(0, expected.length);
    status.textContent = mode === 'reverse' ? 'Your turn, backwards.' : 'Your turn.';
    render();
  }

  function nextRound() {
    const my = ++token;
    const len = seq.length + 1;
    const n = sizeFor(len);
    const grew = n !== size;
    if (grew) buildGrid(n);
    const count = n * n;
    if (mode === 'chaos') seq = Array.from({ length: len }, () => Math.floor(Math.random() * count));
    else seq = [...seq, Math.floor(Math.random() * count)];
    expected = mode === 'reverse' ? [...seq].reverse() : seq;
    if (grew) {
      status.textContent = `The board grew to ${n}×${n}.`;
      setTimeout(() => void playback(my), 700);
    } else {
      void playback(my);
    }
  }

  async function start() {
    const my = ++token;
    seq = [];
    score = 0;
    replays = 1;
    buildGrid(2);
    phase = 'count';
    render();
    renderDots(0, 0);
    // 3-2-1
    for (const n of ['3', '2', '1']) {
      if (my !== token) return;
      overlay.textContent = n;
      replay(overlay, 'seq-count');
      tone(n === '1' ? 880 : 660, 0.08, 'sine', 0.04);
      await sleep(550);
    }
    overlay.textContent = '';
    if (my !== token) return;
    nextRound();
  }

  function useReplay() {
    if (phase !== 'input' || replays === 0) return;
    replays -= 1;
    void playback(++token);
  }

  async function fail(pressed: number) {
    const my = ++token;
    phase = 'over';
    bad();
    vibrate([60, 40, 120]);
    renderDots(at, expected.length, at);
    pads[pressed]?.classList.add('is-wrong');
    replay(grid, 'gm-shake');
    const held = seq.length - 1;
    const isBest = saveBest(bestKey(mode), score);
    if (isBest) best = score;
    status.textContent = `You held ${held}. Score ${score}${isBest ? ', a new best!' : `. Best ${best}.`} Here's how it went:`;
    render();
    startBtn.hidden = true;
    await sleep(700);
    pads.forEach((p) => p.classList.remove('is-wrong'));
    // Replay the right answer; the step you missed is marked.
    for (let k = 0; k < expected.length; k++) {
      if (my !== token) return;
      renderDots(k + 1, expected.length, at);
      light(expected[k], 260, k === at ? 'is-answer' : 'is-lit');
      await sleep(360);
    }
    if (my !== token) return;
    startBtn.textContent = 'Play again';
    render();
    startBtn.focus({ preventScroll: true });
  }

  function press(i: number) {
    if (phase !== 'input') return;
    if (expected[at] !== i) { void fail(i); return; }
    light(i, 170);
    vibrate(12);
    at += 1;
    renderDots(at, expected.length);
    if (at === expected.length) {
      // Longer sequences and harder modes are worth more; a little bonus for not using the replay.
      const gained = Math.round(seq.length * 10 * multiplier()) + (replays ? 5 : 0);
      score += gained;
      phase = 'show';
      render();
      replay(scoreEl, 'gm-pop');
      status.textContent = `+${gained}. Held ${seq.length}.`;
      if (seq.length % 5 === 0) win();
      setTimeout(nextRound, 650);
    }
  }

  function setMode(m: Mode) {
    if (phase !== 'idle' && phase !== 'over') return;
    mode = m;
    store.set(MODE_KEY, m);
    best = getBest(bestKey(m));
    status.textContent = MODES.find((x) => x.id === m)!.blurb;
    render();
  }

  wrap.addEventListener('keydown', (e) => {
    const n = Number(e.key);
    if (size <= 3 && n >= 1 && n <= size * size) { e.preventDefault(); press(n - 1); }
    else if ((e.key === 'r' || e.key === 'R') && phase === 'input') { e.preventDefault(); useReplay(); }
  });

  buildGrid(2);
  status.textContent = MODES.find((x) => x.id === mode)!.blurb;
  render();
  return {
    pause() {},
    resume() { startBtn.focus({ preventScroll: true }); },
    destroy() { token++; },
  };
}
