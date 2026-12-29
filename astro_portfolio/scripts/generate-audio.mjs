// Generates narrated audio, with per-word timings, for each article in src/content/writing.
//
// Two engines:
//   kokoro      (default) Kokoro-82M running locally through kokoro-js. Free; the model
//               (~90 MB) downloads from Hugging Face on first run and is cached after.
//   elevenlabs  ElevenLabs API. Paid; needs ELEVENLABS_API_KEY.
//
//   npm run audio                       generate audio for new or changed articles
//   npm run audio -- <slug> ...         only these articles
//   npm run audio -- --engine=elevenlabs  use ElevenLabs instead of Kokoro
//   npm run audio -- --force            regenerate even if unchanged (e.g. after a voice swap)
//   npm run audio -- --dry-run          print the narration text; nothing is synthesised
//
// Articles that already have audio are skipped while their text is unchanged, whichever
// engine made them, so switching engines doesn't redo existing narrations.
//
// Env (read from astro_portfolio/.env): TTS_ENGINE, KOKORO_VOICE, KOKORO_THREADS, ELEVENLABS_API_KEY,
// ELEVENLABS_VOICE_ID.
// Output: public/audio/<slug>.mp3, public/audio/<slug>.json (word timings for the
// reading highlight) and src/data/audio.json, which the article page reads.

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { toString } from 'mdast-util-to-string';
import YAML from 'yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WRITING_DIR = path.join(ROOT, 'src/content/writing');
const AUDIO_DIR = path.join(ROOT, 'public/audio');
const MANIFEST_PATH = path.join(ROOT, 'src/data/audio.json');

const FORMAT_VERSION = 2; // bump when output changes shape, to force regeneration
const MODEL_ID = 'eleven_multilingual_v2';
const OUTPUT_FORMAT = 'mp3_44100_128';
const MAX_CHUNK_CHARS = 4000; // stay well under the model's per-request limit
const DEFAULT_VOICE_ID = 'JBFqnCBsd6RMkjVDRZzb'; // ElevenLabs premade voice "George"
const AUTHOR = 'Ademola Kolawole';

// The first cue explains where to find skipped content; repeats stay short.
const CODE_CUE = "There's a code example here. You'll find it in the written article.";
const CODE_CUE_AGAIN = 'Another code example here.';
const TABLE_CUE = "There's a table here. You'll find it in the written article.";

const KOKORO_MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const KOKORO_DTYPE = 'fp32';
const DEFAULT_KOKORO_VOICE = 'af_heart'; // American female, Kokoro's top-rated voice
// Kokoro narrations made before the manifest recorded a voice all used this one.
const LEGACY_KOKORO_VOICE = 'bm_george';
const KOKORO_MAX_CHARS = 300; // one generate() call per sentence; longer ones split at commas
const MP3_KBPS = 64; // mono speech

const args = process.argv.slice(2);
const force = args.includes('--force');
const dryRun = args.includes('--dry-run');
const engineArg = args.find((a) => a.startsWith('--engine='))?.split('=')[1];
const onlySlugs = args.filter((a) => !a.startsWith('--'));

const engine = engineArg || process.env.TTS_ENGINE || 'kokoro';
const apiKey = process.env.ELEVENLABS_API_KEY;
const voiceId = process.env.ELEVENLABS_VOICE_ID || DEFAULT_VOICE_ID;
const kokoroVoice = process.env.KOKORO_VOICE || DEFAULT_KOKORO_VOICE;
const kokoroThreads = Number(process.env.KOKORO_THREADS) || 4; // per run; lower it when running several at once

if (!['kokoro', 'elevenlabs'].includes(engine)) {
  console.error(`Unknown engine "${engine}". Use kokoro or elevenlabs.`);
  process.exit(1);
}
if (!dryRun && engine === 'elevenlabs' && !apiKey) {
  console.error('ELEVENLABS_API_KEY is not set. Add it to astro_portfolio/.env.');
  process.exit(1);
}

