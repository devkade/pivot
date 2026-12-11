// The language a person writes in, read off the characters they wrote.
//
// It exists because the words an Executor reads first are Main's brief, not the person's own message: a brief written in
// English about a Korean request left the Executor writing every Report in English. The Ticket names the language instead,
// and the Executor writes in it.
//
// The reading is by script, which is what can be told apart without a model: Hangul is Korean, kana Japanese, Han Chinese
// when no kana is present, and the scripts below each name their own language. Latin letters are taken as English, which is
// the language Pivot's prompts and Reports are written in anyway; a settings `reportLanguage` names anything else without
// guessing.
//
// A script that names one language wins on a couple of characters, however much Latin surrounds it: a Korean sentence about
// this repository is mostly `PR`, `CI`, `executor` and `prompt`, and counting letters would call it English. The cost is the
// other way round (an English message quoting a Korean phrase reads as Korean), which a settings `reportLanguage` settles.

interface Script {
  readonly language: string;
  readonly pattern: RegExp;
}

// One character is not evidence: a name or a quoted word in a passing message says nothing about its language.
const MIN_CHARACTERS = 2;

const KANA = /[\u3040-\u30ff]/gu;
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff]/gu;
const LATIN = /[A-Za-z]/gu;

// Scripts that name one language; read in this order, so the first one present with enough characters wins.
const SCRIPTS: readonly Script[] = [
  { language: "ko", pattern: /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/gu },
  { language: "ru", pattern: /[\u0400-\u04ff]/gu },
  { language: "el", pattern: /[\u0370-\u03ff]/gu },
  { language: "ar", pattern: /[\u0600-\u06ff]/gu },
  { language: "he", pattern: /[\u0590-\u05ff]/gu },
  { language: "hi", pattern: /[\u0900-\u097f]/gu },
  { language: "th", pattern: /[\u0e00-\u0e7f]/gu },
];

function charactersOf(pattern: RegExp, text: string): number {
  return text.match(pattern)?.length ?? 0;
}

/** The language of a text as a code such as `ko`, or `undefined` when the text is too short or has no letters. */
export function languageOf(text: string): string | undefined {
  // Kana before Han, and before the count: a Japanese sentence writes its nouns in Han, so Han alone is what names Chinese.
  if (charactersOf(KANA, text) >= MIN_CHARACTERS) return "ja";
  for (const { language, pattern } of SCRIPTS) {
    if (charactersOf(pattern, text) >= MIN_CHARACTERS) return language;
  }
  if (charactersOf(HAN, text) >= MIN_CHARACTERS) return "zh";
  return charactersOf(LATIN, text) >= MIN_CHARACTERS ? "en" : undefined;
}

// The languages a settings file may name, in English for the sentence the Executor reads. A code that is not here is
// still named, as itself: the model knows the tag, and only this table would be guessing.
const NAMES: Readonly<Record<string, string>> = {
  ar: "Arabic",
  de: "German",
  el: "Greek",
  en: "English",
  es: "Spanish",
  fr: "French",
  he: "Hebrew",
  hi: "Hindi",
  it: "Italian",
  ja: "Japanese",
  ko: "Korean",
  nl: "Dutch",
  pl: "Polish",
  pt: "Portuguese",
  ru: "Russian",
  sv: "Swedish",
  th: "Thai",
  tr: "Turkish",
  uk: "Ukrainian",
  vi: "Vietnamese",
  zh: "Chinese",
};

/** The English name of a language code, or the code itself when the table does not know it. */
export function languageName(language: string): string {
  return NAMES[language] ?? language;
}
