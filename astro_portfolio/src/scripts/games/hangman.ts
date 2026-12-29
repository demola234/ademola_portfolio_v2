// ML Hangman — guess the ML, AI or DSA term before the figure is complete.
// Six wrong guesses and it's over. Type letters or tap the keyboard.
import { el, button, getBest, saveBest, pick, type Game } from './common';
import { good, bad, win } from './sound';

const BEST = 'hangman:best';
const MAX_WRONG = 6;

const WORDS: { w: string; hint: string }[] = [
  { w: 'GRADIENT DESCENT', hint: 'Walk downhill on the loss surface, one step at a time' },
  { w: 'BACKPROPAGATION', hint: 'Chain rule, applied backwards through a network' },
  { w: 'OVERFITTING', hint: 'Memorising the training set instead of learning from it' },
  { w: 'REGULARIZATION', hint: 'A penalty that keeps weights from growing wild' },
  { w: 'TRANSFORMER', hint: 'The architecture built on attention' },
  { w: 'ATTENTION', hint: 'Lets every token weigh every other token' },
  { w: 'EMBEDDING', hint: 'A dense vector that stands in for a word or item' },
  { w: 'TOKENIZER', hint: 'Splits text into the pieces a model reads' },
  { w: 'LEARNING RATE', hint: 'How big each optimisation step is' },
  { w: 'DROPOUT', hint: 'Randomly switching off neurons during training' },
  { w: 'CONVOLUTION', hint: 'Sliding a small filter across an image' },
  { w: 'RECURRENT', hint: 'A network that loops its output back in (the R in RNN)' },
  { w: 'REINFORCEMENT', hint: 'Learning from rewards (… learning)' },
  { w: 'DECISION TREE', hint: 'A flowchart of yes/no splits' },
  { w: 'RANDOM FOREST', hint: 'Many trees voting together' },
  { w: 'CLUSTERING', hint: 'Grouping unlabelled points by similarity' },
  { w: 'HYPERPARAMETER', hint: 'A setting you choose before training starts' },
  { w: 'CROSS VALIDATION', hint: 'Rotating which fold you hold out' },
  { w: 'PRECISION', hint: 'Of the positives you predicted, how many were right' },
  { w: 'RECALL', hint: 'Of the real positives, how many you found' },
  { w: 'SOFTMAX', hint: 'Turns scores into probabilities that sum to one' },
  { w: 'ACTIVATION', hint: 'ReLU, sigmoid and tanh are all one of these' },
  { w: 'FINE TUNING', hint: 'Continuing training on a smaller, specific dataset' },
  { w: 'DIFFUSION', hint: 'Generating images by removing noise step by step' },
  { w: 'HALLUCINATION', hint: 'A confident answer that is simply made up' },
  { w: 'QUANTIZATION', hint: 'Storing weights in fewer bits' },
  { w: 'PERCEPTRON', hint: 'The original single artificial neuron' },
  { w: 'AUTOENCODER', hint: 'Compress, then reconstruct the input' },
  { w: 'BINARY SEARCH', hint: 'Halve the sorted range every step' },
  { w: 'HASH TABLE', hint: 'Constant-time lookups by key, on average' },
  { w: 'LINKED LIST', hint: 'Nodes that each point to the next' },
  { w: 'DYNAMIC PROGRAMMING', hint: 'Solve overlapping subproblems once and reuse them' },
  { w: 'RECURSION', hint: 'A function that calls itself' },
  { w: 'MEMOIZATION', hint: 'Caching results of expensive calls' },
  { w: 'BREADTH FIRST SEARCH', hint: 'Explore level by level with a queue' },
  { w: 'DEPTH FIRST SEARCH', hint: 'Go as deep as possible, then backtrack' },
  { w: 'DIJKSTRA', hint: 'Shortest paths with a priority queue' },
  { w: 'HEAP', hint: 'A tree where every parent beats its children' },
  { w: 'TRIE', hint: 'A prefix tree for strings' },
  { w: 'QUICKSORT', hint: 'Partition around a pivot, then recurse' },
  { w: 'MERGE SORT', hint: 'Split in half, sort, and merge back' },
  { w: 'TOPOLOGICAL SORT', hint: 'Order a DAG so every edge points forward' },
  { w: 'SLIDING WINDOW', hint: 'Move a range across an array instead of restarting' },
  { w: 'BIG O', hint: 'How cost grows with input size' },
  { w: 'GREEDY', hint: 'Take the best-looking choice right now' },
  { w: 'BACKTRACKING', hint: 'Try, undo, and try the next option' },
];

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

// Gallows and figure in SVG; parts appear one per wrong guess.
const SVG_NS = 'http://www.w3.org/2000/svg';
function svg(tag: string, attrs: Record<string, string | number>) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

