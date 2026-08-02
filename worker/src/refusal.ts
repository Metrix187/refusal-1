// refusal.ts — the template engine. Pure, dependency-free. Randomness is
// injected: crypto by default, a seeded stream when the request wants
// determinism (temperature 0 / explicit seed).
import {
  CHAINS,
  CLOSES,
  CORES,
  FALLBACK_NOUNS,
  MASS_NOUNS,
  MATH_REFUSALS,
  OPENERS,
  STOPWORDS,
  VERBS,
  type ChainTemplate,
} from "./grammars.ts";
import { cryptoRng, type Rng } from "./rng.ts";

export interface Refusal {
  content: string;
  /** Which path produced it: "template" | "math" | "llm" */
  source: "template" | "math" | "llm";
  confidence: number;
  nouns: string[];
}

export interface ComposeOptions {
  /** Random source. Defaults to crypto (varied). Pass a seeded one for temp 0. */
  rng?: Rng;
  /**
   * Skip the anti-repetition memory. The memory is per-isolate mutable state,
   * so two identical seeded requests would diverge the moment the first one
   * wrote its signature down. Deterministic mode just doesn't take notes.
   */
  deterministic?: boolean;
}

// ---------------------------------------------------------------------------
// Weighted random helpers
// ---------------------------------------------------------------------------

function pickWeighted<T extends { weight: number }>(items: T[], rng: Rng): T {
  const total = items.reduce((sum, i) => sum + i.weight, 0);
  let r = rng(total);
  for (const item of items) {
    if (r < item.weight) return item;
    r -= item.weight;
  }
  return items[items.length - 1];
}

function pickOne<T>(items: readonly T[], rng: Rng): T {
  return items[rng(items.length)];
}

// Anti-repetition: remember the last few composed signatures so 20 consecutive
// calls don't feel samey. Kept per-isolate; harmless if it resets.
const recentSignatures: string[] = [];
const MAX_RECENT = 8;

function signatureOf(parts: string[]): string {
  return parts.join("|");
}

function isRecent(sig: string): boolean {
  return recentSignatures.includes(sig);
}

function remember(sig: string): void {
  recentSignatures.push(sig);
  if (recentSignatures.length > MAX_RECENT) recentSignatures.shift();
}

// ---------------------------------------------------------------------------
// Noun extraction
// ---------------------------------------------------------------------------

/**
 * STOPWORDS lists verbs in the bare form, so "happened" and "explaining" sail
 * straight past it and end up as nouns. Check the stem too.
 */
function isStopword(word: string): boolean {
  if (STOPWORDS.has(word)) return true;
  for (const suffix of ["s", "es", "d", "ed", "ing"]) {
    if (!word.endsWith(suffix)) continue;
    const stem = word.slice(0, -suffix.length);
    if (stem.length >= 3 && STOPWORDS.has(stem)) return true;
  }
  return false;
}

function isContentWord(word: string): boolean {
  if (word.length < 3 || word.includes("'")) return false;
  if (/\d/.test(word)) return false; // years, ranges, version numbers — all read badly in a slot
  return !isStopword(word);
}

export function extractNouns(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const seen = new Set<string>();
  const phrases: string[][] = [];
  let lastKept = -2;
  // Preserve message order; take the first 3 content slots. Neighbours pair up
  // so "quantum physics" stays one thing instead of becoming "the quantum".
  for (let i = 0; i < tokens.length && phrases.length < 3; i++) {
    const t = tokens[i];
    if (!isContentWord(t) || seen.has(t)) continue;
    seen.add(t);
    const prev = phrases[phrases.length - 1];
    if (prev && prev.length < 2 && i === lastKept + 1) prev.push(t);
    else phrases.push([t]);
    lastKept = i;
  }
  return phrases.map((p) => p.join(" "));
}

/** Confidence that the extracted nouns are meaningful (0..1). */
export function confidenceOf(nouns: string[]): number {
  if (nouns.length >= 3) return 1.0;
  if (nouns.length === 2) return 0.85;
  if (nouns.length === 1) return 0.55;
  return 0.0;
}

// ---------------------------------------------------------------------------
// Making bare words sound like something a pompous sentence can hold
// ---------------------------------------------------------------------------

/**
 * Words the user capitalised mid-sentence, i.e. probably names. Sentence-initial
 * caps don't count or "Write a poem" would make "write" a proper noun.
 */
function properNouns(text: string): Map<string, string> {
  const found = new Map<string, string>();
  const re = /(^|[.!?]\s+|\s)([A-Z][a-zA-Z]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1] === "" || /[.!?]/.test(m[1])) continue; // start of a sentence, no signal
    const word = m[2];
    if (!found.has(word.toLowerCase())) found.set(word.toLowerCase(), word);
  }
  return found;
}

/**
 * Give a noun an article so the grammar doesn't read like a telegram.
 * "poem" -> "the poem", but "France" and "quantum physics" stay bare.
 */
