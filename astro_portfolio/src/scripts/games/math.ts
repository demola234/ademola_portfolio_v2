// Quick Math Sprint — sixty seconds, as many right answers as you can get.
// The answer is accepted the moment it's typed correctly; Enter on a wrong
// answer costs the streak. Problems get harder as the score climbs.
import { el, button, getBest, saveBest, replay, randInt, pick, type Game } from './common';
import { good, bad, win } from './sound';

const BEST = 'math:best';
const DURATION = 60;

type Problem = { text: string; answer: number };

function problem(level: number): Problem {
  const op = pick(level === 0 ? ['+', '−'] : level === 1 ? ['+', '−', '×'] : ['+', '−', '×', '÷']);
  const big = [20, 50, 100, 500][Math.min(level, 3)];
  const mul = [9, 9, 12, 15][Math.min(level, 3)];
  if (op === '+') { const a = randInt(2, big), b = randInt(2, big); return { text: `${a} + ${b}`, answer: a + b }; }
  if (op === '−') { const a = randInt(2, big), b = randInt(1, a); return { text: `${a} − ${b}`, answer: a - b }; }
  if (op === '×') {
    const a = level >= 3 ? randInt(11, 40) : randInt(2, mul), b = randInt(2, level >= 3 ? 9 : mul);
    return { text: `${a} × ${b}`, answer: a * b };
  }
  const b = randInt(2, mul), q = randInt(2, level >= 3 ? 25 : mul);
  return { text: `${b * q} ÷ ${b}`, answer: q };
}

export function mount(root: HTMLElement): Game {
  const wrap = el('div', 'gm');
  const stats = el('div', 'gm-stats');
  const scoreEl = el('span');
  const timeEl = el('span');
  const bestEl = el('span', 'gm-dim');
  stats.append(scoreEl, timeEl, bestEl);
  const bar = el('div', 'gm-timebar');
  const fill = el('div', 'gm-timebar__fill');
  bar.append(fill);
  const prob = el('p', 'math-problem', 'Ready?');
  const input = el('input', 'gm-input math-input') as HTMLInputElement;
  input.type = 'text';
  input.inputMode = 'numeric';
  input.autocomplete = 'off';
  input.placeholder = 'answer';
  input.setAttribute('aria-label', 'Your answer');
  input.disabled = true;
  const status = el('p', 'gm-status', 'Sixty seconds. Type the answer; it moves on as soon as it\'s right.');
  status.setAttribute('aria-live', 'polite');
  const actions = el('div', 'gm-actions');
  const startBtn = button('glass gm-start', 'Start', () => start());
  const skipBtn = button('btn btn-sm', 'Skip', () => { if (running) { attempts++; streak = 0; ask(); input.focus(); } });
  skipBtn.hidden = true;
  actions.append(startBtn, skipBtn);
  wrap.append(stats, bar, prob, input, status, actions);
  root.append(wrap);

  let score = 0, attempts = 0, streak = 0;
  let left = DURATION;
  let running = false;
  let current: Problem = { text: '', answer: 0 };
  let timer = 0;
  let last = 0;
  let best = getBest(BEST);

  function render() {
    scoreEl.textContent = `score ${score}`;
    timeEl.textContent = `${Math.ceil(left)}s`;
    bestEl.textContent = `best ${best}`;
    fill.style.transform = `scaleX(${left / DURATION})`;
    bar.classList.toggle('is-low', left < 10);
  }

  function ask() {
    current = problem(Math.floor(score / 6));
    prob.textContent = current.text;
    input.value = '';
  }

  function start() {
    score = 0; attempts = 0; streak = 0; left = DURATION; running = true;
    startBtn.hidden = true;
    skipBtn.hidden = false;
    input.disabled = false;
    status.textContent = '';
    ask();
    render();
    input.focus();
    resume();
  }

  function end() {
    running = false;
    clearInterval(timer);
    input.disabled = true;
    skipBtn.hidden = true;
    startBtn.hidden = false;
    startBtn.textContent = 'Play again';
    const isBest = saveBest(BEST, score);
    if (isBest) { best = score; win(); }
    const acc = attempts ? Math.round((score / attempts) * 100) : 0;
    prob.textContent = `${score} correct`;
    status.textContent = `${acc}% accuracy. ${isBest ? 'New best!' : `Best is ${best}.`}`;
    render();
    startBtn.focus();
  }

  input.addEventListener('input', () => {
    if (!running) return;
    input.value = input.value.replace(/[^0-9-]/g, '');
    if (input.value !== '' && Number(input.value) === current.answer) {
      score++; attempts++; streak++;
      good();
      replay(prob, 'gm-pop');
      if (streak > 0 && streak % 5 === 0) { left = Math.min(DURATION, left + 3); status.textContent = `${streak} in a row · +3s`; }
      ask();
      render();
    }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !running || input.value === '') return;
    attempts++; streak = 0;
    bad();
    replay(input, 'gm-shake');
    status.textContent = `${current.text} = ${current.answer}`;
    ask();
  });

  function resume() {
    if (!running) return;
    clearInterval(timer);
    last = performance.now();
    timer = window.setInterval(() => {
      const now = performance.now();
      left = Math.max(0, left - (now - last) / 1000);
      last = now;
      render();
      if (left <= 0) end();
    }, 100);
  }

  render();
  return {
    pause() { clearInterval(timer); },
    resume() { resume(); (running ? input : startBtn).focus({ preventScroll: true }); },
    destroy() { clearInterval(timer); },
  };
}
