import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { speakAs } from "@agent-brain/shared";
import { detectProjectLanes, detectTypecheckCommand } from "./detect.js";
import { checkRules, rulesReport, rulesSummary } from "./rules.js";

speakAs(() => "en");

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.js");

function repo(files: Record<string, string>): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ab-rules-")));
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "1", "--allow-empty");
  return dir;
}
/** Windows lets only some accounts create a link to a file. */
const LINKS = ((): string | false => {
  const at = path.join(os.tmpdir(), `ab-link-${process.pid}`);
  try {
    fs.symlinkSync("nowhere", at);
    fs.rmSync(at);
    return false;
  } catch {
    return "needs the right to create links";
  }
})();
const drop = (dir: string) => fs.rmSync(dir, { recursive: true, force: true });
const read = (dir: string, f = "CLAUDE.md") => fs.readFileSync(path.join(dir, f), "utf8");
const run = (dir: string, ...args: string[]) => new Promise<string>((resolve) => {
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, BRAIN_API_KEY: "", AGENT_BRAIN_URL: "", AGENT_BRAIN_LANG: "en" };
  execFile(process.execPath, [CLI, ...args], { cwd: dir, env }, (_error, stdout, stderr) => resolve(stdout + stderr));
});
const init = (dir: string, ...args: string[]) => run(dir, "init", "--yes", "--skip-migrate", "--url", "https://b.test", ...args);

/** Runs with a repository and takes it away afterwards. */
const withRepo = (files: Record<string, string>, fn: (dir: string) => void | Promise<void>) => async () => {
  const dir = repo(files);
  try {
    await fn(dir);
  } finally {
    drop(dir);
  }
};

// Every init starts the whole command line: one after another they would take a minute and a half.
const SHOP = JSON.stringify({ name: "shop", scripts: { test: "vitest run", typecheck: "tsc", dev: "vite" } });

