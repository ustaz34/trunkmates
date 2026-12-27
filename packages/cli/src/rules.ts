import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENT_BRAIN_RULE_END, AGENT_BRAIN_RULE_START, type Lang, plural, removeManagedRuleBlock, say } from "@agent-brain/shared";
import { claudeConfigRoots, claudeProjectMemoryDirs } from "./claude-config.js";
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
/** What Claude Code shows of one skill, and 1% of the largest context window, its room for all of them: https://code.claude.com/docs/en/skills */
const SHOWN = 1536;
const ROOM = 40_000;
/** What it reads of MEMORY.md: https://code.claude.com/docs/en/memory */
const NOTES = { lines: 200, bytes: 25 * 1024 };

export const inside = (cwd: string, file: string) => path.relative(cwd, file).replaceAll("\\", "/");
/** Not on another drive or another computer either: on Windows `//host/x` is one, and asking for it goes out to the network. */
export function isWithin(cwd: string, file: string): boolean {
  const rel = inside(cwd, file);
  return rel !== "" && rel !== ".." && !rel.startsWith("../") && !path.isAbsolute(rel);
}
export const shortPath = (file: string) => (file.startsWith(os.homedir() + path.sep) ? `~${file.slice(os.homedir().length)}` : file).replaceAll("\\", "/");
/** The two halves of a sentence in one given language, whatever this command speaks. */
const speak = (lang: Lang): typeof say => (tr, en) => (lang === "tr" ? tr : en);

/** False as well for a name no file can have: it may come from a sentence. */
export function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}
const real = (file: string) => fs.realpathSync.native(file);
export const readText = (file: string) => fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");

const CLAUDE_FILES = ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"];

const AGENTS_FILES = ["AGENTS.md", ".claude/AGENTS.md"];

/** Without build output, packages of others, and the other work trees Claude Code keeps in .claude. */
export function filesIn(cwd: string, dir: string, depth = 5): string[] {
  return fs.readdirSync(path.join(cwd, dir), { withFileTypes: true }).flatMap((e) => {
    const at = dir ? `${dir}/${e.name}` : e.name;
    return e.isFile() ? [at] : e.isDirectory() && depth > 0 && !NOT_PARTS.test(e.name) && at !== ".claude/worktrees" ? filesIn(cwd, at, depth - 1) : [];
  });
}

/** What git has here or could have. */
export function repoFiles(cwd: string): string[] {
  const listed = tryRunGit(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd);
  return listed === null ? filesIn(cwd, "") : splitNul(listed);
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

/** Not in the start that 0.6.0 wrote. */
const onceIsNoRule = (lang: Lang) => {
  const say = speak(lang);
  return say(
    "Seni bir kez düzelttiğimde yalnız o işe uygula. Aynı şeyi ikinci kez söylersem kural yapmayı öner; yazarsan hangi durumda gerektiğini de yaz.",
    "When I correct you once, apply it to that job only. When I say it a second time, offer to make it a rule; if you write one, say when it applies."
  );
};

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
    onceIsNoRule(lang),
    say(
      "Bitince birkaç satırla yaz: neyi değiştirdin, neyi çalıştırarak denedin, neyi denemedin.",
      "When you are done, say in a few lines what you changed, what you tried by running it, and what you did not check."
    )
  ].join("\n\n") + "\n";
}

/** The starter as init wrote it, in either language (0.6.0 had one sentence less): nobody has made it their own yet. */
export function isUntouchedStarter(cwd: string, name: string, text: string): boolean {
  const is = text.replace(/\r\n/g, "\n");
  return (["en", "tr"] as const).some((lang) => {
    const now = starterRules(cwd, name, lang);
    return is === now || is === now.replace(`${onceIsNoRule(lang)}\n\n`, "");
  });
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
  /** Rule files of single folders, and rules with `paths`: read when a file they speak for is opened. */
  later: string[];
  /** Lines with a date: often a rule made after one event. */
  dated: string[];
  /** What says at every start what it is good for (`chars` long), and is read when it is used. */
  onDemand: Array<{ kind: "skill" | "agent" | "command"; path: string; chars: number; lines: number }>;
  /** Hooks whose output becomes part of every session: event and command. */
  hooks: string[];
  /** What only this user has on this machine; `cut`: longer than Claude Code reads. */
  own: Array<{ path: string; root: string; lines: number; cut: boolean }>;
  /** The user's own skills (how many describe themselves, and in how many characters) and hooks, for all projects. */
  ownSkills: { count: number; chars: number };
  ownHooks: string[];
}

