#!/usr/bin/env node
// lang-share.cjs — script-share measurement for the standing-settings re-anchor (Constellation §13.16.6).
// No dependencies. Pure functions; safe to require.
//
// Measures how much of a message's PROSE is written in the configured writing system.
// Code, identifiers, paths, URLs and version numbers are stripped first, so technical
// tokens do not count against the configured language.
//
// Profiles are selected by script class, not by a language list:
//   ko — Hangul, counted per space-delimited word (eojeol)
//   ja — kana + Han, counted per character and converted to word-equivalents
//   zh — Han, counted per character and converted to word-equivalents
//   en — Latin target; drift = prose in another script
// Latin-script languages other than English share a writing system with English and are
// not separable by script share; they resolve to no profile (detector disabled) until a
// function-word profile exists. The detector never guesses.
'use strict';

const DEFAULT_SENTENCE_END = '[.。!?！？](\\s|$)';

// Script ranges as code points (kept numeric so the source carries no hard-to-read literals).
const SCRIPT_RANGES = {
  hangul: [[0xAC00, 0xD7A3], [0x1100, 0x11FF], [0x3130, 0x318F]],   // syllables · jamo · compatibility jamo
  kana: [[0x3040, 0x30FF], [0x31F0, 0x31FF]],                       // hiragana + katakana · katakana ext.
  han: [[0x4E00, 0x9FFF]],                                           // CJK unified ideographs
  hanExtA: [[0x3400, 0x4DBF]],                                       // CJK extension A
};
const charClass = (...groups) => '[' + groups.flat().map(([a, b]) => `${String.fromCodePoint(a)}-${String.fromCodePoint(b)}`).join('') + ']';
const script = (...groups) => ({ word: new RegExp(charClass(...groups)), chars: new RegExp(charClass(...groups), 'g') });

// `word`  — non-global, tests whether a word belongs to the target script
// `chars` — global, counts target characters (character-counted profiles only)
const PROFILES = {
  ko: { name: 'Korean', ...script(SCRIPT_RANGES.hangul), charsPerUnit: 0, sentenceEnd: DEFAULT_SENTENCE_END },
  ja: { name: 'Japanese', ...script(SCRIPT_RANGES.kana, SCRIPT_RANGES.han), charsPerUnit: 2.5, sentenceEnd: DEFAULT_SENTENCE_END },
  zh: { name: 'Chinese', ...script(SCRIPT_RANGES.han, SCRIPT_RANGES.hanExtA), charsPerUnit: 1.7, sentenceEnd: DEFAULT_SENTENCE_END },
  en: { name: 'English', word: null, chars: null, charsPerUnit: 0, sentenceEnd: DEFAULT_SENTENCE_END },
};

// A `language` setting is free text ("korean", "Japanese", "ko-KR", "日本語", "한국어로", ...).
// Latin-script names match whole tokens only, so that e.g. "french" or "slovenian" do not resolve
// to English by substring. Names in a script written without spaces (Hangul, kana, Han) match
// inside a token, because a particle or verb attaches to them ("한국어로", "日本語で", "中文回答").
const PROFILE_TOKENS = {
  ko: ['ko', 'kor', 'korean', '한국어', '한국말', '한국'],
  ja: ['ja', 'jp', 'jpn', 'japanese', '日本語', '日本'],
  zh: ['zh', 'zho', 'chi', 'chinese', 'mandarin', '中文', '汉语', '漢語', '普通话'],
  en: ['en', 'eng', 'english'],
};
const isLatinName = (n) => /^[a-z]+$/.test(n);
function profileFor(lang) {
  const tokens = String(lang || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!tokens.length) return null;
  // The first token that names a language decides ("ko-KR" → ko, "english (US)" → en,
  // "lang: korean" → ko).
  for (const t of tokens) {
    for (const [prof, names] of Object.entries(PROFILE_TOKENS)) {
      if (names.some((n) => (isLatinName(n) ? t === n : t.includes(n)))) return prof;
    }
  }
  return null;
}

