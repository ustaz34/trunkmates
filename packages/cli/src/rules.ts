import fs from "node:fs";
import path from "node:path";
import { AGENT_BRAIN_RULE_END, AGENT_BRAIN_RULE_START, type Lang, plural, removeManagedRuleBlock, say } from "@agent-brain/shared";
import { NOT_PARTS, detectPackageManager, detectTypecheckCommand, hasRealTestScript, pickScript, readScripts, scriptCommand } from "./detect.js";
import { splitNul, tryRunGit } from "./git.js";
import { detectOtherTests } from "./test-commands.js";

/**
 * The rules an agent reads at the start of every session. A project that has none starts with a short
 * file of its own commands; one that has them hears when they grew long or no longer fit the code.
 * Nothing here changes a rule: which of them still matter is the user's decision.
 */

/** Anthropic's own advice for one CLAUDE.md: https://code.claude.com/docs/en/memory */
const LONG = 200;

const inside = (cwd: string, file: string) => path.relative(cwd, file).replaceAll("\\", "/");
/** The two halves of a sentence in one given language, whatever this command speaks. */
const speak = (lang: Lang): typeof say => (tr, en) => (lang === "tr" ? tr : en);

/** False as well for a name no file can have: it may come from a sentence. */
function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}
const real = (file: string) => fs.realpathSync.native(file);
const readText = (file: string) => fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");

const CLAUDE_FILES = ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"];

const AGENTS_FILES = ["AGENTS.md", ".claude/AGENTS.md"];

/** What git has here or could have: no build output and no packages of others. */
function repoFiles(cwd: string): string[] {
  const listed = tryRunGit(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd);
  if (listed !== null) return splitNul(listed);
  const look = (dir: string, depth: number): string[] => fs.readdirSync(path.join(cwd, dir), { withFileTypes: true }).flatMap((e) => {
    const at = dir ? `${dir}/${e.name}` : e.name;
    return e.isFile() ? [at] : e.isDirectory() && depth > 0 && !NOT_PARTS.test(e.name) ? look(at, depth - 1) : [];
  });
  return look("", 5);
}

/** The folder a rule file speaks for: `api` for `api/AGENTS.md` and for `api/.claude/AGENTS.md`. */
const folderOf = (file: string) => path.posix.dirname(file.replace(/(^|\/)\.claude\/(?=[^/]+$)/, "$1"));

/** The rule files of single folders. */
const folderRules = (files: string[]) => files.filter((f) => /(^|\/)(AGENTS|CLAUDE)\.md$/.test(f) && folderOf(f) !== ".");

/** Nothing tells an agent anything at the start of a session here. */
export const hasNoRules = (cwd: string): boolean => ![...CLAUDE_FILES, ...AGENTS_FILES].some((f) => fs.existsSync(path.join(cwd, f)));

/** Our block at most, and no word of the user's. A link is the user's, whatever it leads to. */
const holdsNothing = (file: string) => fs.lstatSync(file).isFile() && removeManagedRuleBlock(readText(file)).trim() === "";

/**
 * Where our block belongs. Claude Code reads no AGENTS.md, in no folder of the project, once there is a
 * CLAUDE.md: one that holds nothing but our block would switch off the rules of a project that keeps them there.
 */
function mainRuleFile(cwd: string): "CLAUDE.md" | "AGENTS.md" {
  const claude = CLAUDE_FILES.slice(0, 2).map((f) => path.join(cwd, f)).filter(isFile);
  if (claude.some((f) => !holdsNothing(f))) return "CLAUDE.md";
  const agents = path.join(cwd, "AGENTS.md");
  if (isFile(agents) && claude.some((f) => real(f) === real(agents))) return "CLAUDE.md"; // one file under two names
  const read = [...AGENTS_FILES, ...folderRules(repoFiles(cwd)).filter((f) => f.endsWith("AGENTS.md") && !CLAUDE_FILES.some((c) => isFile(path.join(cwd, folderOf(f), c))))];
  return read.map((f) => path.join(cwd, f)).some((f) => isFile(f) && !holdsNothing(f)) ? "AGENTS.md" : "CLAUDE.md";
}