const LOUD =
  /(?<![\p{L}\p{N}_])(NEVER|ALWAYS|MUST|IMPORTANT|CRITICAL|MANDATORY|FORBIDDEN|DO NOT|DON'T|ASLA|MUTLAKA|KESİNLİKLE|ZORUNLU|YASAK|KRİTİK|ÖNEMLİ|DİKKAT|HER ZAMAN|YAPMA)(?![\p{L}\p{N}_])|!!/u;

const DATED = /(?<![\w-])(20\d\d-\d\d-\d\d|\d{1,2}[./]\d{1,2}[./]20\d\d)(?![\w-])/;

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
        if (isWithin(cwd, next)) add(next, hops - 1);
      }
    }
  };
  for (const f of main) add(path.join(cwd, f), 4);
  return out;
}

/** Every Markdown file in a folder of the project, by name. */
function markdownIn(cwd: string, dir: string): string[] {
  const at = path.join(cwd, dir);
  if (!fs.statSync(at, { throwIfNoEntry: false })?.isDirectory()) return [];
  const names = (fs.readdirSync(at, { recursive: true }) as string[]).filter((n) => n.endsWith(".md") && isFile(path.join(at, n)));
  return names.sort().map((n) => `${dir}/${n.replaceAll("\\", "/")}`);
}

/** What stands above the text between two `---`: a value may go on in the lines below its name. */
function frontMatter(raw: string): { values: Map<string, string>; body: string } {
  const lines = raw.split("\n");
  const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  const values = new Map<string, string>();
  let name = "";
  for (const line of lines.slice(1, Math.max(end, 1))) {
    const [, key, value] = /^([\w-]+):(.*)$/.exec(line) ?? [];
    if (key) name = key;
    const text = (value ?? line).trim();
    if (!/^[|>][+-]?$/.test(text)) values.set(name, `${values.get(name) ?? ""} ${text}`.trim());
  }
  return { values, body: lines.slice(end + 1).join("\n") };
}

/** One with `paths` is loaded only when a file it names is opened. */
const hasPaths = (cwd: string, rule: string) => frontMatter(readText(path.join(cwd, rule))).values.has("paths");