// ── markdown → narration ──────────────────────────────────────────────────────
// A narration is a list of pieces: { text, content }. `content` pieces are words that
// appear in the article body and get highlighted; the rest (title, byline, cues) are
// spoken only.

function parseArticle(source) {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const data = match ? YAML.parse(match[1]) : {};
  const body = match ? source.slice(match[0].length) : source;
  return { data, body };
}

function sentence(text) {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return '';
  return /[.!?:;…"”')]$/.test(t) ? t : `${t}.`;
}

function narrationPieces(markdown) {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown);
  // Hard line breaks have no text of their own; without this, "ship.<br>You" reads as "ship.You".
  const breaksToSpaces = (node) => {
    if (node.type === 'break') Object.assign(node, { type: 'text', value: ' ' });
    node.children?.forEach(breaksToSpaces);
  };
  breaksToSpaces(tree);
  const pieces = [];
  let codeSeen = false;
  let lastWasCue = false;
  const say = (text, content) => {
    if (text) pieces.push({ text, content });
    lastWasCue = false;
  };
  const cue = (text) => {
    // Collapse back-to-back cues (e.g. several code blocks in a row).
    if (!lastWasCue) pieces.push({ text, content: false });
    lastWasCue = true;
  };

  const walk = (node) => {
    switch (node.type) {
      case 'heading':
      case 'paragraph':
        say(sentence(toString(node, { includeImageAlt: false, includeHtml: false })), true);
        break;
      case 'code':
        cue(codeSeen ? CODE_CUE_AGAIN : CODE_CUE);
        codeSeen = true;
        break;
      case 'table':
        cue(TABLE_CUE);
        break;
      case 'root':
      case 'list':
      case 'listItem':
      case 'blockquote':
        node.children.forEach(walk);
        break;
      default:
        // html, image, thematicBreak, definition, footnotes: not read aloud
        break;
    }
  };
  walk(tree);
  return pieces;
}