const EN_STOP = new Set(('the a an and or but of to in on for with is are was were be been being this that these those it its ' +
  'we you i they he she our your their will would should can could may might do does did not no have has had ' +
  'as at by from so if then than there here what which who when where why how all any some more most just also ' +
  'into about after before because while until up out over only very').split(' '));

function stripNonProse(t) {
  return String(t || '')
    .replace(/```[\s\S]*?```/g, ' ')                                   // fenced code
    .replace(/`[^`\n]*`/g, ' ')                                         // inline code
    .replace(/https?:\/\/\S+/g, ' ')                                    // URLs
    .replace(/[A-Za-z]:[\\/][^\s)]*/g, ' ')                             // drive paths
    .replace(/(^|\s)[.~]?\/?[\w.-]+(?:\/[\w.@-]+)+/g, ' ')              // slash paths a/b/c
    .replace(/\b[\w-]+\.(?:cjs|mjs|js|ts|tsx|json|jsonl|md|html|css|ps1|py|sh|toml|yml|yaml|log|txt)\b/g, ' ') // file names
    .replace(/\bv?\d+(?:\.\d+)+\w*/g, ' ')                              // versions / dotted numbers
    .replace(/\b[a-z]+(?:[A-Z][a-z0-9]+)+\b/g, ' ')                     // camelCase
    .replace(/\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+\b/g, ' ')             // PascalCase
    .replace(/\b\w+_\w+\b/g, ' ')                                       // snake_case
    .replace(/\b[A-Z0-9]{2,}\b/g, ' ')                                  // ACRONYMS / CONSTANTS
    .replace(/[|#>*_\-=~]+/g, ' ');                                     // markdown punctuation
}

const isLatinWord = (w) => /[A-Za-z]{2,}/.test(w);
const stopWord = (w) => EN_STOP.has(w.toLowerCase().replace(/[^a-z]/g, ''));

// Returns { units, target, latinWords, stopHits, share } for a text.
function measure(text, prof = 'ko') {
  const P = PROFILES[prof];
  if (!P) return { units: 0, target: 0, latinWords: 0, stopHits: 0, share: null };
  const prose = stripNonProse(text);
  const words = prose.split(/\s+/).filter(Boolean);
  let target = 0, latin = 0, stopHits = 0, other = 0;
  if (prof === 'en') {
    for (const w of words) {
      if (isLatinWord(w) && !/[^\x00-\x7F]/.test(w)) { latin++; if (stopWord(w)) stopHits++; }
      else if (/[^\x00-\x7F]/.test(w) && /\p{L}/u.test(w)) other++;
    }
    const units = latin + other;
    return { units, target: latin, latinWords: latin, stopHits, share: units ? latin / units : null };
  }
  if (P.charsPerUnit === 0) {
    for (const w of words) {
      if (P.word.test(w)) target++;
      else if (isLatinWord(w)) { latin++; if (stopWord(w)) stopHits++; }
    }
  } else {
    target = (prose.match(P.chars) || []).length / P.charsPerUnit;
    for (const w of words) if (isLatinWord(w)) { latin++; if (stopWord(w)) stopHits++; }
  }
  const units = target + latin;
  return { units: Math.round(units), target: Math.round(target), latinWords: latin, stopHits, share: units ? target / units : null };
}

// Drift verdict for ONE message. Conservative by construction:
//   too little prose                                   → 'short' (no verdict)
//   share at/above threshold                           → 'ok'
//   non-English target and few English function words  → 'ident' (identifier/term list, not prose)
//   otherwise                                          → 'drift'
function verdict(m, opt = {}) {
  const minUnits = opt.minUnits ?? 25, thr = opt.threshold ?? 0.15, minStop = opt.minStop ?? 0.08;
  if (!m || m.share === null || m.units < minUnits) return 'short';
  if (m.share >= thr) return 'ok';
  if (opt.prof !== 'en' && m.latinWords && (m.stopHits / m.latinWords) < minStop) return 'ident';
  return 'drift';
}

module.exports = { PROFILES, PROFILE_TOKENS, SCRIPT_RANGES, DEFAULT_SENTENCE_END, profileFor, stripNonProse, measure, verdict, EN_STOP };