/**
 * The files our block goes into, from those the project names for it: a name that would switch rules off,
 * and one that is not read any more since the user wrote a CLAUDE.md, make room for the one that is read.
 * `leaves`: where the block must not stand any more.
 */
export function blockFiles(cwd: string, named: string[], loaded: RulesCheck["files"]): { files: string[]; leaves: string[] } {
  const main = mainRuleFile(cwd);
  const reads = (f: string) => isFile(path.join(cwd, f)) && loaded.some((l) => real(path.join(cwd, l.path)) === real(path.join(cwd, f)));
  const agentsIsOff = !named.includes("CLAUDE.md") && CLAUDE_FILES.slice(0, 2).some(reads) && !reads("AGENTS.md");
  const from = main === "AGENTS.md" ? CLAUDE_FILES.slice(0, 2) : agentsIsOff ? ["AGENTS.md"] : [];
  const files = [...new Set(named.map((f) => (from.includes(f) ? main : f)))];
  return { files, leaves: files.includes(main) ? from : [] };
}

/**
 * What a project without rules starts with: what an agent cannot find out by itself (how the tests run
 * here, what the user wants to be asked), in the user's own voice. The user changes it from there.
 */
export function starterRules(cwd: string, name: string, lang: Lang): string {
  const say = speak(lang);
  const pm = detectPackageManager(cwd);
  const scripts = readScripts(cwd);
  const own = (script: string | null) => (script ? scriptCommand(pm, script) : null);
  const tests = [hasRealTestScript(scripts) ? own("test") : null, ...detectOtherTests(cwd).map((t) => t.command)];
  const commands: Array<[string, string | null]> = [
    ...tests.map((c): [string, string | null] => [say("Testler", "Tests"), c]),
    [say("Tip denetimi", "Type check"), detectTypecheckCommand(cwd)],
    [say("Çalıştırma", "Run it"), own(pickScript(scripts, ["dev", "start"]))]
  ];
  const list = commands.flatMap(([what, command]) => (command ? [`- ${what}: \`${command}\``] : []));
  return [
    `# ${name}`,
    say(
      "<!-- Bu dosya senin. Her oturumun başında okunur, kısa kalsın: ajanın koda bakarak bulamayacağı şeyler (komutlar, tercihlerin, bilinen tuzaklar). Uzadığında: trunkmates rules. Bu notu ajan görmez. -->",
      "<!-- This file is yours. It is read at the start of every session, so keep it short: what an agent cannot find out from the code (commands, what you prefer, known pitfalls). When it has grown: trunkmates rules. The agent does not see this note. -->"
    ),
    ...(list.length > 0 ? [list.join("\n")] : []),
    say(
      "Şunlardan önce sor ve evet dememi bekle: elle yayına alma, veri ya da git'te kaydı olmayan dosyaları silme, para harcama, bu projenin dışındaki birine mesaj ya da e-posta gönderme. Gerisinde kararı sen ver ve işi bitir.",
      "Ask and wait for my yes before: deploying by hand, deleting data or files git does not keep, spending money, sending a message or mail to anybody outside this project. Decide the rest yourself and finish the job."
    ),
    say("İstediğimden daha iyi bir yol görüyorsan başlamadan söyle.", "If you see a better way than the one I asked for, say so before you start."),
    say(
      "Bitince birkaç satırla yaz: neyi değiştirdin, neyi çalıştırarak denedin, neyi denemedin.",
      "When you are done, say in a few lines what you changed, what you tried by running it, and what you did not check."
    )
  ].join("\n\n") + "\n";
}

/** The starter as init wrote it, in either language: nobody has made it their own yet. */
export function isUntouchedStarter(cwd: string, name: string, text: string): boolean {
  return (["en", "tr"] as const).some((lang) => starterRules(cwd, name, lang) === text.replace(/\r\n/g, "\n"));
}