/** Packs pieces into request-sized chunks without splitting mid-sentence. */
function chunk(pieces) {
  const small = pieces.flatMap((p) =>
    p.text.length <= MAX_CHUNK_CHARS
      ? [p]
      : p.text
          .match(/[^.!?]+[.!?]+["”')]*\s*|[^.!?]+$/g)
          .map((s) => ({ text: s.trim(), content: p.content })),
  );
  const chunks = [];
  let current = [];
  let length = 0;
  for (const piece of small) {
    if (current.length && length + piece.text.length + 2 > MAX_CHUNK_CHARS) {
      chunks.push(current);
      current = [];
      length = 0;
    }
    current.push(piece);
    length += piece.text.length + 2;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

const chunkText = (pieces) => pieces.map((p) => p.text).join('\n\n');

/**
 * How the narrator should say text that reads fine but speaks badly: units, symbols
 * and code identifiers. Only the text sent to ElevenLabs changes; word timings are
 * still matched back to the article's own words by alignWords.
 */
function spoken(text) {
  return text
    .replace(/(\d)\s*µs\b/g, '$1 microseconds')
    .replace(/(\d)\s*ns\b/g, '$1 nanoseconds')
    .replace(/(\d)\s*ms\b/g, '$1 milliseconds')
    .replace(/(\d)\s*MiB\b/g, '$1 mebibytes')
    .replace(/(\d)\s*KiB\b/g, '$1 kibibytes')
    .replace(/(\d)\s*B\b/g, '$1 bytes')
    .replace(/µs\b/g, 'microseconds')
    .replace(/\bMiB\b/g, 'mebibyte')
    .replace(/\bKiB\b/g, 'kibibyte')
    .replace(/\s*×\s*/g, ' times ')
    .replace(/([A-Za-z])<(?=[A-Za-z])/g, '$1 of ') // Vec<Vec<u8>> → "Vec of Vec of u8"
    .replace(/([A-Za-z0-9])>+/g, '$1')
    .replace(/(^|[\s(])_(?=[A-Za-z])/g, '$1') // _seen → "seen"
    .replace(/([A-Za-z0-9])_(?=[A-Za-z0-9])/g, '$1 '); // shared_preferences → "shared preferences"
}

// ── word alignment ───────────────────────────────────────────────────────────

/** Same normalisation as the page script, so words match on both sides. */
const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Pairs up two word lists that should be nearly identical, tolerating small
 * differences by skipping ahead on either side. Returns [indexA, indexB] pairs.
 */
function alignWords(a, b, window = 8) {
  const pairs = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      pairs.push([i++, j++]);
      continue;
    }
    const ai = a.slice(i + 1, i + 1 + window).indexOf(b[j]);
    const bj = b.slice(j + 1, j + 1 + window).indexOf(a[i]);
    if (ai !== -1 && (bj === -1 || ai <= bj)) i += ai + 1;
    else if (bj !== -1) j += bj + 1;
    else pairs.push([i++, j++]); // substitution: same slot, different spelling
  }
  return pairs;
}

/** Start time (seconds) of each word in `pieces`, from ElevenLabs' character alignment. */
function wordTimes(pieces, alignment) {
  const words = pieces.flatMap((p) =>
    (p.text.match(/\S+/g) ?? []).map((w) => ({ w, content: p.content })),
  );
  // Words as ElevenLabs saw them, each with the start time of its first character.
  const spoken = [];
  let current = null;
  alignment.characters.forEach((ch, k) => {
    if (/\s/.test(ch)) {
      current = null;
    } else if (current) {
      current.w += ch;
    } else {
      current = { w: ch, t: alignment.character_start_times_seconds[k] };
      spoken.push(current);
    }
  });

  const keep = words.map((w, k) => ({ ...w, k })).filter((w) => norm(w.w));
  const spokenKept = spoken.filter((s) => norm(s.w));
  const times = new Map();
  for (const [x, y] of alignWords(keep.map((w) => norm(w.w)), spokenKept.map((s) => norm(s.w)))) {
    times.set(keep[x].k, spokenKept[y].t);
  }
  return words.map((w, k) => ({ ...w, t: times.get(k) }));
}

// ── ElevenLabs ────────────────────────────────────────────────────────────────

async function synthesize(text, previousText, nextText) {
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}/with-timestamps?output_format=${OUTPUT_FORMAT}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      model_id: MODEL_ID,
      // Context around the chunk keeps intonation continuous across chunk boundaries.
      previous_text: previousText?.slice(-500) || undefined,
      next_text: nextText?.slice(0, 500) || undefined,
    }),
  });
  if (!res.ok) {
    throw new Error(`ElevenLabs ${res.status}: ${await res.text()}`);
  }
  const json = await res.json();
  if (!json.alignment?.characters) throw new Error('ElevenLabs response had no alignment data');
  return { audio: Buffer.from(json.audio_base64, 'base64'), alignment: json.alignment };
}

// ── Kokoro ────────────────────────────────────────────────────────────────────
// Kokoro returns audio only, no timings. Each sentence is synthesised on its own, so
// sentence start times are exact; words inside a sentence are spread across its speech
// in proportion to their length, with a little extra time after commas.