/** Skills, agents and commands in a `.claude` folder: https://code.claude.com/docs/en/skills */
function onDemand(folder: string): RulesCheck["onDemand"] {
  const dir = path.join(folder, "skills");
  const names = fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? fs.readdirSync(dir).sort() : [];
  const skills = names.map((n) => `skills/${n}/SKILL.md`).filter((f) => isFile(path.join(folder, f)));
  const all = [
    ...skills.map((f) => ({ kind: "skill" as const, path: f })),
    ...markdownIn(folder, "agents").map((f) => ({ kind: "agent" as const, path: f })),
    ...markdownIn(folder, "commands").map((f) => ({ kind: "command" as const, path: f }))
  ];
  return all.map((d) => {
    const text = readText(path.join(folder, d.path));
    const { values, body } = frontMatter(text);
    const says = [values.get("description") || (body.split("\n").find((l) => l.trim()) ?? "").trim(), values.get("when_to_use")].filter(Boolean).join(" ");
    return { kind: d.kind, path: `.claude/${d.path}`, chars: values.get("disable-model-invocation") === "true" ? 0 : says.replace(/^(["'])(.*)\1$/, "$2").length, lines: text.trimEnd().split("\n").length };
  });
}

interface Hook { command?: string; args?: string[]; url?: string }

const SCRIPT = /\.([cm]?[jt]sx?|py|sh|bash|zsh|ps1|rb|pl|php|lua|cmd|bat|exe)$/i;

/** The program and its scripts. The rest of a command may be a key, and an agent reads this: it is only there as "…". */
function hookName({ command, args, url }: Hook): string {
  if (!command) return url && URL.canParse(url) && new URL(url).host ? `${new URL(url).origin} …` : "…";
  const words = args ? [command, ...args] : (command.match(/(?:"[^"]*"|'[^']*'|[^\s"';&|()])+/g) ?? []).map((w) => w.replace(/["']/g, ""));
  while (words.length > 0 && /^\w+=/.test(words[0]!)) words.shift();
  const shown = words.map((w, i) => (/=|:\/\//.test(w) || (i > 0 && !SCRIPT.test(w)) ? "…" : /\s/.test(w) ? w.split(/[\s\\/]/).at(-1)! : w));
  return shown.filter((w, i) => w !== "…" || shown[i - 1] !== "…").join(" ") || "…";
}

/** https://code.claude.com/docs/en/hooks: what these two print is read like a message. */
function talkingHooks(folder: string): string[] {
  return ["settings.json", "settings.local.json"].flatMap((f) => {
    try {
      const hooks = JSON.parse(readText(path.join(folder, f))).hooks ?? {};
      return ["SessionStart", "UserPromptSubmit"].flatMap((event) =>
        (hooks[event] ?? []).flatMap((g: { hooks?: Hook[] }) => (g.hooks ?? []).map((h) => `${event}  ${hookName(h)}`)));
    } catch {
      return []; // no such file, or one that Claude Code cannot read either
    }
  });
}

/** The user's own rules for all projects, and the notes Claude Code keeps for this one: in all work trees the same. */
function ownFiles(cwd: string, roots: string[]): RulesCheck["own"] {
  const git = tryRunGit(["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd)?.trim();
  const project = git && path.basename(git) === ".git" ? path.dirname(git) : cwd;
  return roots.flatMap((root) => [path.join(root, "CLAUDE.md"), ...markdownIn(root, "rules").filter((f) => !hasPaths(root, f)).map((f) => path.join(root, f)), ...claudeProjectMemoryDirs(project, [root]).map((dir) => path.join(dir, "MEMORY.md"))]
    .filter(isFile)
    .map((file) => {
      const lines = readText(file).trimEnd().split("\n").length;
      return { path: file, root, lines, cut: path.basename(file) === "MEMORY.md" && (lines > NOTES.lines || fs.statSync(file).size > NOTES.bytes) };
    }));
}

const SHELL = /^(|sh|bash|zsh|shell|console|terminal|powershell|pwsh|cmd|bat)$/i;

/** Without HTML comments: an agent does not see them. One that is never closed is none. */
export function bare(raw: string): string {
  // By hand: a pattern would look for the end from every start again.
  const lastEnd = raw.lastIndexOf("-->");
  let out = "";
  for (let at = 0; ; ) {
    const start = raw.indexOf("<!--", at);
    if (start < 0 || start > lastEnd) {
      return out + raw.slice(at);
    }
    const end = raw.indexOf("-->", start) + 3;
    out += raw.slice(at, start) + spaces(raw.slice(start, end));
    at = end;
  }
}

/** The lines without comments and code blocks (neither is a rule), what stands in those blocks, and which of it are commands. */
export function prose(raw: string): { text: string[]; code: string[]; commands: string[] } {
  let open = "";
  let shell = false;
  const text: string[] = [];
  const code: string[] = [];
  const commands: string[] = [];
  for (const line of bare(raw).split("\n")) {
    const mark = /^\s*(`{3,}|~{3,})([^`]*)$/.exec(line);
    const inBlock = open !== "";
    if (!inBlock && mark) {
      open = mark[1]!;
      shell = SHELL.test(mark[2]!.trim().split(/[\s{]/)[0]!);
    } else if (inBlock && mark && mark[1]!.startsWith(open) && !mark[2]!.trim()) open = "";
    text.push(inBlock || mark ? "" : line);
    code.push(inBlock && !mark ? line : "");
    commands.push(inBlock && !mark && shell ? line : "");
  }
  return { text, code, commands };
}

/** `npm run x`, where x can only be a script: yarn and bun also run programs, and a flag or a file may follow. */
function namedScripts(command: string): string[] {
  return [...command.matchAll(/(?:^|[\s;&|(])(npm|pnpm|yarn|bun) run (\S+)/g)].flatMap(([, pm, word]) => {
    const name = word!.replace(/[.,;:)]+$/, "");
    const sure = /^\w[\w.:-]*$/.test(name) && (pm === "npm" || pm === "pnpm" || name.includes(":"));
    return sure ? [`${pm} run ${name}`] : [];
  });
}

export function checkRules(cwd: string, roots: string[] = claudeConfigRoots()): RulesCheck {
  const rules = markdownIn(cwd, ".claude/rules");
  const claudeDir = path.join(cwd, ".claude");
  const homes = roots.filter((r) => fs.existsSync(r) && !(fs.existsSync(claudeDir) && real(r) === real(claudeDir))); // in the home folder both are one
  const ownSkills = homes.flatMap(onDemand).filter((o) => o.kind === "skill" && o.chars > 0);
  const result: RulesCheck = {
    files: [], missing: [], twice: [], loud: [], agentsUnread: [], later: rules.filter((f) => hasPaths(cwd, f)), dated: [],
    onDemand: onDemand(claudeDir), hooks: talkingHooks(claudeDir),
    own: [], ownSkills: { count: ownSkills.length, chars: ownSkills.reduce((n, o) => n + Math.min(o.chars, SHOWN), 0) }, ownHooks: homes.flatMap(talkingHooks)
  };
  const claude = CLAUDE_FILES.filter((f) => isFile(path.join(cwd, f)));
  const loaded = loadedFiles(cwd, [...(claude.length > 0 ? claude : AGENTS_FILES), ...rules.filter((f) => !result.later.includes(f))]);
  const tracked = repoFiles(cwd);

  const read = new Set(loaded.map((l) => real(l.file)));
  result.own = ownFiles(cwd, homes).filter((o) => !read.has(real(o.path)));
  const own = folderRules(tracked).filter((f) => !folderOf(f).split("/").some((dir) => NOT_PARTS.test(dir)));
  for (const f of new Set([...AGENTS_FILES, ...own])) {
    const file = path.join(cwd, f);
    if (!isFile(file) || read.has(real(file))) continue;
    const next = CLAUDE_FILES.filter((c) => isFile(path.join(cwd, folderOf(f), c)));
    const off = f.endsWith("AGENTS.md") && (claude.length > 0 || next.length > 0) && !loadedFiles(path.join(cwd, folderOf(f)), next).some((l) => real(l.file) === real(file));
    (off ? result.agentsUnread : result.later).push(f);
  }
  const used = result.onDemand.map((o) => ({ file: path.join(cwd, o.path), text: readText(path.join(cwd, o.path)) }));
  if (loaded.length + used.length === 0) return result;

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
  for (const [n, { file, text }] of [...loaded, ...used].entries()) {
    const atStart = n < loaded.length;
    const rel = inside(cwd, file);
    if (atStart) result.files.push({ path: rel, lines: text.trimEnd().split("\n").length });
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
      const plain = line.split("`").filter((_, n) => n % 2 === 0).join(" ");
      if (atStart && LOUD.test(plain)) result.loud.push(at);
      if (atStart && DATED.test(plain)) result.dated.push(at);
      const words = line.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      if (/^\s*[#|]/.test(line) || words.length < 6) continue;
      const key = words.join(" ");
      const also = first.get(key);
      if (also) result.twice.push({ at, also, text: line.trim() });
      else if (atStart) first.set(key, at);
    }
  }
  // Build output is not there until somebody builds. One question to git for all of them.
  const files = gone.filter((g) => g.file).map((g) => g.what);
  const ignored = new Set(files.length === 0 ? [] : splitNul(tryRunGit(["check-ignore", "-z", "--stdin", "--no-index"], cwd, { input: files.join("\0") }) ?? ""));
  result.missing = gone.filter((g) => !ignored.has(g.what)).map(({ at, what }) => ({ at, what }));
  return result;
}

export const totalLines = (c: Pick<RulesCheck, "files">) => c.files.reduce((n, f) => n + f.lines, 0);
/** What the descriptions of all skills take in every session. */
export const totalChars = (c: Pick<RulesCheck, "onDemand">) => c.onDemand.filter((o) => o.kind === "skill").reduce((n, o) => n + Math.min(o.chars, SHOWN), 0);
export const num = (n: number) => n.toLocaleString(say("tr-TR", "en-US"));
/** In a skill, a path that is not there may be an example. */
const surelyMissing = (c: RulesCheck) => c.missing.filter((m) => c.files.some((f) => m.at.startsWith(`${f.path}:`)));

/** One line for init and doctor; null when there is nothing worth a word. */
export function rulesSummary(c: RulesCheck): string | null {
  const missing = surelyMissing(c).length;
  const skills = c.onDemand.filter((o) => o.kind === "skill" && o.chars > 0);
  const tooLong = skills.filter((o) => o.chars > SHOWN).length;
  const parts = [
    ...c.files.filter((f) => f.lines > LONG).map((f) => say(
      `${f.path} ${f.lines} satır ve her oturumun başında okunuyor (Anthropic'in önerisi: 200'den az)`,
      `${f.path} has ${f.lines} lines and is read at the start of every session (Anthropic's advice: under 200)`
    )),
    totalChars(c) > ROOM && say(
      `${skills.length} skill kendini ${num(totalChars(c))} karakterle tanıtıyor (Claude Code hepsine bağlamın %1'ini ayırır; sığmayanın tanıtımı düşer)`,
      `${skills.length} skills describe themselves in ${num(totalChars(c))} characters (Claude Code has 1% of the context window for all of them and drops the descriptions that do not fit)`
    ),
    tooLong > 0 && say(
      `${tooLong} skill tanıtımının ${num(SHOWN)} karakterden sonrası okunmuyor`,
      `${plural(tooLong, "skill description")} ${tooLong === 1 ? "is" : "are"} cut off at ${num(SHOWN)} characters`
    ),
    missing > 0 && say(
      `andığı ${missing} dosya ya da komut yok`,
      `${plural(missing, "file or command", "files or commands")} it names ${missing === 1 ? "is" : "are"} not there`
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
  const places = (all: string[]) => `${all.slice(0, 20).join(", ")}${all.length > 20 ? say(` … ve ${all.length - 20} tane daha`, ` … and ${all.length - 20} more`) : ""}`;
  const hook = (h: string) => (h.length > 140 ? `${h.slice(0, 140)}…` : h);
  const describe = (kind: RulesCheck["onDemand"][number]["kind"], count: (n: number) => string): string[] => {
    const all = c.onDemand.filter((o) => o.kind === kind);
    const shown = all.filter((o) => o.chars > 0).sort((a, b) => b.chars - a.chars);
    if (all.length === 0) return [];
    const chars = shown.reduce((n, o) => n + (kind === "skill" ? Math.min(o.chars, SHOWN) : o.chars), 0);
    return [
      `  ${count(all.length)}: ${say(`${num(chars)} karakter tanıtım`, `${num(chars)} characters of description`)}`,
      ...shown.slice(0, 5).map((o) => `    ${o.path}  ${num(o.chars)}${kind === "skill" && o.chars > SHOWN ? say(` (${num(SHOWN)} karakterden sonrası okunmuyor)`, ` (cut off at ${num(SHOWN)})`) : ""}`)
    ];
  };
  const skills = describe("skill", (n) => say(`${n} skill`, plural(n, "skill")));
  const later = [...skills, ...describe("agent", (n) => say(`${n} ajan`, plural(n, "agent"))), ...describe("command", (n) => say(`${n} komut`, plural(n, "command")))];
  const longSkills = c.onDemand.filter((o) => o.kind === "skill" && o.lines > 500);
  const out = [
    c.files.length > 0
      ? say(`Her oturumun başında okunan: ${totalLines(c)} satır`, `Read at the start of every session: ${plural(totalLines(c), "line")}`)
      : say("Oturum başında okunan bir şey yok. 'trunkmates init' kısa bir başlangıç yazar.", "Nothing is read at the start of a session. 'trunkmates init' writes a short start."),
    ...c.files.map((f) => `  ${f.path}  ${f.lines}`),
    ...(later.length > 0 ? ["", say("Başta yalnız tanıtımı okunan, kullanılınca açılan (en uzun tanıtımlar önce):", "Only described at the start, opened when it is used (the longest descriptions first):"), ...later] : []),
    ...(skills.length > 0 ? [say(
      "  Claude Code bütün skill'lerin tanıtımına birlikte bağlam penceresinin %1'ini ayırır (kabaca 200 bin token'da 8.000, 1 milyonda\n  40.000 karakter); sığmayınca en az kullandıklarınızın tanıtımı düşer. Eklentilerinkiler dahil hepsini /context ve /skill-doctor gösterir.",
      "  Claude Code has 1% of the context window for the descriptions of all skills together (roughly 8,000 characters at 200K tokens, 40,000\n  at 1M); what does not fit is dropped, the skills you use least first. /context and /skill-doctor show all of them, those of plugins too."
    )] : []),
    ...some(say("Her oturuma ya da her mesaja metin ekleyebilen kancalar:", "Hooks that can add text to every session or every message:"), c.hooks, hook),
    ...some(say("Yalnız sizde, bu bilgisayarda:", "Only yours, on this computer:"), [
      ...c.own.map((o) => `${shortPath(o.path)}  ${o.lines}${o.cut ? say("  (yalnız ilk 200 satırı ya da 25 KB'ı okunur)", "  (only the first 200 lines or 25 KB are read)") : ""}`),
      ...(c.ownSkills.count > 0 ? [say(`${c.ownSkills.count} skill: ${num(c.ownSkills.chars)} karakter tanıtım`, `${plural(c.ownSkills.count, "skill")}: ${num(c.ownSkills.chars)} characters of description`)] : []),
      ...c.ownHooks.map(hook)
    ], (l) => l),
    ...some(say("Sonra, ilgili bir dosya açılınca okunan:", "Read later, when a file it speaks for is opened:"), c.later, (f) => f),
    ...some(say("500 satırdan uzun skill (Anthropic'in önerisi: daha kısa, ayrıntısı ayrı dosyada):", "Skills of more than 500 lines (Anthropic's advice: shorter, with the details in files of their own):"), longSkills, (o) => `${o.path}  ${o.lines}`),
    ...some(say("Anılıyor ama yok:", "Named, but not there:"), c.missing, (m) => `${m.at}  ${m.what}`),
    ...some(say("İki kez yazılmış:", "Written twice:"), c.twice, (t) => `${t.at} = ${t.also}  ${t.text.length > 90 ? `${t.text.slice(0, 90)}…` : t.text}`),
    ...some(
      say("Bağıran satırlar (yeni modeller sakin söyleneni de tutar; bağırınca aşırıya kaçar):", "Lines that shout (newer models follow a calm sentence too, and overdo a loud one):"),
      c.loud.length > 0 ? [c.loud] : [],
      places
    ),
    ...some(
      say("Tarih taşıyan satırlar (çoğu kez tek bir olaydan doğmuş bir kural; hâlâ geçerli mi?):", "Lines with a date (often a rule made after one event; does it still count?):"),
      c.dated.length > 0 ? [c.dated] : [],
      places
    )
  ];
  if (c.agentsUnread.length > 0) out.push(
    ...some(say("Okunmayan AGENTS.md:", "AGENTS.md that is not read:"), c.agentsUnread, (f) => f),
    say(
      "  Claude Code, yanında bir CLAUDE.md duran AGENTS.md'yi okumaz; en üstte bir CLAUDE.md varsa hiçbir klasördekini okumaz. Geçerli olması gerekenin yanındaki CLAUDE.md'ye '@AGENTS.md' satırını koyun.",
      "  Claude Code does not read an AGENTS.md that stands next to a CLAUDE.md, and with a CLAUDE.md at the top it reads none in any folder. Where one is meant to count, put the line '@AGENTS.md' into a CLAUDE.md next to it."
    )
  );
  if (c.files.length + c.onDemand.length === 0) return out.join("\n");
  // What no longer holds, and what contradicts something else, only a reader sees: the steps are there for a tidy file as well.
  return [...out, "", ...(rulesSummary(c) ? [] : [say("Başka göze çarpan bir şey yok.", "Nothing else stands out."), ""]), howToTidy()].join("\n");
}

/** For the agent the user asks, or that asks itself: nothing is changed before the user has said yes. */
const howToTidy = () => say(
`Toparlamak için bunu ajana verin (ya da ajansanız böyle yapın):
  1. Önce yalnız bak, hiçbir şeyi değiştirme: yukarıdaki dosyalar ve oturumunun başında önüne konanlar (skill listesi,
     kancaların bastığı metin). Listede sonu … ile biten tanıtım yer yetmediği için kesilmiştir.
  2. Kullanıcıya kısa bir tablo çıkar: dosya ya da kural, ne zaman okunduğu, kalsın / kısalsın / taşınsın / gitsin, nedeni.
     Gitsin: koda bakınca görünen, artık doğru olmayan, iki kez yazılmış, her projede geçerli genel öğüt, tek bir olaydan
     doğup kalıcılaşmış kural. Taşınsın: yalnız bir klasöre ait olan (.claude/rules/ altına, o klasörün yoluyla) ya da
     yalnız bir iş türüne gereken (bir skill'e). Bu projede kullanılmayan skill'leri de yaz, eklentilerinkiler dahil:
     eklentiyi kullanıcı /plugin ile kapatır.
  3. Kalsın: komutlar, yollar, fiyatlar, tarihler, tercihler, bilinen tuzaklar, neyin önce sorulacağı. Birbiriyle çelişen
     kuralları yan yana göster; hangisinin geçerli olduğuna kullanıcı karar verir.
  4. Dur ve evet demesini bekle. Sonra 'trunkmates rules --save' ile kopyasını al ve tabloyu ayrı bir commit'le uygula.
     Hiçbir skill'i ya da notu silme: kullanılmayanı .claude/skills-unused/ altına taşı ya da başlığına
     'disable-model-invocation: true' yaz (tanıtımı oturumlardan çıkar, adıyla çağrılınca yine çalışır).
  5. Şu üç kuralı öner, yalnız isterse ekle: "İstediğimden daha iyi bir yol görüyorsan başlamadan söyle." · "Şunlardan önce
     bana sor: [kullanıcı saysın]. Gerisinde sormadan devam et." · "Seni bir kez düzelttiğimde yalnız o işe uygula; aynı
     şeyi ikinci kez söylersem kural yapmayı öner."
  6. Bitince 'trunkmates rules --compare': boyutun öncesi ve sonrası, neyin nereye taşındığı ve eski metinden hiçbir yerde
     kalmayan komut, yol ve sayılar. Tabloda olmayan bir kaybı geri koy; emin olamadığın yerleri kullanıcıya yaz.`,
`To tidy up, give this to an agent (or do it, if you are one):
  1. First only look, and change nothing yet: the files above, and what was put in front of you at the start of your session
     (the list of skills, what the hooks printed). A description in that list that ends in … was cut for lack of room.
  2. Make the user a short table: file or rule, when it is read, keep / shorten / move / drop, and why. Drop what the code
     shows by itself, what is no longer true, what stands there twice, general advice that fits any project, and a rule that
     one single event left behind. Move what belongs to one folder (to .claude/rules/ with the path of that folder) or to
     one kind of job (into a skill). Name the skills nobody uses in this project, too, those of plugins included: the user
     turns a plugin off with /plugin.
  3. Keep commands, paths, prices, dates, preferences, known pitfalls, and what has to be asked first. Put rules that
     contradict each other side by side; the user decides which one counts.
  4. Stop, and wait for their yes. Then 'trunkmates rules --save' keeps a copy, and you apply the table as a commit of its own.
     Delete no skill and no note: move what nobody uses to .claude/skills-unused/, or write 'disable-model-invocation: true'
     into its header (its description leaves the sessions; called by its name, it still works).
  5. Offer these three rules, and add them only if the user wants them: "If you see a better way than the one I asked for,
     say so before you start." · "Ask me before: [the user names them]. Decide the rest yourself." · "When I correct you
     once, apply it to that job only; when I say it a second time, offer to make it a rule."
  6. At the end, 'trunkmates rules --compare': the size before and after, what moved where, and which commands, paths and
     numbers of the old text stand nowhere any more. Put back what the table did not name; tell the user where you were not sure.`
);
