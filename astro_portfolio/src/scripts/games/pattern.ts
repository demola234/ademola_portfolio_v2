// Pattern Predictor — a number sequence hides a rule. Pick what comes next.
// Rules get trickier as the streak grows; one wrong pick ends the run.
import { el, button, getBest, saveBest, replay, randInt, pick, shuffle, type Game } from './common';
import { good, bad, win } from './sound';

const BEST = 'pattern:best';
const SHOWN = 5;

type Rule = { terms: number[]; desc: string };

// Each maker returns SHOWN + 1 terms; the last one is the answer.
const RULES: { level: number; make: () => Rule }[] = [
  { level: 0, make: () => { const a = randInt(1, 20), d = randInt(2, 9); return { terms: seq((n) => a + d * n), desc: `add ${d} each time` }; } },
  { level: 0, make: () => { const d = randInt(2, 9), a = randInt(d * 6, d * 6 + 30); return { terms: seq((n) => a - d * n), desc: `subtract ${d} each time` }; } },
  { level: 1, make: () => { const a = randInt(1, 4), r = randInt(2, 3); return { terms: seq((n) => a * r ** n), desc: `multiply by ${r} each time` }; } },
  { level: 1, make: () => { const k = randInt(1, 6); return { terms: seq((n) => (n + k) ** 2), desc: `square numbers from ${k}²` }; } },
  { level: 2, make: () => {
    const p = randInt(3, 9), q = randInt(1, p - 1), a = randInt(1, 15);
    return { terms: seqFrom(a, (prev, n) => (n % 2 ? prev - q : prev + p)), desc: `alternate +${p} and −${q}` };
  } },
  { level: 2, make: () => {
    const a = randInt(1, 10), d = randInt(1, 4), c = randInt(1, 3);
    return { terms: seqFrom(a, (prev, n) => prev + d + c * (n - 1)), desc: `the gap grows by ${c} each step (+${d}, +${d + c}, …)` };
  } },
  { level: 3, make: () => {
    const a = randInt(1, 5), b = randInt(a, 8);
    const t = [a, b];
    while (t.length < SHOWN + 1) t.push(t[t.length - 1] + t[t.length - 2]);
    return { terms: t, desc: 'each term is the sum of the previous two' };
  } },
  { level: 3, make: () => {
    const a = randInt(1, 9), d = randInt(2, 5), b = randInt(20, 40), e = randInt(1, 4);
    return { terms: seq((n) => (n % 2 ? b - e * ((n - 1) / 2) : a + d * (n / 2))), desc: `two sequences interleaved: +${d} and −${e}` };
  } },
  { level: 4, make: () => {
    const m = randInt(2, 3), c = randInt(-1, 2), a = randInt(1, 4);
    return { terms: seqFrom(a, (prev) => prev * m + c), desc: `multiply by ${m}, then ${c < 0 ? `subtract ${-c}` : `add ${c}`}` };
  } },
  { level: 4, make: () => {
    const primes = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61];
    const s = randInt(0, primes.length - SHOWN - 1);
    return { terms: primes.slice(s, s + SHOWN + 1), desc: 'prime numbers in order' };
  } },
  { level: 4, make: () => { const k = randInt(1, 4); return { terms: seq((n) => ((n + k) * (n + k + 1)) / 2), desc: 'triangular numbers (1, 3, 6, 10, …)' }; } },
];

function seq(f: (n: number) => number) {
  return Array.from({ length: SHOWN + 1 }, (_, n) => f(n));
}
function seqFrom(a: number, step: (prev: number, n: number) => number) {
  const t = [a];
  for (let n = 1; n <= SHOWN; n++) t.push(step(t[n - 1], n));
  return t;
}

function choicesFor(rule: Rule) {
  const answer = rule.terms[SHOWN];
  const last = rule.terms[SHOWN - 1];
  const diff = last - rule.terms[SHOWN - 2];
  const set = new Set<number>([answer]);
  // Plausible wrong answers: off by one step, continuing the wrong rule, etc.
  const fakes = shuffle([answer + 1, answer - 1, answer + diff, last + diff, answer * 2 - last, answer + 2, answer - 2, last * 2]);
  for (const f of fakes) {
    if (set.size >= 4) break;
    if (f !== answer && f >= 0) set.add(f);
  }
  while (set.size < 4) set.add(answer + randInt(3, 12));
  return shuffle([...set]);
}

export function mount(root: HTMLElement): Game {
  const wrap = el('div', 'gm');
  const stats = el('div', 'gm-stats');
  const streakEl = el('span');
  const bestEl = el('span', 'gm-dim');
  stats.append(streakEl, bestEl);
  const row = el('div', 'pat-row');
  const choices = el('div', 'pat-choices');
  const status = el('p', 'gm-status', 'Find the rule, pick the next number. Keys 1–4 work too.');
  status.setAttribute('aria-live', 'polite');
  const startBtn = button('glass gm-start', 'Start', () => start());
  wrap.append(stats, row, choices, status, startBtn);
  root.append(wrap);

  let streak = 0;
  let rule: Rule | null = null;
  let locked = true;
  let best = getBest(BEST);

  function render() {
    streakEl.textContent = `streak ${streak}`;
    bestEl.textContent = `best ${best}`;
  }

  function nextRound() {
    const level = Math.min(Math.floor(streak / 3), 4);
    const pool = RULES.filter((r) => r.level <= level);
    // Lean towards the newest rules once unlocked.
    const fresh = pool.filter((r) => r.level === level);
    rule = (Math.random() < 0.5 && fresh.length ? pick(fresh) : pick(pool)).make();
    row.replaceChildren(
      ...rule.terms.slice(0, SHOWN).map((n) => el('span', 'pat-term', String(n))),
      el('span', 'pat-term pat-term--q', '?'),
    );
    choices.replaceChildren(
      ...choicesFor(rule).map((n, i) => {
        const b = button('pat-choice', String(n), () => answer(n, b));
        b.dataset.key = String(i + 1);
        return b;
      }),
    );
    locked = false;
    (choices.firstElementChild as HTMLElement | null)?.focus({ preventScroll: true });
  }

  function answer(n: number, b: HTMLButtonElement) {
    if (locked || !rule) return;
    locked = true;
    const right = rule.terms[SHOWN];
    const q = row.lastElementChild as HTMLElement;
    q.textContent = String(right);
    if (n === right) {
      streak++;
      good();
      b.classList.add('is-right');
      status.textContent = `Yes: ${rule.desc}.`;
      render();
      setTimeout(nextRound, 750);
      return;
    }
    bad();
    b.classList.add('is-wrong');
    Array.from(choices.children).forEach((c) => { if (c.textContent === String(right)) c.classList.add('is-right'); });
    replay(row, 'gm-shake');
    const isBest = saveBest(BEST, streak);
    if (isBest) { best = streak; win(); }
    status.textContent = `The rule: ${rule.desc}. Streak ${streak}${isBest ? ', new best!' : '.'}`;
    startBtn.hidden = false;
    startBtn.textContent = 'Play again';
    render();
  }

  function start() {
    streak = 0;
    startBtn.hidden = true;
    status.textContent = '';
    render();
    nextRound();
  }

  wrap.addEventListener('keydown', (e) => {
    const n = Number(e.key);
    if (n >= 1 && n <= 4) {
      const b = choices.children[n - 1] as HTMLButtonElement | undefined;
      if (b) { e.preventDefault(); b.click(); }
    }
  });

  render();
  return { pause() {}, resume() { startBtn.focus({ preventScroll: true }); }, destroy() {} };
}