export interface RulesCheck {
  /** Every file Claude Code loads at the start of a session in this folder. */
  files: Array<{ path: string; lines: number }>;
  /** Files and package.json scripts a rule names that are not there. */
  missing: Array<{ at: string; what: string }>;
  /** The same sentence in two places. */
  twice: Array<{ at: string; also: string; text: string }>;
  /** Lines that shout. */
  loud: string[];
  /** Every AGENTS.md that a CLAUDE.md switches off without importing it. */
  agentsUnread: string[];
  /** Rule files of single folders: read when a file next to them is opened. */
  later: string[];
}

const LOUD =
  /(?<![\p{L}\p{N}_])(NEVER|ALWAYS|MUST|IMPORTANT|CRITICAL|MANDATORY|FORBIDDEN|DO NOT|DON'T|ASLA|MUTLAKA|KESİNLİKLE|ZORUNLU|YASAK|KRİTİK|ÖNEMLİ|DİKKAT|HER ZAMAN|YAPMA)(?![\p{L}\p{N}_])|!!/u;

const spaces = (s: string) => s.replace(/[^\n]/g, " ");

/**
 * Files in the order Claude Code loads them when it starts in this folder, without those outside of it:
 * https://code.claude.com/docs/en/memory
 */
function loadedFiles(cwd: string, main: string[]): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  const seen = new Set<string>();
  const add = (file: string, hops: number): void => {
    if (!isFile(file)) return;
    if (seen.has(real(file))) return;
    seen.add(real(file));
    const raw = readText(file);
    out.push({ file, text: raw });
    if (hops === 0) return;
    for (const line of prose(raw).text) {
      for (const [, name] of line.replace(/`[^`]*`/g, spaces).matchAll(/(?:^|\s)@([\w.-][\w./\-ğüşıöçĞÜŞİÖÇ]*)/g)) {
        const next = path.resolve(path.dirname(file), name!.replace(/[.,;:]$/, ""));
        if (!inside(cwd, next).startsWith("..")) add(next, hops - 1);
      }
    }
  };
  for (const f of main) add(path.join(cwd, f), 4);
  return out;
}

/** `.claude/rules/**.md`; one with `paths` is loaded only when a file it names is opened. */
function alwaysRules(cwd: string): string[] {
  const dir = path.join(cwd, ".claude", "rules");
  if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  const names = (fs.readdirSync(dir, { recursive: true }) as string[]).filter((n) => n.endsWith(".md") && isFile(path.join(dir, n)));
  return names.sort().map((n) => `.claude/rules/${n.replaceAll("\\", "/")}`).filter((f) => {
    const [first, ...rest] = readText(path.join(cwd, f)).split("\n");
    return first !== "---" || !rest.slice(0, rest.indexOf("---")).some((l) => l.startsWith("paths:"));
  });
}

const SHELL = /^(|sh|bash|zsh|shell|console|terminal|powershell|pwsh|cmd|bat)$/i;

/** The lines without HTML comments and code blocks (neither is a rule), and the commands that stand in those blocks. */
function prose(raw: string): { text: string[]; commands: string[] } {
  // A comment that is never closed is none. By hand: a pattern would look for the end from every start again.
  const lastEnd = raw.lastIndexOf("-->");
  let open = "";
  let shell = false;
  let bare = "";
  for (let at = 0; ; ) {
    const start = raw.indexOf("<!--", at);
    if (start < 0 || start > lastEnd) {
      bare += raw.slice(at);
      break;
    }
    const end = raw.indexOf("-->", start) + 3;
    bare += raw.slice(at, start) + spaces(raw.slice(start, end));
    at = end;
  }
  const text: string[] = [];
  const commands: string[] = [];
  for (const line of bare.split("\n")) {
    const mark = /^\s*(`{3,}|~{3,})([^`]*)$/.exec(line);
    const inBlock = open !== "";
    if (!inBlock && mark) {
      open = mark[1]!;
      shell = SHELL.test(mark[2]!.trim().split(/[\s{]/)[0]!);
    } else if (inBlock && mark && mark[1]!.startsWith(open) && !mark[2]!.trim()) open = "";
    text.push(inBlock || mark ? "" : line);
    commands.push(inBlock && !mark && shell ? line : "");
  }
  return { text, commands };
}

/** `npm run x`, where x can only be a script: yarn and bun also run programs, and a flag or a file may follow. */
function namedScripts(command: string): string[] {
  return [...command.matchAll(/(?:^|[\s;&|(])(npm|pnpm|yarn|bun) run (\S+)/g)].flatMap(([, pm, word]) => {
    const name = word!.replace(/[.,;:)]+$/, "");
    const sure = /^\w[\w.:-]*$/.test(name) && (pm === "npm" || pm === "pnpm" || name.includes(":"));
    return sure ? [`${pm} run ${name}`] : [];
  });
}

export function checkRules(cwd: string): RulesCheck {
  const result: RulesCheck = { files: [], missing: [], twice: [], loud: [], agentsUnread: [], later: [] };
  const claude = CLAUDE_FILES.filter((f) => isFile(path.join(cwd, f)));
  const loaded = loadedFiles(cwd, [...(claude.length > 0 ? claude : AGENTS_FILES), ...alwaysRules(cwd)]);
  const tracked = repoFiles(cwd);

  const read = new Set(loaded.map((l) => real(l.file)));
  const own = folderRules(tracked).filter((f) => !folderOf(f).split("/").some((dir) => NOT_PARTS.test(dir)));
  for (const f of new Set([...AGENTS_FILES, ...own])) {
    const file = path.join(cwd, f);
    if (!isFile(file) || read.has(real(file))) continue;
    const next = CLAUDE_FILES.filter((c) => isFile(path.join(cwd, folderOf(f), c)));
    const off = f.endsWith("AGENTS.md") && (claude.length > 0 || next.length > 0) && !loadedFiles(path.join(cwd, folderOf(f)), next).some((l) => real(l.file) === real(file));
    (off ? result.agentsUnread : result.later).push(f);
  }
  if (loaded.length === 0) return result;

  const packages = tracked.filter((f) => /(^|\/)package\.json$/.test(f)).map((f) => path.dirname(path.join(cwd, f)));
  const scripts = new Set(packages.flatMap((dir) => Object.keys(readScripts(dir))));
  const byName = new Map<string, string[]>();
  for (const f of tracked) {
    const name = path.posix.basename(f);
    const same = byName.get(name);
    if (same) same.push(f);
    else byName.set(name, [f]);
  }
  // Behind a link or in a submodule: git says there for no path at all whether it ignores it.
  const entries = new Set(tracked);
  const isBehind = (p: string): boolean => p.split("/").slice(0, -1).some((_, i, all) => {
    const dir = all.slice(0, i + 1).join("/");
    return entries.has(dir) || fs.lstatSync(path.join(cwd, dir), { throwIfNoEntry: false })?.isSymbolicLink() === true;
  });
  /** Only a path that starts in a folder of this repository: `example.com/a.html` is not a file that is gone. */
  const isGone = (from: string, p: string): boolean => {
    if (!fs.existsSync(path.join(cwd, p.split("/")[0]!))) return false;
    if ([cwd, path.dirname(from)].some((dir) => fs.existsSync(path.join(dir, p))) || isBehind(p)) return false;
    return !byName.get(path.posix.basename(p))?.some((f) => f.endsWith(`/${p}`));
  };

  const first = new Map<string, string>();
  const looked = new Set<string>();
  const gone: Array<{ at: string; what: string; file: boolean }> = [];
  for (const { file, text } of loaded) {
    const rel = inside(cwd, file);
    result.files.push({ path: rel, lines: text.trimEnd().split("\n").length });
    const raw = text.split("\n");
    const { text: lines, commands } = prose(text);
    let ours = false;
    for (const [i, line] of lines.entries()) {
      const at = `${rel}:${i + 1}`;
      if (raw[i]!.includes(AGENT_BRAIN_RULE_START)) ours = true;
      if (raw[i]!.includes(AGENT_BRAIN_RULE_END)) ours = false;
      if (ours) continue;
      const spans = line.split("`").filter((_, n) => n % 2 === 1);
      for (const span of spans) {
        const p = /^(?:\.\/)?((?:[\w@+-][\w.@+-]*\/)+[\w.@+-]*\.[a-z][a-z0-9]{0,5})(?::\d+(?:-\d+)?)?$/i.exec(span)?.[1];
        if (!p || looked.has(p) || p.startsWith("@/") || /XXX|YYYY/.test(p)) continue;
        looked.add(p);
        if (isGone(file, p)) gone.push({ at, what: p, file: true });
      }
      for (const what of scripts.size > 0 ? [...spans, commands[i]!].flatMap(namedScripts) : []) {
        if (looked.has(what)) continue;
        looked.add(what);
        if (!scripts.has(what.split(" ")[2]!)) gone.push({ at, what, file: false });
      }
      if (LOUD.test(line.split("`").filter((_, n) => n % 2 === 0).join(" "))) result.loud.push(at);
      const words = line.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      if (/^\s*[#|]/.test(line) || words.length < 6) continue;
      const key = words.join(" ");
      const also = first.get(key);
      if (also) result.twice.push({ at, also, text: line.trim() });
      else first.set(key, at);
    }
  }
  // Build output is not there until somebody builds. One question to git for all of them.
  const files = gone.filter((g) => g.file).map((g) => g.what);
  const ignored = new Set(files.length === 0 ? [] : splitNul(tryRunGit(["check-ignore", "-z", "--stdin", "--no-index"], cwd, { input: files.join("\0") }) ?? ""));
  result.missing = gone.filter((g) => !ignored.has(g.what)).map(({ at, what }) => ({ at, what }));
  return result;
}

const total = (c: RulesCheck) => c.files.reduce((n, f) => n + f.lines, 0);

/** One line for init and doctor; null when there is nothing worth a word. */
export function rulesSummary(c: RulesCheck): string | null {
  const parts = [
    ...c.files.filter((f) => f.lines > LONG).map((f) => say(
      `${f.path} ${f.lines} satır ve her oturumun başında okunuyor (Anthropic'in önerisi: 200'den az)`,
      `${f.path} has ${f.lines} lines and is read at the start of every session (Anthropic's advice: under 200)`
    )),
    c.missing.length > 0 && say(
      `andığı ${c.missing.length} dosya ya da komut yok`,
      `${plural(c.missing.length, "file or command", "files or commands")} it names ${c.missing.length === 1 ? "is" : "are"} not there`
    ),
    c.twice.length > 0 && say(`${c.twice.length} satır iki kez yazılmış`, `${plural(c.twice.length, "line")} ${c.twice.length === 1 ? "stands" : "stand"} there twice`),
    c.loud.length >= 5 && say(`${c.loud.length} satır bağırıyor`, `${plural(c.loud.length, "line")} shout`),
    c.agentsUnread.length > 0 && say(
      c.agentsUnread.length === 1 ? `${c.agentsUnread[0]} okunmuyor` : `${c.agentsUnread.length} AGENTS.md okunmuyor`,
      c.agentsUnread.length === 1 ? `${c.agentsUnread[0]} is not read` : `${c.agentsUnread.length} AGENTS.md files are not read`
    )
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : null;
}

/** Read by the user, or by the agent the user asks to tidy up. */
export function rulesReport(c: RulesCheck): string {
  const some = <T>(title: string, items: T[], show: (item: T) => string): string[] =>
    items.length === 0 ? [] : ["", title, ...items.slice(0, 30).map((i) => `  ${show(i)}`), ...(items.length > 30 ? [say(`  … ve ${items.length - 30} tane daha`, `  … and ${items.length - 30} more`)] : [])];
  const out = [
    c.files.length > 0
      ? say(`Her oturumun başında okunan: ${total(c)} satır`, `Read at the start of every session: ${plural(total(c), "line")}`)
      : say("Oturum başında okunan bir şey yok. 'trunkmates init' kısa bir başlangıç yazar.", "Nothing is read at the start of a session. 'trunkmates init' writes a short start."),
    ...c.files.map((f) => `  ${f.path}  ${f.lines}`),
    ...some(say("Sonra, yanındaki bir dosya açılınca okunan:", "Read later, when a file next to it is opened:"), c.later, (f) => f),
    ...some(say("Anılıyor ama yok:", "Named, but not there:"), c.missing, (m) => `${m.at}  ${m.what}`),
    ...some(say("İki kez yazılmış:", "Written twice:"), c.twice, (t) => `${t.at} = ${t.also}  ${t.text.length > 90 ? `${t.text.slice(0, 90)}…` : t.text}`),
    ...some(
      say("Bağıran satırlar (yeni modeller sakin söyleneni de tutar; bağırınca aşırıya kaçar):", "Lines that shout (newer models follow a calm sentence too, and overdo a loud one):"),
      c.loud.length > 0 ? [c.loud] : [],
      (l) => `${l.slice(0, 20).join(", ")}${l.length > 20 ? say(` … ve ${l.length - 20} tane daha`, ` … and ${l.length - 20} more`) : ""}`
    )
  ];
  if (c.agentsUnread.length > 0) out.push(
    ...some(say("Okunmayan AGENTS.md:", "AGENTS.md that is not read:"), c.agentsUnread, (f) => f),
    say(
      "  Claude Code, yanında bir CLAUDE.md duran AGENTS.md'yi okumaz; en üstte bir CLAUDE.md varsa hiçbir klasördekini okumaz. Geçerli olması gerekenin yanındaki CLAUDE.md'ye '@AGENTS.md' satırını koyun.",
      "  Claude Code does not read an AGENTS.md that stands next to a CLAUDE.md, and with a CLAUDE.md at the top it reads none in any folder. Where one is meant to count, put the line '@AGENTS.md' into a CLAUDE.md next to it."
    )
  );
  if (!rulesSummary(c)) return c.files.length === 0 ? out.join("\n") : [...out, "", say("Toplanacak bir şey yok.", "Nothing to tidy up.")].join("\n");
  return [...out, "", say(
    `Toparlamak için bunu ajana verin (ya da ajansanız böyle yapın):
  Yukarıdaki dosyaları oku ve şimdilik hiçbir şeyi değiştirme. Her kural için bir satırlık tablo çıkar: kalsın, kısalsın
  ya da gitsin; nedeni. Gidecekler: koda bakınca görünen, artık doğru olmayan, iki kez yazılmış ya da her projede geçerli
  genel öğüt. Birbiriyle çelişen kuralları yan yana göster ve hangisinin geçerli olduğunu sor. Kalacaklar: komutlar,
  tercihler, bilinen tuzaklar, neyin önce sorulacağı. Bir klasöre ait olan .claude/rules/ altına, o klasörün yoluyla
  taşınabilir. Tabloyu kullanıcıya göster ve evet demesini bekle; sonra eski hâli commit'te kalsın diye ayrı bir commit'le uygula.`,
    `To tidy up, give this to an agent (or do it, if you are one):
  Read the files above and change nothing yet. Make a table with one line per rule: keep, shorten or drop, and why. Drop
  what the code shows by itself, what is no longer true, what stands there twice, and general advice that fits any project.
  Put rules that contradict each other side by side and ask which one counts. Keep commands, preferences, known pitfalls
  and what has to be asked first. What belongs to one folder can move to .claude/rules/ with the path of that folder. Show
  the user the table and wait for their yes; then apply it as a commit of its own, so that the old text stays in git.`
  )].join("\n");
}
