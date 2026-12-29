import fs from "node:fs";
import path from "node:path";
import { AGENT_BRAIN_RULE_END, AGENT_BRAIN_RULE_START, say } from "@agent-brain/shared";
import { collectMarkdownFiles } from "./claude-config.js";
import { LOCAL_STATE_DIR, localStateFile, splitNul, tryRunGit } from "./git.js";
import { type Fact, facts, flat, loose, stands } from "./rule-facts.js";
import { type RulesCheck, bare, inside, isFile, isWithin, num, readText, repoFiles, shortPath, totalChars, totalLines } from "./rules.js";

/** A copy of the rules before somebody tidies them up, and afterwards what became of them. */

interface Copy {
  at: string;
  lines: number;
  chars: number;
  /** `from`: in the project, else the whole path. */
  files: Array<{ from: string; copy: string }>;
}

export interface RulesDiff {
  at: string;
  folder: string;
  /** Lines read at every start, before and now. */
  lines: [number, number];
  /** Characters of the skill descriptions, before and now. */
  chars: [number, number];
  /** Lines that stand word for word in another file now. */
  moved: Array<{ to: string; lines: number }>;
  /** Lines that stand nowhere word for word: shortened, reworded or dropped. */
  changed: number;
  /** Facts of the old text that stand nowhere any more. */
  lost: Array<{ at: string; what: string }>;
  /** Facts that only a file has to which no rule and no skill leads. */
  elsewhere: Array<{ at: string; what: string; to: string }>;
}

/** The rule files and skills of the project; one that nobody reads belongs into the copy, but is no place for a rule. */
const projectFiles = (cwd: string, c: RulesCheck, unread: boolean): string[] =>
  [...c.files.map((f) => f.path), ...c.later, ...(unread ? c.agentsUnread : []), ...c.onDemand.map((o) => o.path)].map((f) => path.join(cwd, f));

/** The user's own, with every note MEMORY.md can lead to. */
const ownFiles = (c: RulesCheck): Array<{ file: string; root: string }> =>
  c.own.flatMap(({ path: file, root }) => [...new Set([file, ...(path.basename(file) === "MEMORY.md" ? collectMarkdownFiles(path.dirname(file)) : [])])].map((f) => ({ file: f, root })));

export function saveRules(cwd: string, c: RulesCheck, now = new Date()): { at: string; files: number } {
  const ignore = localStateFile(cwd, `${LOCAL_STATE_DIR}/.gitignore`);
  const name = `${LOCAL_STATE_DIR}/rules-${now.toISOString().slice(0, 19).replaceAll(":", "-")}`;
  let at = name;
  for (let n = 2; fs.existsSync(path.join(cwd, at)); n += 1) at = `${name}-${n}`;
  const roots = [...new Set(c.own.map((o) => o.root))];
  const user = (root: string) => (roots.indexOf(root) > 0 ? `user-${roots.indexOf(root) + 1}` : "user");
  const files = [
    ...projectFiles(cwd, c, true).map((file) => ({ from: inside(cwd, file), copy: `project/${inside(cwd, file)}` })),
    ...ownFiles(c).map(({ file, root }) => ({ from: file, copy: `${user(root)}/${inside(root, file)}` }))
  ];
  // The folder hides itself before the first line of a private note is in it, whatever the project ignores.
  fs.mkdirSync(path.join(cwd, at), { recursive: true });
  fs.writeFileSync(ignore, "*\n");
  for (const f of files) {
    const to = path.join(cwd, at, f.copy);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.resolve(cwd, f.from), to);
  }
  const copy: Copy = { at: now.toISOString(), lines: totalLines(c), chars: totalChars(c), files };
  fs.writeFileSync(path.join(cwd, at, "copy.json"), JSON.stringify(copy, null, 2));
  return { at, files: files.length };
}

/** The list `saveRules` left. Whatever else stands there came from somebody else, and is not followed. */
function readCopy(cwd: string, folder: string): Copy {
  const file = localStateFile(cwd, `${folder}/copy.json`);
  let saved: Partial<Copy> | null = null;
  try {
    saved = JSON.parse(readText(file)) as Partial<Copy> | null;
  } catch {
    // said below
  }
  const { at, lines, chars, files } = saved ?? {};
  if (typeof at === "string" && typeof lines === "number" && typeof chars === "number" && Array.isArray(files) && files.every((f) => typeof f?.from === "string" && typeof f.copy === "string")) return { at, lines, chars, files };
  throw new Error(say(`${folder} klasöründeki kopya 'trunkmates rules --save' ile alınmamış ya da bozulmuş; silip yeniden alın.`, `The copy in ${folder} was not made by 'trunkmates rules --save', or is broken; delete it and make a new one.`));
}

