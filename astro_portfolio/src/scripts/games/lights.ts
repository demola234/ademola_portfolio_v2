// Lights Out — clicking a tile flips it and its four neighbours. Turn every
// light off. Each level is built from a known number of random presses, so
// there's always a solution in that many moves or fewer ("par").
import { el, button, getBest, saveBest, randInt, type Game } from './common';
import { click, win } from './sound';

const BEST = 'lights:best';
const N = 5;

export function mount(root: HTMLElement): Game {
  const wrap = el('div', 'gm');
  const stats = el('div', 'gm-stats');
  const levelEl = el('span');
  const movesEl = el('span');
  const bestEl = el('span', 'gm-dim');
  stats.append(levelEl, movesEl, bestEl);
  const grid = el('div', 'lo-grid');
  grid.setAttribute('role', 'grid');
  const tiles: HTMLButtonElement[] = [];
  for (let i = 0; i < N * N; i++) {
    const b = button('lo-tile', '', () => press(i, true));
    b.setAttribute('aria-label', `Row ${Math.floor(i / N) + 1}, column ${(i % N) + 1}`);
    tiles.push(b);
    grid.append(b);
  }
  const status = el('p', 'gm-status', 'Turn every light off. Each tile flips itself and its neighbours.');
  status.setAttribute('aria-live', 'polite');
  const actions = el('div', 'gm-actions');
  const undoBtn = button('btn btn-sm', 'Undo', () => undo());
  const resetBtn = button('btn btn-sm', 'Restart level', () => restart());
  const nextBtn = button('glass gm-start', 'Next level', () => newLevel(level + 1));
  nextBtn.hidden = true;
  actions.append(undoBtn, resetBtn, nextBtn);
  wrap.append(stats, grid, status, actions);
  root.append(wrap);

  let board: boolean[] = [];
  let initial: boolean[] = [];
  let history: number[] = [];
  let level = 1;
  let par = 0;
  let solved = false;
  let best = getBest(BEST);

  function flip(b: boolean[], i: number) {
    const r = Math.floor(i / N), c = i % N;
    for (const [dr, dc] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const rr = r + dr, cc = c + dc;
      if (rr >= 0 && rr < N && cc >= 0 && cc < N) b[rr * N + cc] = !b[rr * N + cc];
    }
  }

  function render() {
    levelEl.textContent = `level ${level}`;
    movesEl.textContent = `moves ${history.length} · par ${par}`;
    bestEl.textContent = `best level ${best}`;
    tiles.forEach((t, i) => {
      t.classList.toggle('is-on', board[i]);
      t.setAttribute('aria-pressed', String(board[i]));
      t.disabled = solved;
    });
    undoBtn.disabled = !history.length || solved;
  }

  function newLevel(l: number) {
    level = l;
    par = Math.min(2 + l, 14);
    // Some press combinations cancel out completely; roll again if so.
    do {
      board = Array(N * N).fill(false);
      const presses = new Set<number>();
      while (presses.size < par) presses.add(randInt(0, N * N - 1));
      presses.forEach((i) => flip(board, i));
    } while (board.every((x) => !x));
    initial = [...board];
    history = [];
    solved = false;
    nextBtn.hidden = true;
    status.textContent = `Level ${l}: solvable in ${par} moves or fewer.`;
    render();
    tiles[0].focus({ preventScroll: true });
  }

  function press(i: number, record: boolean) {
    if (solved) return;
    flip(board, i);
    if (record) history.push(i);
    click();
    if (board.every((x) => !x)) {
      solved = true;
      win();
      const done = history.length;
      if (saveBest(BEST, level)) best = level;
      status.textContent = done <= par ? `Solved in ${done}, at or under par.` : `Solved in ${done} (par ${par}).`;
      nextBtn.hidden = false;
      nextBtn.focus({ preventScroll: true });
    }
    render();
  }

  function undo() {
    const i = history.pop();
    if (i == null) return;
    flip(board, i);
    render();
  }

  function restart() {
    board = [...initial];
    history = [];
    solved = false;
    nextBtn.hidden = true;
    render();
  }

  // Arrow keys move between tiles.
  grid.addEventListener('keydown', (e) => {
    const i = tiles.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -N, ArrowDown: N };
    const d = moves[e.key];
    if (d == null) return;
    e.preventDefault();
    const j = i + d;
    if (j >= 0 && j < N * N && !(Math.abs(d) === 1 && Math.floor(j / N) !== Math.floor(i / N))) tiles[j].focus();
  });

  newLevel(1);
  return { pause() {}, resume() { tiles[0].focus({ preventScroll: true }); }, destroy() {} };
}
