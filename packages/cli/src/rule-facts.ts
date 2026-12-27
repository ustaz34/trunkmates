import { prose } from "./rules.js";

/**
 * What a shorter text must still say somewhere. Shortening rewrites sentences, so the facts in them are
 * looked up and not the sentences: what stands in backticks and in blocks of code, and in the open every
 * path, file, link, flag, name_like_this, date and number.
 */
export interface Fact {
  line: number;
  what: string;
  /** Any of these is enough: "port 30" also stands in "Port: 30", "14 days" in "14 days at most". */
  forms: string[];
  /** Compared without case and marks, see `loose`. */
  loose: boolean;
}

/** Scripts that write words without a space between them, or a number and its unit. */
const JOINED = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}";
const BORDER = new RegExp(`(?<=[${JOINED}])(?=[^${JOINED}\\s])|(?<=[^${JOINED}\\s])(?=[${JOINED}])`, "gu");
const LETTER = new RegExp(`(?![${JOINED}])[\\p{L}\\p{N}_]`, "u");
const NAME = `(?:(?![${JOINED}])[\\p{L}\\p{N}_.@*-]|\\{[^\\s{}]*\\})`;

const LINK = /https?:\/\/[^\s<>"'|`)\]}，。、；：！？（）【】《》「」『』]+/gu;
const RUN = /(?<![\w-])(?:(?:npm|pnpm|yarn|bun) run|npx) [\w@:./-]+/g;
const PATH = new RegExp(`(?<![\\p{L}\\p{N}_:./\\\\-])(?:~|\\.{1,2})?/?(?:${NAME}+/)+${NAME}*`, "gu");
const FILE = /(?<![\p{L}\p{N}_./\\-])(?:\.[a-z][\w.-]*|[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*\.[a-z][a-z0-9]{1,4})(?![\p{L}\p{N}_/])/gu;
const FLAG = /(?<![^\s(])--[a-z][\w-]*/g;
const SNAKE = /(?<![\p{L}\p{N}_])[\p{L}\p{N}]+(?:_+[\p{L}\p{N}]+)+(?![\p{L}\p{N}_])/gu;

/** "and/or" is no path; "src/a.ts", "./run", "docs/" and "src/components/ui" are. */
const isPath = (p: string) => /\.[a-z][a-z0-9]{0,5}$/i.test(p) || /^(~|\.{1,2})?\//.test(p) || p.endsWith("/") || p.split("/").length > 2;

/** One line, whatever was broken into several; "15 %" is "15%". */
export const flat = (text: string) => text.replace(/\s+/g, " ").replace(/(\d) (?=[%₺$€£])/g, "$1");

/** Without the marks around a number: "| Limit | 30 |", "limit: **30**" and "limit=30" say the same. */
const unmarked = (text: string) =>
  text.replace(/[*()[\]"“”„«»|`（）]+|[:=：](?=\s|$)|(?<=\p{L})[:=：](?=\d)/gu, " ").replace(BORDER, " ").replace(/\s+/g, " ");
export const loose = (flatText: string) => unmarked(flatText).toLowerCase();

/** Every word with a digit in it. A small number says little by itself, so it goes with the word next to it. */
function numbers(plain: string): Array<Omit<Fact, "line">> {
  const raw = unmarked(plain).trim().split(" ");
  const words = raw.map((w) => w.replace(/^[^\p{L}\p{N}#%$€₺£§@+./-]+|[^\p{L}\p{N}%$€₺£+]+$/gu, ""));
  return words.flatMap((w, i) => {
    if (!/\d/.test(w)) return [];
    if (!/^\d{1,3}$/.test(w)) return [{ what: w, forms: [w.toLowerCase()], loose: true }];
    const before = /^\p{L}{3,}$/u.test(raw[i - 1] ?? "") && raw[i]!.startsWith(w) ? `${raw[i - 1]} ${w}` : null;
    const after = /^\p{L}+$/u.test(words[i + 1] ?? "") && raw[i]!.endsWith(w) && raw[i + 1]!.startsWith(words[i + 1]!) ? `${w} ${words[i + 1]}` : null;
    const forms = [after, before].filter((f) => f !== null);
    return [{ what: forms[0] ?? w, forms: (forms.length > 0 ? forms : [w]).map((f) => f.toLowerCase()), loose: true }];
  });
}

export function facts(raw: string): Fact[] {
  const { text, code, commands } = prose(raw);
  return text.flatMap((line, i) => {
    const parts = line.split("`");
    // A drawn tree is no command; the note behind a command is read like any sentence.
    const drawn = /[\u2500-\u257F]/.test(code[i]!);
    const note = commands[i] && !drawn ? commands[i]!.search(/(?<!\S)#/) : -1;
    const exact = [...parts.filter((_, n) => n % 2 === 1), drawn ? "" : note < 0 ? code[i]! : code[i]!.slice(0, note)];
    // What was taken out leaves a mark: the words on its two sides are no neighbours.
    let plain = [...parts.filter((_, n) => n % 2 === 0), note < 0 ? "" : code[i]!.slice(note + 1)].join(" ; ").replace(/^\s*(?:>\s*)*(?:[-*+]\s+)?(?:#+\s+)?\d+[.)]\s+/, "");
    for (const pattern of [LINK, RUN, PATH, FILE, FLAG, SNAKE]) {
      plain = plain.replace(pattern, (found) => {
        const what = found.replace(pattern === PATH ? /[.,;:*_-]+$/ : /[.,;:!?*_-]+$/, "");
        if (pattern === PATH && !isPath(what)) return found;
        exact.push(what);
        return " ; ";
      });
    }
    return [
      ...exact.map((e) => flat(e).trim()).filter((e) => e.length > 1 && /[\p{L}\p{N}]/u.test(e)).map((e) => ({ what: e, forms: [e], loose: false })),
      ...numbers(flat(plain))
    ].map((f) => ({ line: i + 1, ...f }));
  });
}

const is = (c: string | undefined) => c !== undefined && LETTER.test(c);

/** By itself, not as part of a longer one: no "npm run test" in "npm run test:unit", no "5 days" in "2.5 days". */
export function stands(text: string, what: string): boolean {
  const link = what.startsWith("http");
  const starts = (at: number) => (is(what[0]) ? !is(text[at - 1]) && !(/[.,:-]/.test(text[at - 1] ?? "") && is(text[at - 2])) : !/[.#%-]/.test(what[0]!) || !is(text[at - 1]));
  const ends = (end: number) => !is(what.at(-1)) || (!is(text[end]) && !((link ? /[.,:/?#&=-]/ : /[.,:-]/).test(text[end] ?? "") && is(text[end + 1])));
  for (let at = text.indexOf(what); at >= 0; at = text.indexOf(what, at + 1)) if (starts(at) && ends(at + what.length)) return true;
  return false;
}