describe("a project that has no rules for agents yet", { concurrency: 6 }, () => {
  it("starts with its own commands, what to ask first, and how to finish", withRepo({ "package.json": SHOP, "pnpm-lock.yaml": "" }, async (dir) => {
    const out = await init(dir);
    const text = read(dir);
    assert.match(text, /^# shop\n/);
    assert.match(text, /`pnpm run test`[^]*`pnpm run typecheck`/);
    assert.match(text, /wait for my yes[^]*deploying[^]*deleting[^]*money/);
    assert.match(text, /what you did not check/);
    assert.match(text, /correct you[^]*that job only[^]*second time/);
    // Agents of one project write to each other, and a refactoring deletes files: neither needs a yes.
    assert.match(text, /outside this project/);
    assert.match(text, /files git does not keep/);
    assert.doesNotMatch(text, /\b(NEVER|ALWAYS|MUST|IMPORTANT)\b/);
    assert.ok(text.split("\n").length < 40, "short enough to be read every time");
    assert.match(out, /CLAUDE\.md.*yours/);
    assert.equal(rulesSummary(checkRules(dir)), null, "what we write is not something to tidy up");
  }));

  it("keeps what the user changed in it, and a second init adds nothing", withRepo({ "package.json": SHOP }, async (dir) => {
    await init(dir);
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), read(dir).replace("# shop", "# My shop"));
    const mine = read(dir);
    await init(dir);
    assert.equal(read(dir), mine);
    await run(dir, "init", "--remove");
    assert.match(read(dir), /^# My shop/);
    assert.doesNotMatch(read(dir), /agent-brain/);
  }));

  it("is named among the files to commit until the others can have it, and never when git ignores it", withRepo({ "package.json": SHOP }, async (dir) => {
    const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "ignore" });
    const note = /CLAUDE\.md: not committed/;
    assert.match(await init(dir), note);
    git("add", "-A");
    git("commit", "-qm", "2");
    assert.doesNotMatch(await init(dir), note);
    // A rule of the user's own that is not committed yet is not our business; a commit without our block is.
    fs.appendFileSync(path.join(dir, "CLAUDE.md"), "\nMine.\n");
    assert.doesNotMatch(await init(dir), note);
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), "Mine.\n");
    git("commit", "-qam", "3");
    assert.match(await init(dir), note);
    git("commit", "-qam", "4");
    // An update writes a newer block: the others have the old one until this is committed, too.
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), read(dir).replace(/(agent-brain:start -->\n)[^]*?(\n<!-- agent-brain:end)/, "$1An older block.$2"));
    git("commit", "-qam", "5");
    assert.match(await init(dir), note);
    git("rm", "-q", "--cached", "CLAUDE.md");
    fs.writeFileSync(path.join(dir, ".gitignore"), "CLAUDE.md\n.agent-brain-local/\n");
    assert.doesNotMatch(await init(dir), /CLAUDE\.md: /);
  }));
  it("managedRuleFiles may say ./CLAUDE.md", withRepo({ ".agent-brain.json": JSON.stringify({ projectId: "shop", workerUrl: "https://b.test", memoryPolicy: { managedRuleFiles: ["./CLAUDE.md"] } }) }, async (dir) => {
    await init(dir);
    assert.match(read(dir), /^# shop[^]*agent-brain:start/);
  }));

  it("is taken out again when nobody changed it, and left out on request", withRepo({ "package.json": SHOP }, async (dir) => {
    await init(dir);
    await run(dir, "init", "--remove");
    assert.equal(fs.existsSync(path.join(dir, "CLAUDE.md")), false);
    await init(dir, "--no-starter");
    assert.match(read(dir), /^<!-- agent-brain:start -->/);
    // The start that 0.6.0 wrote had one sentence less: it is as untouched as today's.
    fs.rmSync(path.join(dir, "CLAUDE.md"));
    await init(dir);
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), read(dir).replace(/When I correct you[^\n]*\n\n/, ""));
    await run(dir, "init", "--remove");
    assert.equal(fs.existsSync(path.join(dir, "CLAUDE.md")), false);
  }));

  it("names a type check that really checks: Vite's tsconfig.json only points to others", withRepo({
    "package.json": JSON.stringify({ name: "shop", scripts: { dev: "vite" } }),
    "tsconfig.json": '{\n  // solution\n  "files": [],\n  "references": [{ "path": "./tsconfig.app.json" }, { "path": "./tsconfig.node.json" },],\n  "compilerOptions": { "paths": { "@/*": ["./src/*"] } }\n}',
    "tsconfig.app.json": "{}",
    "tsconfig.node.json": "{}"
  }, async (dir) => {
    await init(dir);
    assert.match(read(dir), /Type check: `npx --no-install tsc --noEmit -p tsconfig\.app\.json && npx --no-install tsc --noEmit -p tsconfig\.node\.json`/);
  }));

  const TS = (parts: string[], more: Record<string, string> = {}, deps: Record<string, string> = {}) => ({
    "package.json": JSON.stringify({ name: "shop", devDependencies: { typescript: "5", ...deps } }),
    "tsconfig.json": JSON.stringify({ include: [], references: parts.map((p) => ({ path: p })) }),
    ...more
  });
  for (const [what, files, command] of [
    ["include: [] is the same", TS(["app"], { "app/tsconfig.json": "{}" }), "npx --no-install tsc --noEmit -p app"],
    ["tsc cannot read .vue, vue-tsc can", TS(["./tsconfig.app.json"], { "tsconfig.app.json": "{}" }, { vue: "3", "vue-tsc": "2" }), "npx --no-install vue-tsc --noEmit -p tsconfig.app.json"],
    ["without vue-tsc nothing is claimed", TS(["./tsconfig.app.json"], { "tsconfig.app.json": "{}" }, { vue: "3" }), null],
    ["parts that need each other are built", TS(["a", "b"], { "a/tsconfig.json": '{"compilerOptions":{"outDir":"dist"}}', "b/tsconfig.json": '{"compilerOptions":{"outDir":"dist"},"references":[{"path":"../a"}]}' }), "npx --no-install tsc --build"],
    ["but not when that writes next to the sources", TS(["a", "b"], { "a/tsconfig.json": "{}", "b/tsconfig.json": '{"references":[{"path":"../a"}]}' }), null]
  ] as Array<[string, Record<string, string>, string | null]>) {
    it(`type check: ${what}`, withRepo(files, (dir) => {
      assert.equal(detectTypecheckCommand(dir), command);
      assert.match(detectProjectLanes(dir)[0]!.testCommand, command ? /tsc/ : /no test command/);
    }));
  }

  it("names the test command of a project that is not JavaScript", withRepo({ "go.mod": "module x" }, async (dir) => {
    await init(dir, "--lang", "tr");
    assert.match(read(dir), /Testler: `go vet \.\/\.\.\. && go test \.\/\.\.\.`/);
    assert.match(read(dir), /evet dememi bekle/);
  }));
});