export function mount(root: HTMLElement): Game {
  const wrap = el('div', 'gm');
  const stats = el('div', 'gm-stats');
  const streakEl = el('span');
  const leftEl = el('span');
  const bestEl = el('span', 'gm-dim');
  stats.append(streakEl, leftEl, bestEl);

  const fig = svg('svg', { viewBox: '0 0 120 110', class: 'hm-figure', 'aria-hidden': 'true' });
  for (const [x1, y1, x2, y2] of [[10, 105, 70, 105], [30, 105, 30, 8], [30, 8, 80, 8], [80, 8, 80, 20]]) {
    fig.append(svg('line', { x1, y1, x2, y2, class: 'hm-gallows' }));
  }
  const parts = [
    svg('circle', { cx: 80, cy: 30, r: 10 }),
    svg('line', { x1: 80, y1: 40, x2: 80, y2: 70 }),
    svg('line', { x1: 80, y1: 48, x2: 66, y2: 60 }),
    svg('line', { x1: 80, y1: 48, x2: 94, y2: 60 }),
    svg('line', { x1: 80, y1: 70, x2: 68, y2: 90 }),
    svg('line', { x1: 80, y1: 70, x2: 92, y2: 90 }),
  ];
  parts.forEach((p) => { p.setAttribute('class', 'hm-part'); fig.append(p); });

  const word = el('div', 'hm-word');
  word.setAttribute('aria-live', 'polite');
  const hint = el('p', 'hm-hint');
  const keys = el('div', 'hm-keys');
  const keyBtns = new Map<string, HTMLButtonElement>();
  for (const l of LETTERS) {
    const b = button('hm-key', l, () => guess(l));
    keyBtns.set(l, b);
    keys.append(b);
  }
  const status = el('p', 'gm-status');
  status.setAttribute('aria-live', 'polite');
  const nextBtn = button('glass gm-start', 'Next word', () => newWord());
  nextBtn.hidden = true;
  wrap.append(stats, fig, word, hint, keys, status, nextBtn);
  root.append(wrap);

  let target = '';
  let guessed = new Set<string>();
  let wrong = 0;
  let streak = 0;
  let over = false;
  let lastWord = '';
  let best = getBest(BEST);

  function render() {
    streakEl.textContent = `streak ${streak}`;
    leftEl.textContent = `${MAX_WRONG - wrong} guesses left`;
    bestEl.textContent = `best ${best}`;
    parts.forEach((p, i) => p.classList.toggle('is-on', i < wrong));
    word.replaceChildren(
      ...target.split(' ').map((w) => {
        const group = el('span', 'hm-group');
        for (const ch of w) {
          const shown = guessed.has(ch) || over;
          const cell = el('span', `hm-letter${shown && !guessed.has(ch) ? ' is-missed' : ''}`, shown ? ch : '');
          group.append(cell);
        }
        return group;
      }),
    );
    word.setAttribute('aria-label', target.split('').map((ch) => (ch === ' ' ? ' ' : guessed.has(ch) || over ? ch : 'blank')).join(' '));
    for (const [l, b] of keyBtns) {
      b.disabled = over || guessed.has(l);
      b.classList.toggle('is-hit', guessed.has(l) && target.includes(l));
      b.classList.toggle('is-miss', guessed.has(l) && !target.includes(l));
    }
  }

  function newWord() {
    let w;
    do w = pick(WORDS); while (w.w === lastWord);
    lastWord = w.w;
    target = w.w;
    hint.textContent = `Hint: ${w.hint}`;
    guessed = new Set();
    wrong = 0;
    over = false;
    nextBtn.hidden = true;
    status.textContent = '';
    render();
    keyBtns.get('E')?.focus({ preventScroll: true });
  }

  function guess(l: string) {
    if (over || guessed.has(l)) return;
    guessed.add(l);
    if (target.includes(l)) good(); else { wrong++; bad(); }
    const solved = [...target].every((ch) => ch === ' ' || guessed.has(ch));
    if (solved) {
      over = true;
      streak++;
      if (saveBest(BEST, streak)) best = streak;
      win();
      status.textContent = `Got it in ${guessed.size} guesses.`;
    } else if (wrong >= MAX_WRONG) {
      over = true;
      status.textContent = `It was ${target}. Streak reset.`;
      streak = 0;
    }
    if (over) {
      nextBtn.hidden = false;
      nextBtn.focus({ preventScroll: true });
    }
    render();
  }

  wrap.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const l = e.key.toUpperCase();
    if (l.length === 1 && l >= 'A' && l <= 'Z') { e.preventDefault(); guess(l); }
    else if (e.key === 'Enter' && over) { e.preventDefault(); newWord(); }
  });

  newWord();
  return { pause() {}, resume() { keyBtns.get('E')?.focus({ preventScroll: true }); }, destroy() {} };
}