/** Splits at whitespace after sentence punctuation, so tokens like "demola.dev" stay whole. */
function sentences(text) {
  const out = [];
  for (const s of text.split(/(?<=[.!?…]["”')\]]*)\s+/)) {
    if (s.length <= KOKORO_MAX_CHARS) {
      out.push(s);
      continue;
    }
    let current = '';
    for (const clause of s.split(/(?<=[,;:])\s+/)) {
      if (current && current.length + clause.length + 1 > KOKORO_MAX_CHARS) {
        out.push(current);
        current = clause;
      } else {
        current = current ? `${current} ${clause}` : clause;
      }
    }
    if (current) out.push(current);
  }
  return out.filter((s) => norm(s));
}

/** First and last sample index that is louder than near-silence. */
function speechBounds(audio, threshold = 0.01) {
  let a = 0;
  let b = audio.length - 1;
  while (a < b && Math.abs(audio[a]) < threshold) a++;
  while (b > a && Math.abs(audio[b]) < threshold) b--;
  return [a, b];
}

let kokoroModel;
async function loadKokoro() {
  if (!kokoroModel) {
    // Built by hand rather than with KokoroTTS.from_pretrained, which can't pass ONNX
    // session options. By default ONNX Runtime starts a spinning thread per core; with
    // other apps (or several runs) competing for the CPU, one sentence can stall for
    // minutes. A small fixed pool per run avoids that.
    const { KokoroTTS } = await import('kokoro-js');
    const { StyleTextToSpeech2Model, AutoTokenizer } = await import('@huggingface/transformers');
    const session_options = { intraOpNumThreads: kokoroThreads, interOpNumThreads: 1 };
    const [model, tokenizer] = await Promise.all([
      StyleTextToSpeech2Model.from_pretrained(KOKORO_MODEL, { dtype: KOKORO_DTYPE, device: 'cpu', session_options }),
      AutoTokenizer.from_pretrained(KOKORO_MODEL),
    ]);
    kokoroModel = new KokoroTTS(model, tokenizer);
  }
  return kokoroModel;
}

async function encodeMp3(parts, rate) {
  const { Mp3Encoder } = await import('@breezystack/lamejs');
  const encoder = new Mp3Encoder(1, rate, MP3_KBPS);
  const out = [];
  for (const part of parts) {
    const pcm = new Int16Array(part.length);
    for (let i = 0; i < part.length; i++) pcm[i] = Math.max(-1, Math.min(1, part[i])) * 0x7fff;
    for (let i = 0; i < pcm.length; i += 1152) {
      const mp3 = encoder.encodeBuffer(pcm.subarray(i, i + 1152));
      if (mp3.length) out.push(Buffer.from(mp3));
    }
  }
  out.push(Buffer.from(encoder.flush()));
  return Buffer.concat(out);
}

async function renderKokoro(pieces) {
  const tts = await loadKokoro();
  const parts = [];
  const words = [];
  const starts = [];
  let samples = 0;
  let rate = 24000;
  const total = pieces.reduce((n, p) => n + sentences(p.text).length, 0);
  let done = 0;
  const started = Date.now();
  for (const piece of pieces) {
    for (const s of sentences(piece.text)) {
      if (done % 25 === 0 || process.env.KOKORO_DEBUG) {
        const secs = (Date.now() - started) / 1000;
        process.stdout.write(`         sentence ${done + 1}/${total}, ${Math.round(samples / rate)}s audio in ${Math.round(secs)}s\n`);
      }
      done++;
      const t0 = Date.now();
      const { audio, sampling_rate } = await tts.generate(spoken(s), { voice: kokoroVoice });
      if (process.env.KOKORO_DEBUG) {
        console.log(`         ${Date.now() - t0}ms for ${(audio.length / sampling_rate).toFixed(1)}s, ${s.length} chars`);
      }
      rate = sampling_rate;
      if (piece.content) {
        const [a, b] = speechBounds(audio);
        const ws = (s.match(/\S+/g) ?? []).filter((w) => norm(w));
        const weights = ws.map((w) => norm(w).length + 2 + (/[,;:]["”')]*$/.test(w) ? 4 : 0));
        const total = weights.reduce((x, y) => x + y, 0);
        let acc = 0;
        ws.forEach((w, k) => {
          words.push(w);
          starts.push(Math.round(((samples + a + ((b - a) * acc) / total) / rate) * 1000));
          acc += weights[k];
        });
      }
      parts.push(audio);
      samples += audio.length;
    }
    const pause = new Float32Array(Math.round(rate * 0.25)); // between paragraphs
    parts.push(pause);
    samples += pause.length;
  }
  return { audio: await encodeMp3(parts, rate), words, starts, seconds: samples / rate };
}

// ── mp3 joining ───────────────────────────────────────────────────────────────

const MPEG1_L3_KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MPEG1_SAMPLE_RATES = [44100, 48000, 32000];
const SAMPLES_PER_FRAME = 1152;

/**
 * Keeps only the MPEG audio frames of one response. Each response starts with an
 * ID3 tag and an "Info" frame recording that response's own length; left in a
 * joined file, players read the first one and report the wrong total duration.
 */
function audioFrames(buf) {
  const frames = [];
  let sampleRate = 44100;
  let i = 0;
  while (i + 4 <= buf.length) {
    if (buf.toString('latin1', i, i + 3) === 'ID3' && i + 10 <= buf.length) {
      i += 10 + ((buf[i + 6] << 21) | (buf[i + 7] << 14) | (buf[i + 8] << 7) | buf[i + 9]);
      continue;
    }
    const isMpeg1L3 = buf[i] === 0xff && (buf[i + 1] & 0xfe) === 0xfa;
    const kbps = MPEG1_L3_KBPS[buf[i + 2] >> 4];
    const rate = MPEG1_SAMPLE_RATES[(buf[i + 2] >> 2) & 0x3];
    if (!isMpeg1L3 || !kbps || !rate) {
      i++; // not a frame header (e.g. trailing ID3v1 tag); resync
      continue;
    }
    const len = Math.floor((144 * kbps * 1000) / rate) + ((buf[i + 2] >> 1) & 1);
    const frame = buf.subarray(i, i + len);
    const head = frame.toString('latin1', 0, 48);
    if (!head.includes('Info') && !head.includes('Xing')) frames.push(frame);
    sampleRate = rate;
    i += len;
  }
  return { frames, seconds: (frames.length * SAMPLES_PER_FRAME) / sampleRate };
}

// ── main ──────────────────────────────────────────────────────────────────────

async function loadManifest() {
  try {
    return JSON.parse(await readFile(MANIFEST_PATH, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
}

/**
 * Writes one article's entry (or removes it, with null). Re-reads the file first so
 * several runs going at once (e.g. one per article) don't overwrite each other.
 */
async function saveEntry(slug, entry) {
  const manifest = await loadManifest();
  if (entry) manifest[slug] = entry;
  else delete manifest[slug];
  const sorted = Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)));
  await writeFile(MANIFEST_PATH, `${JSON.stringify(sorted, null, 2)}\n`);
}

const currentVoice = (name) => (name === 'kokoro' ? kokoroVoice : voiceId);

/** The voice an existing manifest entry was made with. */
const entryVoice = (entry) =>
  entry.voice ?? ((entry.engine ?? 'elevenlabs') === 'kokoro' ? LEGACY_KOKORO_VOICE : voiceId);

/** Fingerprint of everything that shapes an article's audio for a given engine and voice. */
function hashFor(name, text, voice = currentVoice(name)) {
  const settings = name === 'kokoro' ? `kokoro\0${voice}\0${KOKORO_MODEL}\0${KOKORO_DTYPE}` : `${voice}\0${MODEL_ID}`;
  return createHash('sha256').update(`${FORMAT_VERSION}\0${settings}\0${text}`).digest('hex').slice(0, 16);
}

async function renderElevenLabs(chunks, texts) {
  const frames = [];
  const words = [];
  const starts = [];
  let offset = 0; // seconds of audio before the current chunk
  for (let i = 0; i < chunks.length; i++) {
    const { audio, alignment } = await synthesize(texts[i], texts[i - 1], texts[i + 1]);
    const part = audioFrames(audio);
    for (const w of wordTimes(chunks[i], alignment)) {
      if (w.content && w.t !== undefined && norm(w.w)) {
        words.push(w.w);
        starts.push(Math.round((offset + w.t) * 1000));
      }
    }
    frames.push(...part.frames);
    offset += part.seconds;
  }
  return { audio: Buffer.concat(frames), words, starts, seconds: offset };
}

async function main() {
  const files = (await readdir(WRITING_DIR)).filter((f) => f.endsWith('.md')).sort();
  const allSlugs = files.map((f) => f.replace(/\.md$/, ''));
  const unknown = onlySlugs.filter((s) => !allSlugs.includes(s));
  if (unknown.length) {
    console.error(`Unknown article slug(s): ${unknown.join(', ')}`);
    process.exit(1);
  }

  const manifest = await loadManifest();

  // Drop audio for articles that no longer exist.
  if (!dryRun) {
    for (const slug of Object.keys(manifest)) {
      if (!allSlugs.includes(slug)) {
        await rm(path.join(AUDIO_DIR, `${slug}.mp3`), { force: true });
        await rm(path.join(AUDIO_DIR, `${slug}.json`), { force: true });
        await saveEntry(slug, null);
        console.log(`removed  ${slug} (article deleted)`);
      }
    }
  }

  await mkdir(AUDIO_DIR, { recursive: true });
  let totalChars = 0;

  for (const slug of onlySlugs.length ? onlySlugs : allSlugs) {
    const { data, body } = parseArticle(await readFile(path.join(WRITING_DIR, `${slug}.md`), 'utf8'));
    const pieces = [
      { text: sentence(data.title ?? slug), content: false },
      { text: `By ${AUTHOR}.`, content: false },
      ...narrationPieces(body),
    ];
    const chunks = chunk(pieces);
    const texts = chunks.map((c) => spoken(chunkText(c)));
    const text = texts.join('\n\n');
    const hash = hashFor(engine, text);
    const file = `/audio/${slug}.mp3`;
    const timings = `/audio/${slug}.json`;

    if (dryRun) {
      console.log(`\n===== ${slug} (${text.length} chars, ${chunks.length} chunk(s)) =====\n${text}`);
      totalChars += text.length;
      continue;
    }

    // Compare against the engine and voice that made the existing audio, so it isn't
    // redone just because the default engine or voice changed. Use --force to re-voice.
    const entry = manifest[slug];
    const unchanged = entry && entry.hash === hashFor(entry.engine ?? 'elevenlabs', text, entryVoice(entry));
    if (!force && unchanged && existsSync(path.join(ROOT, 'public', file))) {
      console.log(`skip     ${slug} (unchanged, ${entry.engine ?? 'elevenlabs'} ${entryVoice(entry)})`);
      continue;
    }

    console.log(`generate ${slug} with ${engine} ${currentVoice(engine)} (${text.length} chars)`);
    const started = Date.now();
    const out = engine === 'kokoro' ? await renderKokoro(pieces) : await renderElevenLabs(chunks, texts);

    await writeFile(path.join(ROOT, 'public', file), out.audio);
    // `t` holds each word's start time in milliseconds.
    await writeFile(path.join(ROOT, 'public', timings), JSON.stringify({ words: out.words, t: out.starts }));
    // Saved after each article so a failure keeps prior progress.
    await saveEntry(slug, { file, timings, hash, engine, voice: currentVoice(engine), durationSec: Math.round(out.seconds) });
    console.log(`         ${Math.round(out.seconds)}s of audio in ${Math.round((Date.now() - started) / 1000)}s`);
    totalChars += text.length;
  }

  const where = engine === 'kokoro' ? 'Kokoro (local, free)' : 'ElevenLabs';
  console.log(`\n${dryRun ? 'Would send' : 'Sent'} ${totalChars.toLocaleString()} characters to ${where}.`);
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