/** What an agent sees of the user's text: our block is not theirs to lose, a comment is not shown. Line numbers stay. */
function theirs(raw: string): string {
  const start = raw.indexOf(AGENT_BRAIN_RULE_START);
  const end = raw.indexOf(AGENT_BRAIN_RULE_END);
  return bare(start < 0 || end < start ? raw : raw.slice(0, start) + raw.slice(start, end).replace(/[^\n]/g, "") + raw.slice(end + AGENT_BRAIN_RULE_END.length));
}

const keyOf = (line: string): string | null => {
  const words = line.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.length < 4 ? null : words.join(" ");
};

/** Every Markdown file below, also behind a link; a skill may have the name of a build folder. */
function markdownBelow(dir: string, seen = new Set<string>()): string[] {
  if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  const real = fs.realpathSync.native(dir);
  if (seen.has(real)) return [];
  seen.add(real);
  return fs.readdirSync(dir).sort().flatMap((name) => {
    const at = path.join(dir, name);
    if (name.endsWith(".md") && isFile(at)) return [at];
    return /^(node_modules|\.git)$/.test(name) ? [] : markdownBelow(at, seen);
  });
}

/** The documents of the project that these files name. */
function documentsNamedIn(cwd: string, files: string[]): string[] {
  const byName = new Map<string, string[]>();
  for (const f of repoFiles(cwd)) if (f.endsWith(".md")) byName.set(path.posix.basename(f), [...(byName.get(path.posix.basename(f)) ?? []), f]);
  const found = new Set<string>();
  for (const file of files) {
    for (const [name] of theirs(readText(file)).matchAll(/(?<![\p{L}\p{N}_.@~/:-])[\p{L}\p{N}_.@~/-]+\.md(?![\p{L}\p{N}_])/gu)) {
      const next = [path.resolve(path.dirname(file), name), path.join(cwd, name)].find((f) => isWithin(cwd, f) && isFile(f));
      const same = next ? [] : (byName.get(path.posix.basename(name)) ?? []).filter((f) => f === name || f.endsWith(`/${name}`));
      if (next) found.add(next);
      else if (same.length === 1 && isFile(path.join(cwd, same[0]!))) found.add(path.join(cwd, same[0]!));
    }
  }
  return [...found];
}

/** A text that is searched many times: brought into its second form only when a number asks for it. */
function searcher(text: string): (f: Pick<Fact, "forms" | "loose">) => boolean {
  const plain = flat(text);
  let low: string | undefined;
  return (f) => f.forms.some((form) => stands(f.loose ? (low ??= loose(plain)) : plain, form));
}

/** Every run of plain letters and digits as a number, capitals as small letters: a large project has a hundred megabytes of documents. */
function wordsOf(bytes: Uint8Array, wanted?: Set<number>): Set<number> {
  const out = new Set<number>();
  let word = 0;
  for (let i = 0; i <= bytes.length; i += 1) {
    const b = i < bytes.length ? bytes[i]! : 0;
    const c = b >= 65 && b <= 90 ? b + 32 : b;
    if ((c >= 97 && c <= 122) || (c >= 48 && c <= 57)) word = (Math.imul(word, 31) + c) | 0;
    else if (word !== 0) {
      if (!wanted || wanted.has(word)) out.add(word);
      word = 0;
    }
  }
  return out;
}

/** Which of these files still has them, the first one counts. Each is read once, and looked at closely only when it has all words of one. */
function lookFor<F extends Pick<Fact, "forms" | "loose">>(files: Iterable<string>, gone: F[]): Map<F, string> {
  const found = new Map<F, string>();
  const words = new Map(gone.map((f) => [f, f.forms.map((form) => [...wordsOf(Buffer.from(form))])]));
  const wanted = new Set([...words.values()].flat(2));
  for (const file of files) {
    if (found.size === gone.length) break;
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(file);
    } catch {
      continue; // git still lists a document that somebody deleted
    }
    const there = wordsOf(bytes, wanted);
    const maybe = gone.filter((f) => !found.has(f) && words.get(f)!.some((form) => form.every((w) => there.has(w))));
    if (maybe.length === 0) continue;
    const has = searcher(theirs(bytes.toString("utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n")));
    for (const f of maybe) if (has(f)) found.set(f, file);
  }
  return found;
}