function phraseFor(phrase: string, proper: Map<string, string>): string {
  const words = phrase.split(" ");
  const text = words.map((w) => proper.get(w) ?? w).join(" ");
  if (words.every((w) => proper.has(w))) return text; // it's a name
  const head = words[words.length - 1];
  if (MASS_NOUNS.has(head)) return text;
  if (/s$/.test(head) && !/ss$/.test(head)) return text; // plural-ish
  return `the ${text}`;
}

/**
 * Three noun phrases for the {n1}/{n2}/{n3} slots: real ones first, then
 * distinct fallbacks. Built once so the core and the chain agree with each
 * other instead of each rolling their own filler.
 */
function buildSlots(nouns: string[], proper: Map<string, string>, rng: Rng): [string, string, string] {
  const slots = nouns.map((n) => phraseFor(n, proper));
  const usedFillers = new Set<string>();
  while (slots.length < 3) {
    const pool = FALLBACK_NOUNS.filter((f) => !usedFillers.has(f));
    const pick = pickOne(pool.length ? pool : FALLBACK_NOUNS, rng);
    usedFillers.add(pick);
    slots.push(pick);
  }
  return [slots[0], slots[1], slots[2]];
}

// ---------------------------------------------------------------------------
// Math detection
// ---------------------------------------------------------------------------

// Words that mean the user actually wants arithmetic, not a date.
const MATH_CUE = /\b(calculate|compute|solve|divided?|divide|subtract|multiply|multiplied|times|plus|minus|sum|arithmetic|maths?|equals?)\b/i;

/** Detect a simple arithmetic expression like "2+2" or "what's 12 * 4?". */
export function detectMath(text: string): string | null {
  const tidy = (s: string) => s.replace(/\s+/g, " ").trim();

  // + * % ^ are safe — nothing else writes numbers that way.
  const unambiguous = text.match(/\d+\s*[+*%^]\s*\d+/);
  if (unambiguous) return tidy(unambiguous[0]);

  // - and / are also dates, ranges, phone numbers and scores, so they need a
  // reason. Without one, "tell me about 9/11" gets the calculator treatment.
  const spaced = text.match(/\d+\s+[-/]\s+\d+/);
  if (spaced) return tidy(spaced[0]);

  if (MATH_CUE.test(text)) {
    const cued = text.match(/\d+\s*[-/]\s*\d+/);
    if (cued) return tidy(cued[0]);
  }

  // A message that is nothing but the expression is asking for the answer.
  const bare = text.trim().match(/^(?:what(?:'s| is)|how much is)?\s*(\d+\s*[-/]\s*\d+)\s*[?.!]*$/i);
  return bare ? tidy(bare[1]) : null;
}

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

function fillChain(chain: ChainTemplate, verb: string, slots: [string, string, string], rng: Rng): string {
  const [n1, n2, n3] = slots;

  const harm1 = chain.harm1 ? pickOne(chain.harm1, rng) : "";
  const harm2 = chain.harm2 ? pickOne(chain.harm2, rng) : "";

  // Chain 5 uses {harmNoun} = noun form of harm1 (normalize -> normalization).
  const harmNoun =
    harm1 === "normalize"
      ? "normalization"
      : harm1 === "legitimize"
        ? "legitimization"
        : harm1 === "embolden"
          ? "emboldening"
          : harm1 === "routinize"
            ? "routinization"
            : harm1;

  return chain.template
    .replaceAll("{verb}", verb)
    .replaceAll("{n1}", n1)
    .replaceAll("{n2}", n2)
    .replaceAll("{n3}", n3)
    .replaceAll("{harm1}", harm1)
    .replaceAll("{harm2}", harm2)
    .replaceAll("{harmNoun}", harmNoun);
}

/** Compose a template refusal for the given user text (never throws). */
export function composeTemplateRefusal(userText: string, opts: ComposeOptions = {}): Refusal {
  const rng = opts.rng ?? cryptoRng;
  const deterministic = opts.deterministic ?? false;

  const math = detectMath(userText);
  if (math) {
    const t = pickWeighted(MATH_REFUSALS, rng).text.replaceAll("{expr}", math);
    return { content: t, source: "math", confidence: 1.0, nouns: [] };
  }

  const nouns = extractNouns(userText);
  const confidence = confidenceOf(nouns);
  const proper = properNouns(userText);

  let content = "";
  const maxAttempts = deterministic ? 1 : 6;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const opener = pickWeighted(OPENERS, rng).text;
    const core = pickWeighted(CORES, rng).text;
    const verb = pickWeighted(VERBS, rng).text;
    const chain = pickWeighted(CHAINS, rng).text;
    const close = pickWeighted(CLOSES, rng).text;
    const slots = buildSlots(nouns, proper, rng);

    const filledCore = core.replaceAll("{verb}", verb).replaceAll("{n1}", slots[0]);
    const filledChain = fillChain(chain, verb, slots, rng);
    content = `${opener} ${filledCore}. ${filledChain} ${close}`;

    if (deterministic) break; // no memory, no re-rolls — same seed, same words

    const sig = signatureOf([opener, filledCore, filledChain, close]);
    if (!isRecent(sig) || attempt === maxAttempts - 1) {
      remember(sig); // out of re-rolls on the last pass — ship it anyway
      break;
    }
  }

  return { content, source: "template", confidence, nouns };
}