describe("a project whose rules are in AGENTS.md", { concurrency: 6 }, () => {
  // Claude Code reads no AGENTS.md, in no folder, once there is a CLAUDE.md: to create one would switch those rules off.
  const MINE = "# Rules\n\nTwo spaces.\n";
  const BLOCK = /<!-- agent-brain:start -->/g;

  it("gets our block there and no CLAUDE.md, however often init runs, and gives everything back", withRepo({ "AGENTS.md": MINE }, async (dir) => {
    await init(dir);
    await init(dir);
    assert.equal(fs.existsSync(path.join(dir, "CLAUDE.md")), false);
    assert.ok(read(dir, "AGENTS.md").startsWith(MINE));
    assert.equal(read(dir, "AGENTS.md").match(BLOCK)?.length, 1);
    assert.doesNotMatch(read(dir, "AGENTS.md"), /wait for my yes/, "it has rules of its own");
    assert.equal(rulesSummary(checkRules(dir)), null);
    await run(dir, "init", "--remove");
    assert.equal(read(dir, "AGENTS.md"), MINE);
  }));

  for (const file of ["packages/api/AGENTS.md", ".claude/AGENTS.md"]) {
    it(`also when the only one is ${file}`, withRepo({ [file]: MINE }, async (dir) => {
      await init(dir);
      assert.equal(fs.existsSync(path.join(dir, "CLAUDE.md")), false);
      // Something is read at the start already, or the root gets the same short start as any other project.
      assert.match(read(dir, "AGENTS.md"), file.startsWith(".claude") ? /^<!-- agent-brain:start -->/ : /^# [^]*wait for my yes[^]*agent-brain:start/);
      assert.equal(read(dir, file), MINE);
      await run(dir, "init", "--remove");
      assert.equal(fs.existsSync(path.join(dir, "AGENTS.md")), false);
    }));
  }

  it("an install that switched them off is repaired by the next init", withRepo({
    "AGENTS.md": MINE,
    "CLAUDE.md": "<!-- agent-brain:start -->\nold\n<!-- agent-brain:end -->\n",
    ".agent-brain.json": JSON.stringify({ projectId: "shop", workerUrl: "https://b.test", memoryPolicy: { managedRuleFiles: ["CLAUDE.md"] } })
  }, async (dir) => {
    assert.match(rulesSummary(checkRules(dir))!, /AGENTS\.md is not read/);
    assert.match(await init(dir), /CLAUDE\.md[^\n]*AGENTS\.md/);
    assert.equal(fs.existsSync(path.join(dir, "CLAUDE.md")), false);
    assert.equal(read(dir, "AGENTS.md").match(BLOCK)?.length, 1);
  }));

  it("the block follows when the user writes a CLAUDE.md later", withRepo({ "AGENTS.md": MINE }, async (dir) => {
    await init(dir);
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), "Answer in English.\n");
    await init(dir);
    assert.match(read(dir), /^Answer in English\.\n\n<!-- agent-brain:start -->/);
    await run(dir, "init", "--remove");
    assert.equal(read(dir), "Answer in English.\n");
    assert.equal(read(dir, "AGENTS.md"), MINE);
  }));

  it("an empty CLAUDE.md switches them off just the same, and holds nothing to lose", withRepo({ "AGENTS.md": MINE, "CLAUDE.md": "" }, async (dir) => {
    assert.match(await init(dir), /CLAUDE\.md is gone[^\n]*no text of yours/);
    assert.equal(fs.existsSync(path.join(dir, "CLAUDE.md")), false);
    assert.ok(read(dir, "AGENTS.md").startsWith(MINE));
    assert.deepEqual(checkRules(dir).files.map((f) => f.path), ["AGENTS.md"]);
  }));

  it("also one that nobody named", withRepo({ "AGENTS.md": MINE, "CLAUDE.md": "", ".agent-brain.json": JSON.stringify({ projectId: "shop", workerUrl: "https://b.test", memoryPolicy: { managedRuleFiles: [".claude/CLAUDE.md"] } }) }, async (dir) => {
    await init(dir);
    assert.deepEqual(checkRules(dir).files.map((f) => f.path), ["AGENTS.md"]);
  }));

  it("a block meant for an AGENTS.md that nobody would read goes to CLAUDE.md", withRepo({ ".claude/CLAUDE.md": "Mine.\n", ".agent-brain.json": JSON.stringify({ projectId: "shop", workerUrl: "https://b.test", memoryPolicy: { managedRuleFiles: ["AGENTS.md"] } }) }, async (dir) => {
    await init(dir);
    assert.match(read(dir), /agent-brain:start/);
    assert.equal(fs.existsSync(path.join(dir, "AGENTS.md")), false);
  }));

  it("an AGENTS.md that is only another name of CLAUDE.md is left alone", { skip: LINKS }, withRepo({}, async (dir) => {
    await init(dir, "--no-starter");
    fs.symlinkSync("CLAUDE.md", path.join(dir, "AGENTS.md"));
    // This one alone would ask for the block to move: into the very file it is to leave.
    fs.writeFileSync(path.join(dir, ".claude", "AGENTS.md"), MINE);
    await init(dir);
    assert.match(read(dir), /agent-brain:start/);
    assert.equal(read(dir, "AGENTS.md"), read(dir));
  }));

  it("one file under two names keeps its block", { skip: LINKS }, withRepo({ "AGENTS.md": MINE, ".agent-brain.json": JSON.stringify({ projectId: "shop", workerUrl: "https://b.test", memoryPolicy: { managedRuleFiles: ["AGENTS.md"] } }) }, async (dir) => {
    fs.symlinkSync("AGENTS.md", path.join(dir, "CLAUDE.md"));
    await init(dir);
    assert.match(read(dir), /agent-brain:start/);
  }));

  it("both files named by hand stay as they are, however often init runs", withRepo({ ".agent-brain.json": JSON.stringify({ projectId: "shop", workerUrl: "https://b.test", memoryPolicy: { managedRuleFiles: ["CLAUDE.md", "AGENTS.md"] } }) }, async (dir) => {
    await init(dir, "--no-starter");
    await init(dir, "--no-starter");
    assert.match(read(dir), /agent-brain:start/);
    assert.match(read(dir, "AGENTS.md"), /agent-brain:start/);
  }));

  it("a link of the user's survives init --remove", { skip: LINKS }, withRepo({}, async (dir) => {
    fs.writeFileSync(path.join(dir, "AGENTS.md"), "");
    fs.symlinkSync("AGENTS.md", path.join(dir, "CLAUDE.md"));
    await init(dir);
    assert.match(read(dir, "AGENTS.md"), /agent-brain:start/);
    await run(dir, "init", "--remove");
    assert.ok(fs.lstatSync(path.join(dir, "CLAUDE.md")).isSymbolicLink());
    assert.equal(read(dir), "");
  }));

  for (const managed of [["./CLAUDE.md"], ["AGENTS.md", "CLAUDE.md"]]) {
    it(`managedRuleFiles ${managed.join(", ")} set by hand switches nothing off either`, withRepo({ "templates/x/AGENTS.md": MINE, ".agent-brain.json": JSON.stringify({ projectId: "shop", workerUrl: "https://b.test", memoryPolicy: { managedRuleFiles: managed } }) }, async (dir) => {
      await init(dir);
      assert.equal(fs.existsSync(path.join(dir, "CLAUDE.md")), false);
      assert.match(read(dir, "AGENTS.md"), /^# shop/);
    }));
  }

  it("a folder with a CLAUDE.md of its own switches off the AGENTS.md next to it", withRepo({ "AGENTS.md": MINE, "api/AGENTS.md": MINE, "api/CLAUDE.md": "Four spaces.\n", "web/AGENTS.md": MINE }, async (dir) => {
    const c = checkRules(dir);
    assert.deepEqual(c.agentsUnread, ["api/AGENTS.md"]);
    assert.deepEqual(c.later, ["api/CLAUDE.md", "web/AGENTS.md"]);
  }));

  it("a folder without git is looked through too", withRepo({ "api/AGENTS.md": MINE, "node_modules/x/AGENTS.md": MINE }, async (dir) => {
    drop(path.join(dir, ".git"));
    assert.deepEqual(checkRules(dir).later, ["api/AGENTS.md"]);
  }));

  it("an AGENTS.md that leads out of the repository is not written, and the old block stays where it is", { skip: LINKS }, withRepo({}, async (dir) => {
    const outer = repo({ "AGENTS.md": MINE });
    try {
      await init(dir, "--no-starter");
      fs.symlinkSync(path.join(outer, "AGENTS.md"), path.join(dir, "AGENTS.md"));
      await init(dir);
      assert.match(read(dir), /agent-brain:start/);
      assert.equal(read(outer, "AGENTS.md"), MINE);
      await run(dir, "init", "--remove");
      assert.equal(fs.existsSync(path.join(dir, "CLAUDE.md")), false);
    } finally {
      drop(outer);
    }
  }));

  it("a block next to a CLAUDE.md that imports AGENTS.md stays where the user put it", withRepo({ "AGENTS.md": MINE, "CLAUDE.md": "@AGENTS.md\n", ".agent-brain.json": JSON.stringify({ projectId: "shop", workerUrl: "https://b.test", memoryPolicy: { managedRuleFiles: ["AGENTS.md"] } }) }, async (dir) => {
    await init(dir);
    assert.equal(read(dir), "@AGENTS.md\n");
    assert.match(read(dir, "AGENTS.md"), /agent-brain:start/);
  }));

  it("rules says what is read later when nothing is read at the start", withRepo({ "api/AGENTS.md": MINE }, async (dir) => {
    assert.match(await run(dir, "rules"), /Nothing is read[^]*api\/AGENTS\.md/);
  }));

  it("a CLAUDE.md the user wrote decides for itself; the ones it switches off are named", withRepo({ "AGENTS.md": MINE, "packages/api/AGENTS.md": MINE, "packages/web/AGENTS.md": MINE, "packages/web/CLAUDE.md": "@AGENTS.md\n", "examples/x/AGENTS.md": MINE, "CLAUDE.md": "@AGENTS.md\n" }, async (dir) => {
    await init(dir);
    assert.ok(read(dir).startsWith("@AGENTS.md\n"));
    assert.equal(read(dir, "AGENTS.md"), MINE);
    assert.deepEqual(checkRules(dir).agentsUnread, ["packages/api/AGENTS.md"]);
    await run(dir, "init", "--remove");
    assert.equal(read(dir), "@AGENTS.md\n");
  }));
});