/** Null when nobody made a copy yet. */
export function compareRules(cwd: string, c: RulesCheck): RulesDiff | null {
  const dir = path.join(cwd, LOCAL_STATE_DIR);
  // Ours are never in git: one that is came with the repository.
  // On Windows and macOS another spelling is the same folder.
  const inGit = tryRunGit(["ls-files", "-z", "--", `:(icase)${LOCAL_STATE_DIR}`], cwd);
  if (inGit === null && tryRunGit(["rev-parse", "--git-dir"], cwd) !== null) return null;
  const parts = splitNul(inGit ?? "").map((f) => f.split("/"));
  // The folder itself as one entry: a link, or a repository of its own. Nothing in it is ours.
  if (parts.some((p) => p.length < 2)) return null;
  const tracked = new Set(parts.map((p) => p[1]!.toLowerCase()));
  const newest = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((n) => /^rules-\d/.test(n) && !tracked.has(n.toLowerCase()) && isFile(path.join(dir, n, "copy.json"))).sort().at(-1);
  if (!newest) return null;
  const folder = `${LOCAL_STATE_DIR}/${newest}`;
  const saved = readCopy(cwd, folder);

  // Where a rule can stand now: what an agent is led to. A rule of the project does not belong into the notes of one user.
  const claude = path.join(cwd, ".claude");
  const rules = [...new Set([...projectFiles(cwd, c, false), ...["skills", "skills-unused", "agents", "commands", "rules"].flatMap((d) => markdownBelow(path.join(claude, d)))])];
  const project = [...new Set([...rules, ...documentsNamedIn(cwd, rules)])];
  const own = ownFiles(c).map((o) => o.file);
  const texts = new Map([...project, ...own].map((f) => [f, theirs(readText(f))]));
  const where = new Map<string, string>();
  const keys = new Map<string, Set<string>>();
  for (const [file, text] of texts) {
    const all = new Set(text.split("\n").flatMap((l) => keyOf(l) ?? []));
    keys.set(file, all);
    for (const k of all) if (!where.has(k)) where.set(k, file);
  }
  const together = (files: string[]) => {
    const text = files.map((f) => texts.get(f)!).join("\n");
    return { has: searcher(text), lines: new Set(text.split("\n").map((l) => flat(l).trim())) };
  };
  const forAll = together(project);
  const forUser = together([...project, ...own]);

  const moved = new Map<string, number>();
  const gone = new Map<string, Fact & { at: string; whole: string }>();
  let changed = 0;
  for (const { from, copy } of saved.files) {
    const old = theirs(readText(localStateFile(cwd, `${folder}/${copy}`)));
    if (texts.get(path.resolve(cwd, from)) === old) continue;
    const lines = old.split("\n");
    for (const line of lines) {
      const key = keyOf(line);
      if (!key || keys.get(path.resolve(cwd, from))?.has(key)) continue;
      const to = where.get(key);
      if (to) moved.set(to, (moved.get(to) ?? 0) + 1);
      else changed += 1;
    }
    const pool = path.isAbsolute(from) ? forUser : forAll;
    for (const f of facts(old)) {
      // A line that still stands there has lost nothing, whatever this makes of it.
      if (gone.has(f.what) || pool.lines.has(flat(lines[f.line - 1]!).trim())) continue;
      if (!pool.has(f)) gone.set(f.what, { ...f, at: `${shortPath(from)}:${f.line}`, whole: flat(lines[f.line - 1]!).replace(/^[\s>*+-]+/, "").trim() });
    }
  }
  // What is left of them stands where no agent is led to: other documents, notes in .claude, the user's own.
  const claudeRest = fs.existsSync(claude) ? fs.readdirSync(claude).filter((d) => d !== "worktrees").flatMap((d) => (d.endsWith(".md") ? [path.join(claude, d)] : markdownBelow(path.join(claude, d)))) : [];
  const documents = repoFiles(cwd).filter((f) => f.endsWith(".md")).map((f) => path.join(cwd, f));
  const others = new Set([...documents, ...claudeRest].filter((f) => !texts.has(f)));
  // The same number in an old document is chance, unless it stands there with its whole line.
  const asked = [...gone.values()].map((f) => ({ at: f.at, what: f.what, forms: f.loose ? [f.whole] : f.forms, loose: false }));
  const leftIn = lookFor([...others, ...own], asked);
  const shown = (file: string) => (isWithin(cwd, file) ? inside(cwd, file) : shortPath(file));
  const list = asked.map((f) => ({ at: f.at, what: f.what, to: leftIn.has(f) ? shown(leftIn.get(f)!) : undefined }));
  return {
    at: saved.at,
    folder,
    lines: [saved.lines, totalLines(c)],
    chars: [saved.chars, totalChars(c)],
    moved: [...moved].map(([to, lines]) => ({ to: shown(to), lines })).sort((a, b) => b.lines - a.lines),
    changed,
    lost: list.flatMap(({ at, what, to }) => (to ? [] : [{ at, what }])),
    elsewhere: list.flatMap(({ at, what, to }) => (to ? [{ at, what, to }] : []))
  };
}