describe("what every session reads at its start", { concurrency: 6 }, () => {
  const rules = [
    "# Shop",
    "The totals live in `src/totals.ts:12`, the old ones in `src/old/totals.ts`.",
    "Run `npm run test`, then `npm run gone`. Everything of `npm run check:*` too.",
    "Generated: `dist/app.js`. Docs: `docs/`. Mime: `application/json`, branch `origin/main`, page `example.com/a.html`, any `src/*.ts`.",
    "A price is always written with two digits after the point.",
    "NEVER push on a Friday. You MUST ask.",
    "- a price is always written with two digits after the point!",
    "<!-- a note for people, `src/nobody.ts` -->",
    "@docs/more.md",
    "```",
    "@docs/example.md",
    "```"
  ].join("\n");
  const files = {
    "CLAUDE.md": rules,
    "docs/more.md": "More.\n",
    "docs/example.md": "Example.\n",
    "src/totals.ts": "",
    ".gitignore": "dist/\n",
    "package.json": JSON.stringify({ scripts: { test: "x" } }),
    ".claude/rules/all.md": "For all.\n",
    ".claude/rules/api.md": "---\npaths:\n  - \"api/**\"\n---\nOnly there.\n",
    "AGENTS.md": "Not read next to a CLAUDE.md.\n"
  };

  it("counts the files Claude Code loads, not the ones it loads later", withRepo(files, async (dir) => {
    assert.deepEqual(checkRules(dir).files.map((f) => f.path), ["CLAUDE.md", "docs/more.md", ".claude/rules/all.md"]);
  }));

  it("finds paths and scripts that are gone, lines that come twice, and shouting", withRepo(files, async (dir) => {
    const c = checkRules(dir);
    assert.deepEqual(c.missing.map((m) => `${m.at} ${m.what}`), ["CLAUDE.md:2 src/old/totals.ts", "CLAUDE.md:3 npm run gone"]);
    assert.deepEqual(c.twice.map((t) => [t.at, t.also]), [["CLAUDE.md:7", "CLAUDE.md:5"]]);
    assert.deepEqual(c.loud, ["CLAUDE.md:6"]);
    assert.match(rulesSummary(c)!, /2 .*not (there|found)/);
  }));

  it("the report says what to do, and that the user decides", withRepo(files, async (dir) => {
    const out = await run(dir, "rules");
    assert.match(out, /CLAUDE\.md:2 +src\/old\/totals\.ts/);
    assert.match(out, /AGENTS\.md[^]*not read/);
    assert.match(out, /change nothing yet[^]*contradict[^]*wait for/i);
    assert.equal(read(dir), rules, "it only looks");
  }));

  it("a file of more than 200 lines is worth a word, a short one is not", withRepo({ "CLAUDE.md": Array.from({ length: 201 }, (_, i) => `Rule ${i}.`).join("\n") }, async (dir) => {
    assert.match(rulesSummary(checkRules(dir))!, /201 lines[^]*200/);
    assert.match(await init(dir), /201 lines[^]*trunkmates rules/);
    assert.match(await run(dir, "doctor"), /\[WARN\][^\n]*(201|21\d) lines/);
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), "Two spaces.\n");
    assert.equal(rulesSummary(checkRules(dir)), null);
    assert.match(rulesReport(checkRules(dir)), /nothing else stands out/i);
  }));

  it("five short files are not one long one", withRepo(Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`.claude/rules/r${n}.md`, Array.from({ length: 50 }, (_, i) => `Rule ${n}.${i}.`).join("\n")])), async (dir) => {
    assert.equal(rulesSummary(checkRules(dir)), null);
  }));

  it("names only what is surely gone", withRepo({
    "package.json": SHOP,
    "src/a.ts": "",
    "CLAUDE.md": [
      "We npm run whenever we can. `npm run -s test`, `npm run --silent test`, `pnpm run -r test`, `bun run src/index.ts`, `yarn run eslint`.",
      "```",
      "yarn run v1.22.19",
      "$ npm run dev",
      "```",
      "```ts",
      "npm run nowhere",
      "```",
      "```bash",
      "$ npm run lost",
      "```",
      "`./src/gone.ts` and `yarn run check:gone`"
    ].join("\n")
  }, async (dir) => {
    assert.deepEqual(checkRules(dir).missing.map((m) => `${m.at} ${m.what}`), ["CLAUDE.md:10 npm run lost", "CLAUDE.md:12 src/gone.ts", "CLAUDE.md:12 yarn run check:gone"]);
  }));

  it("a path behind a link does not make build output look gone", withRepo({ "CLAUDE.md": "`dist/app.js` and `linked/deep/gone.ts` and `src/gone.ts`\n", ".gitignore": "dist/\n", "src/a.ts": "", "real/a.ts": "" }, async (dir) => {
    fs.mkdirSync(path.join(dir, "dist"));
    fs.symlinkSync(path.join(dir, "real"), path.join(dir, "linked"), "junction");
    assert.deepEqual(checkRules(dir).missing.map((m) => m.what), ["src/gone.ts"]);
  }));

  it("our own block in two files is not the user's repetition", withRepo({ "AGENTS.md": "Two spaces.\n", "CLAUDE.md": "@AGENTS.md\nMine.\n", ".agent-brain.json": JSON.stringify({ projectId: "shop", workerUrl: "https://b.test", memoryPolicy: { managedRuleFiles: ["CLAUDE.md", "AGENTS.md"] } }) }, async (dir) => {
    await init(dir);
    assert.match(read(dir), /agent-brain:start/);
    assert.match(read(dir, "AGENTS.md"), /agent-brain:start/);
    assert.deepEqual(checkRules(dir).twice, []);
  }));

  it("a large or odd file does not hold init and doctor up", withRepo({ "src/a.ts": "" }, async (dir) => {
    const time = (text: string) => {
      fs.writeFileSync(path.join(dir, "CLAUDE.md"), text);
      const start = Date.now();
      checkRules(dir);
      return Date.now() - start;
    };
    const took = {
      oneMissing: time("See `src/gone.ts`.\n".repeat(500)),
      manyMissing: time(Array.from({ length: 500 }, (_, i) => `See \`src/gone${i}.ts\`.`).join("\n")),
      ticks: time("`".repeat(100_000)),
      tildes: time("~~~\n".repeat(30_000)),
      comments: time("<!--".repeat(80_000)),
      at: time(`@a/b @${"a".repeat(200_000)}`),
      words: time("a.".repeat(100_000))
    };
    // Before, each of these took from 18 seconds to more than a minute.
    for (const [what, ms] of Object.entries(took)) assert.ok(ms < 8000, `${what}: ${ms} ms (${JSON.stringify(took)})`);
  }));

  it("what cannot be read does not stop init", withRepo({ ".claude/rules": "a file, not a folder", "CLAUDE.md": "Mine.\n" }, async (dir) => {
    await init(dir);
    assert.match(read(dir), /^Mine\.\n\n<!-- agent-brain:start -->/);
  }));

  it("a file keeps its line ends and its byte order mark", withRepo({ "CLAUDE.md": "\uFEFF# Mine\r\n\r\nTwo spaces.\r\n" }, async (dir) => {
    await init(dir);
    assert.ok(read(dir).startsWith("\uFEFF# Mine\r\n"));
    assert.doesNotMatch(read(dir), /[^\r]\n/);
    await run(dir, "init", "--remove");
    assert.equal(read(dir), "\uFEFF# Mine\r\n\r\nTwo spaces.\r\n");
  }));

  it("a repository without rules has nothing to say", withRepo({}, async (dir) => {
    assert.deepEqual(checkRules(dir).files, []);
    assert.match(await run(dir, "rules"), /Nothing is read/);
  }));
});