const SHORT = { lines: 40, chars: 200 };

/** `rest`: the file that has all of it when this is cut short. */
export function compareReport(d: RulesDiff, rest?: string): string {
  const cut = (s: string) => (rest && s.length > SHORT.chars ? `${s.slice(0, SHORT.chars)}…` : s);
  const some = (title: string, lines: string[]) => {
    if (lines.length === 0) return [];
    const shown = rest ? lines.slice(0, SHORT.lines) : lines;
    const more = lines.length - shown.length;
    return ["", title, ...shown.map((l) => `  ${cut(l)}`), ...(more > 0 ? [say(`  … ve ${more} satır daha; hepsi: ${rest}`, `  … and ${more} more; all of them: ${rest}`)] : [])];
  };
  /** What one line of the old text lost is one line here. */
  const byLine = (all: Array<{ at: string; what: string; to?: string }>) => {
    const lines = new Map<string, string[]>();
    for (const { at, what, to } of all) {
      const key = `${at}\0${to ?? ""}`;
      lines.set(key, [...(lines.get(key) ?? []), what]);
    }
    return [...lines].map(([key, whats]) => {
      const [at, to] = key.split("\0");
      return `${at}  ${whats.join(" · ")}${to ? `  → ${to}` : ""}`;
    });
  };
  const when = d.at.slice(0, 16).replace("T", " ");
  return [
    say(`${when} (UTC) tarihli kopyadan beri (${d.folder}):`, `Since the copy of ${when} UTC (${d.folder}):`),
    say(`  her oturumun başında okunan satır: ${num(d.lines[0])} → ${num(d.lines[1])}`, `  lines read at the start of every session: ${num(d.lines[0])} → ${num(d.lines[1])}`),
    ...(d.chars[0] + d.chars[1] > 0 ? [say(`  skill tanıtımları, karakter: ${num(d.chars[0])} → ${num(d.chars[1])}`, `  descriptions of the skills, in characters: ${num(d.chars[0])} → ${num(d.chars[1])}`)] : []),
    ...(d.changed > 0 ? [say(`  kısalan, yeniden yazılan ya da çıkarılan satır: ${num(d.changed)}`, `  lines shortened, reworded or dropped: ${num(d.changed)}`)] : []),
    ...some(say("Kelimesi kelimesine başka bir dosyaya geçen satırlar:", "Lines that stand word for word in another file now:"), d.moved.map((m) => `${m.to}  ${m.lines}`)),
    ...some(
      say(`Eski metinden hiçbir yerde kalmayan ${num(d.lost.length)} şey (tabloda onaylanmadıysa geri koyun):`, `${d.lost.length === 1 ? "1 thing of the old text that stands" : `${num(d.lost.length)} things of the old text that stand`} nowhere any more (put back what nobody agreed to drop):`),
      byLine(d.lost)
    ),
    ...some(
      say("Artık yalnız hiçbir kuralın ve skill'in adını anmadığı bir yerde duranlar (ajan oraya kendiliğinden bakmaz):", "Only in a place now that no rule and no skill names (no agent is led there):"),
      byLine(d.elsewhere)
    ),
    ...(d.lost.length + d.elsewhere.length === 0 ? ["", say(
      "Eksik bir şey yok: eski metinde ters tırnak içinde ya da kod bloğunda duranlar, bütün yollar, bağlantılar, tarihler ve sayılar hâlâ bir kuralda, bir skill'de ya da onların andığı bir belgede. Cümlelerin hâlâ aynı şeyi söyleyip söylemediğini yalnız okuyan görür.",
      "Nothing is missing: what stood in backticks or in a block of code, and every path, link, date and number, is still in a rule, a skill, or a document one of them names. Whether the sentences still say the same, only reading them shows."
    )] : [])
  ].join("\n");
}
