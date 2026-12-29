import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, mock } from "node:test";
import { fileURLToPath } from "node:url";
import { speakAs } from "@agent-brain/shared";
import { encodeClaudeProjectDir } from "./claude-config.js";
import { checkRules, rulesReport, rulesSummary } from "./rules.js";
import { compareReport, compareRules, saveRules } from "./rules-copy.js";

speakAs(() => "en");

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.js");
const NOBODY = path.join(os.tmpdir(), "ab-nobody");
/** Windows lets only some accounts create a link to a file. */
const LINKS = ((): string | false => {
  const at = path.join(os.tmpdir(), `ab-tidy-link-${process.pid}`);
  try {
    fs.symlinkSync("nowhere", at);
    fs.rmSync(at);
    return false;
  } catch {
    return "needs the right to create links";
  }
})();

const write = (dir: string, files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
};
const git = (dir: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "ignore" });
const withRepo = (files: Record<string, string>, fn: (dir: string) => void | Promise<void>) => async () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ab-tidy-")));
  try {
    write(dir, files);
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "1", "--allow-empty");
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(`${dir}-home`, { recursive: true, force: true });
  }
};
const run = (dir: string, home: string, ...args: string[]) => new Promise<string>((resolve) => {
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: "", BRAIN_API_KEY: "", AGENT_BRAIN_URL: "", AGENT_BRAIN_LANG: "en" };
  execFile(process.execPath, [CLI, ...args], { cwd: dir, env }, (_error, stdout, stderr) => resolve(stdout + stderr));
});
const check = (dir: string, roots: string[] = [NOBODY]) => checkRules(dir, roots);
const skill = (description: string, body = "Body.\n", more = "") => `---\nname: x\ndescription: ${description}\n${more}---\n\n${body}`;

describe("what else comes to an agent at the start", { concurrency: 6 }, () => {
  const files = {
    "CLAUDE.md": "A price is always written with two digits after the point.\nSince 2026-08-14 nobody deploys on a Friday.\n",
    ".claude/skills/pay/SKILL.md": skill("Payments. Use for refunds.", "- a price is always written with two digits after the point\nSee `src/gone.ts` and `ref/how.md`.\n"),
    ".claude/skills/pay/ref/how.md": "How.\n",
    ".claude/skills/hidden/SKILL.md": skill("Only when somebody types it.", "Body.\n", "disable-model-invocation: true\n"),
    ".claude/skills/folded/SKILL.md": "---\nname: folded\ndescription: >-\n  Two lines\n  of text.\nwhen_to_use: Also this.\n---\nBody.\n",
    ".claude/skills/bare/SKILL.md": "\nThe first line counts.\n\nNot this one.\n",
    ".claude/agents/reviewer.md": skill("Reviews a change."),
    ".claude/commands/go.md": "Go on with the work.\n",
    ".claude/settings.json": JSON.stringify({ hooks: {
      SessionStart: [{ hooks: [{ type: "command", command: "node .claude/hooks/hello.mjs" }] }],
      UserPromptSubmit: [{ hooks: [{ type: "command", command: "node", args: [".claude/hooks/each.mjs"] }] }],
      Stop: [{ hooks: [{ type: "command", command: "node .claude/hooks/bye.mjs" }] }]
    } }),
    "src/a.ts": ""
  };

  it("counts what skills, agents and commands say about themselves", withRepo(files, (dir) => {
    assert.deepEqual(check(dir).onDemand.map((d) => [d.kind, d.path, d.chars]), [
      ["skill", ".claude/skills/bare/SKILL.md", "The first line counts.".length],
      ["skill", ".claude/skills/folded/SKILL.md", "Two lines of text. Also this.".length],
      ["skill", ".claude/skills/hidden/SKILL.md", 0],
      ["skill", ".claude/skills/pay/SKILL.md", "Payments. Use for refunds.".length],
      ["agent", ".claude/agents/reviewer.md", "Reviews a change.".length],
      ["command", ".claude/commands/go.md", "Go on with the work.".length]
    ]);
  }));

  it("finds a rule that a skill repeats, and a file a skill names that is gone", withRepo(files, (dir) => {
    const c = check(dir);
    assert.deepEqual(c.twice.map((t) => [t.at, t.also]), [[".claude/skills/pay/SKILL.md:6", "CLAUDE.md:1"]]);
    assert.deepEqual(c.missing.map((m) => `${m.at} ${m.what}`), [".claude/skills/pay/SKILL.md:7 src/gone.ts"]);
    // It may be an example there: init and doctor say nothing about it.
    assert.doesNotMatch(rulesSummary(c)!, /not there/);
  }));

  it("names the hooks whose text everybody reads, and lines with a date", withRepo(files, async (dir) => {
    const c = check(dir);
    assert.deepEqual(c.hooks, ["SessionStart  node .claude/hooks/hello.mjs", "UserPromptSubmit  node .claude/hooks/each.mjs"]);
    assert.deepEqual(c.dated, ["CLAUDE.md:2"]);
    const out = await run(dir, NOBODY, "rules");
    assert.match(out, /hello\.mjs[^]*each\.mjs/);
    assert.match(out, /CLAUDE\.md:2/);
    assert.match(out, /4 skills/);
    assert.doesNotMatch(out, /bye\.mjs/);
  }));

  it("shows what only this user has, with the part of the notes that is not read any more", withRepo(files, (dir) => {
    const root = `${dir}-home`;
    write(root, {
      "CLAUDE.md": "Speak plainly.\n",
      [`projects/${encodeClaudeProjectDir(dir)}/memory/MEMORY.md`]: Array.from({ length: 230 }, (_, i) => `- note ${i}`).join("\n")
    });
    const c = check(dir, [root]);
    assert.deepEqual(c.own.map((o) => [path.basename(o.path), o.lines, o.cut]), [["CLAUDE.md", 1, false], ["MEMORY.md", 230, true]]);
    assert.match(rulesReport(c), /MEMORY\.md +230[^\n]*200/);
    assert.doesNotMatch(rulesSummary(c) ?? "", /MEMORY|Speak/, "nothing of one person in what init says about the project");
  }));

  it("the user's own rules, hooks and skills come to every session as well", withRepo({ "CLAUDE.md": "Mine.\n" }, (dir) => {
    const root = `${dir}-home`;
    write(root, {
      "rules/tone.md": "Speak plainly.\nAnd briefly.\n",
      "rules/api.md": "---\npaths: [\"api/**\"]\n---\nOnly there.\n",
      "skills/mine/SKILL.md": skill("Does my thing."),
      "settings.json": JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "node greet.mjs" }] }] } })
    });
    const c = check(dir, [root]);
    assert.deepEqual(c.own.map((o) => [path.basename(o.path), o.lines]), [["tone.md", 2]]);
    assert.deepEqual(c.hooks, []);
    const out = rulesReport(c);
    assert.match(out, /only yours[^]*tone\.md +2[^]*1 skill[^\n]*14 char[^]*SessionStart  node greet\.mjs/i);
    assert.equal(rulesSummary(c), null);
  }));

  it("a hook is named by its event and its script, never by what else stands in the command", withRepo({ "CLAUDE.md": "Mine.\n" }, (dir) => {
    const hidden = ["s3cr", "et"].join("");
    const hook = (command: string, args?: string[]) => ({ type: "command", command, args });
    write(dir, { ".claude/settings.json": JSON.stringify({ hooks: { SessionStart: [{ hooks: [
      hook("\"$CLAUDE_PROJECT_DIR\"/.claude/hooks/start.sh"),
      hook(`KEY=${hidden} node hooks/a.mjs --token ${hidden} --key=${hidden}.js`),
      hook(`curl -H "Authorization: Bearer ${hidden}" https://me:${hidden}@api.example/${hidden}/run.sh`),
      hook(`bash -c 'KEY=${hidden} ./b.sh'`),
      hook("node", ["my hooks/c.mjs", hidden]),
      hook(`KEY=${hidden}`),
      { type: "http", url: `https://me:${hidden}@api.example/${hidden}?key=${hidden}` },
      { type: "http", url: hidden },
      hook("node old.js && node \"C:/my hooks/d.ts\""),
      hook("C:/Program Files/node.exe", ["a.mjs"])
    ] }] } }) });
    const c = check(dir);
    assert.deepEqual(c.hooks.map((h) => h.replace("SessionStart  ", "")), [
      "$CLAUDE_PROJECT_DIR/.claude/hooks/start.sh", "node hooks/a.mjs …", "curl …", "bash …", "node c.mjs …", "…", "https://api.example …", "…",
      "node old.js … d.ts", "node.exe a.mjs"
    ]);
    assert.ok(!rulesReport(c).includes(hidden));
  }));

  it("a description Claude Code cuts off is worth a word, and so are more than it can show", withRepo({
    "CLAUDE.md": "Mine.\n",
    ".claude/skills/long/SKILL.md": skill("x".repeat(1600))
  }, (dir) => {
    assert.match(rulesSummary(check(dir))!, /1 skill description[^]*1,536/);
    assert.match(rulesReport(check(dir)), /long\/SKILL\.md +1,600/);
    write(dir, Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`.claude/skills/s${i}/SKILL.md`, skill("y".repeat(1400))])));
    assert.match(rulesSummary(check(dir))!, /31 skills[^]*43,536 characters/);
  }));

  it("broken settings and odd skills stop nothing", withRepo({
    "CLAUDE.md": "Mine.\n",
    ".claude/settings.json": "{ not json",
    ".claude/skills/README.md": "Not a skill.\n",
    ".claude/skills/empty/SKILL.md": "",
    ".claude/skills/open/SKILL.md": "---\ndescription: never closed\n",
    ".claude/agents": "a file, not a folder"
  }, (dir) => {
    const c = check(dir);
    assert.deepEqual(c.hooks, []);
    assert.equal(c.onDemand.length, 2);
    assert.equal(rulesSummary(c), null);
  }));

  it("a project with skills and no rule file still hears about them", withRepo({ ".claude/skills/pay/SKILL.md": skill("Payments.") }, (dir) => {
    assert.match(rulesReport(check(dir)), /Nothing is read at the start[^]*1 skill/);
  }));
});

describe("tidying up without losing anything", { concurrency: 6 }, () => {
  const before = [
    "# Shop",
    "Run `npm run check:prices` before you touch a price.",
    "A refund is possible for 14 days, and the fee is 15%.",
    "The bank answers at https://bank.example/api within 30 seconds.",
    "Be a good engineer and think step by step.",
    "Orders live in `src/orders.ts` and nowhere else in here.",
    "",
    "```bash",
    "npm run seed   # fills the test shop",
    "```",
    "```",
    "├── src/      a drawing is no command",
    "```"
  ].join("\n");

  it("says how much shorter it became, what moved where, and which facts stand nowhere any more", withRepo({ "CLAUDE.md": before, "docs/old.md": "The bank: https://bank.example/api\n", "src/orders.ts": "" }, (dir) => {
    const saved = saveRules(dir, check(dir), new Date("2026-12-27T12:00:00Z"));
    assert.equal(saved.files, 1);
    write(dir, {
      "CLAUDE.md": "# Shop\nBefore a price: `npm run check:prices`. Refunds: 14 days.\n",
      ".claude/skills/orders/SKILL.md": skill("Orders.", "Orders live in `src/orders.ts` and nowhere else in here.\n")
    });
    const d = compareRules(dir, check(dir))!;
    assert.deepEqual(d.lines, [13, 2]);
    assert.deepEqual(d.moved, [{ to: ".claude/skills/orders/SKILL.md", lines: 1 }]);
    assert.deepEqual(d.lost.map((l) => `${l.at} ${l.what}`), ["CLAUDE.md:3 15%", "CLAUDE.md:4 30 seconds", "CLAUDE.md:9 npm run seed"]);
    assert.deepEqual(d.elsewhere.map((l) => `${l.what} ${l.to}`), ["https://bank.example/api docs/old.md"]);
    const out = compareReport(d);
    assert.match(out, /13 → 2/);
    assert.match(out, /stand nowhere[^]*npm run seed/);
  }));

  it("nothing lost is said, too", withRepo({ "CLAUDE.md": before }, (dir) => {
    saveRules(dir, check(dir));
    fs.appendFileSync(path.join(dir, "CLAUDE.md"), "\nOne more.\n");
    const d = compareRules(dir, check(dir))!;
    assert.deepEqual([d.lost, d.elsewhere, d.moved, d.changed], [[], [], [], 0]);
    assert.match(compareReport(d), /nothing is missing[^]*only reading/i);
  }));

  it("copies everything that may be changed, byte for byte, where git does not look", withRepo({
    "CLAUDE.md": "\uFEFFMine.\r\n",
    ".claude/skills/pay/SKILL.md": skill("Payments."),
    ".claude/rules/api.md": "---\npaths:\n  - \"api/**\"\n---\nOnly there.\n",
    "api/AGENTS.md": "Four spaces.\n"
  }, (dir) => {
    const root = `${dir}-home`;
    write(root, { "CLAUDE.md": "Speak plainly.\n" });
    const { at, files } = saveRules(dir, check(dir, [root]));
    assert.equal(files, 5);
    assert.deepEqual(fs.readFileSync(path.join(dir, at, "project/CLAUDE.md")), fs.readFileSync(path.join(dir, "CLAUDE.md")));
    assert.equal(fs.readFileSync(path.join(dir, at, "user/CLAUDE.md"), "utf8"), "Speak plainly.\n");
    assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" }), "", "a copy changes nothing in the project");
  }));

  /** What is reported after the rules became `after`. */
  const lostAfter = (dir: string, after: Record<string, string>, roots?: string[]) => {
    saveRules(dir, check(dir, roots));
    write(dir, after);
    const d = compareRules(dir, check(dir, roots))!;
    return { lost: d.lost.map((l) => l.what), elsewhere: d.elsewhere.map((l) => `${l.what} ${l.to}`), moved: d.moved, changed: d.changed };
  };

  it("sees what stood in the open: ports, paths, links, dates, names, and blocks of any language", withRepo({
    "CLAUDE.md": [
      "The database listens on port 5432 and backs up at 04:00 daily.",
      "Prices live in src/a.ts, settings in config.yml and .env, see [deploy](docs/deploy.md).",
      "Fill it with npm run seed and pass --dry-run first.",
      "Since 2027-01-15 the state is in_escrow, and OAuth2 is version v2.3 (#19).",
      "```sql",
      "DELETE FROM carts WHERE age > 30;",
      "```",
      "```bash",
      "npm run check   # when a price in shop/tax.ts changed, takes 90 seconds",
      "```",
      "Screens: src/pages/{Cart,Order}.tsx",
      "This and/or that is no path, and neither is TCP/IP."
    ].join("\n")
  }, (dir) => {
    const { lost } = lostAfter(dir, { "CLAUDE.md": "# Shop\n" });
    for (const what of ["5432", "04:00", "src/a.ts", "config.yml", ".env", "docs/deploy.md", "npm run seed", "--dry-run", "2027-01-15", "in_escrow", "OAuth2", "v2.3", "#19", "DELETE FROM carts WHERE age > 30;", "npm run check", "shop/tax.ts", "90 seconds", "src/pages/{Cart,Order}.tsx"]) {
      assert.ok(lost.includes(what), `${what} is not in ${JSON.stringify(lost)}`);
    }
    assert.ok(!lost.some((l) => /and\/or|TCP\/IP|^3 |^1 /.test(l)), JSON.stringify(lost));
  }));

  it("a longer command, name or number is another one", withRepo({
    "CLAUDE.md": "`npm run test`, `npm run dev`, `git push --force`, %5 fee, 5 days, 20 users, `src/api`\n"
  }, (dir) => {
    const { lost } = lostAfter(dir, { "CLAUDE.md": "`npm run test:unit`, `npm run dev:admin`, `git push --force-with-lease`, %50 fee, 2.5 days, 120 users, `src/api-old`\n" });
    assert.deepEqual(lost.sort(), ["%5", "20 users", "5 days", "git push --force", "npm run dev", "npm run test", "src/api"]);
  }));

  it("other words around it, or another place on the line, are no loss", withRepo({
    "CLAUDE.md": "The port is 5432. A refund takes **14** days (at most 30 items).\n| Limit | 25 |\nThe fee is 15 % of `price`, see `src/fee.ts`.\n\n```\nnpm run seed   # fills it\n```\n"
  }, (dir) => {
    const { lost } = lostAfter(dir, { "CLAUDE.md": "Port: 5432; refunds: 14 days, 30 items; limit: 25.\nFee 15% of `price` (packages/shop/src/fee.ts). First `npm run seed -- --all`.\n" });
    assert.deepEqual(lost, []);
  }));

  it("a rule in a comment, or in a note no rule leads to, is not there for an agent", withRepo({
    "CLAUDE.md": "Run `npm run seed` first.\nRun `npm run check` last.\n",
    ".gitignore": ".claude/session-logs/\n",
    ".claude/session-logs/old.md": "Run `npm run check` last.\n"
  }, (dir) => {
    const { lost, elsewhere, moved } = lostAfter(dir, { "CLAUDE.md": "# Shop\n<!-- Run `npm run seed` first. -->\n" });
    assert.deepEqual(lost, ["npm run seed"]);
    assert.deepEqual(elsewhere, ["npm run check .claude/session-logs/old.md"]);
    assert.deepEqual(moved, []);
  }));

  it("a document counts when a rule or a skill names it, and only then", withRepo({
    "CLAUDE.md": "Run `npm run seed` first of all things.\nRun `npm run check` last of all things.\n"
  }, (dir) => {
    const { lost, elsewhere, moved } = lostAfter(dir, {
      "CLAUDE.md": "Setting up: docs/setup.md\n",
      "docs/setup.md": "Run `npm run seed` first of all things.\n",
      "docs/loose.md": "Run `npm run check` last of all things.\n"
    });
    assert.deepEqual([lost, elsewhere], [[], ["npm run check docs/loose.md"]]);
    assert.deepEqual(moved, [{ to: "docs/setup.md", lines: 1 }]);
  }));

  it("a number somewhere in an old document is chance; with its whole line it moved there", withRepo({
    "CLAUDE.md": "- The database listens on port 5432.\n- Refunds take 14 days.\n",
    "docs/log.md": "In 2024 we sold 5432 shirts within 14 days.\n"
  }, (dir) => {
    const { lost, elsewhere } = lostAfter(dir, { "CLAUDE.md": "# Shop\n", "docs/loose.md": "* The database listens on port 5432.\n" });
    assert.deepEqual([lost, elsewhere], [["14 days"], ["5432 docs/loose.md"]]);
  }));

  it("looks at nothing outside of the project and the user's folder, whatever a rule names", withRepo({
    "CLAUDE.md": "See https://example.invalid/docs/a.md, //example.invalid/share/b.md, /etc/c.md, ../../d.md, @../e.md and Z:/f.md.\n"
  }, (dir) => {
    saveRules(dir, check(dir));
    const looked: string[] = [];
    const stat = fs.statSync;
    const spy = mock.method(fs, "statSync", ((p: fs.PathLike, o?: fs.StatSyncOptions) => (looked.push(path.resolve(String(p))), stat(p, o))) as typeof fs.statSync);
    try {
      compareRules(dir, check(dir));
    } finally {
      spy.mock.restore();
    }
    assert.ok(looked.length > 0);
    assert.deepEqual(looked.filter((p) => !p.startsWith(dir) && !p.startsWith(NOBODY)), []);
  }));

  it("an AGENTS.md nobody reads is no place for a rule", withRepo({ "CLAUDE.md": "Run `npm run seed` first.\n" }, (dir) => {
    assert.deepEqual(lostAfter(dir, { "CLAUDE.md": "# Shop\n", "AGENTS.md": "Run `npm run seed` first.\n" }).elsewhere, ["npm run seed AGENTS.md"]);
  }));

  it("the user's notes are copied whole, and moving a line between them loses nothing", withRepo({ "CLAUDE.md": "Mine.\n" }, (dir) => {
    const root = `${dir}-home`;
    const memory = `projects/${encodeClaudeProjectDir(dir)}/memory`;
    write(root, { [`${memory}/MEMORY.md`]: "- The key turns after `rotate-key` ran.\n- Deploy with `ship it`.\n", [`${memory}/old.md`]: "The port was 6543.\n" });
    const { at, files } = saveRules(dir, check(dir, [root]));
    assert.equal(files, 3);
    assert.equal(fs.readFileSync(path.join(dir, at, "user", memory, "old.md"), "utf8"), "The port was 6543.\n");
    write(root, { [`${memory}/MEMORY.md`]: "- Keys: token.md\n", [`${memory}/token.md`]: "The key turns after `rotate-key` ran.\n", [`${memory}/old.md`]: "Gone.\n" });
    const d = compareRules(dir, check(dir, [root]))!;
    assert.deepEqual(d.lost.map((l) => l.what), ["ship it", "6543"]);
  }));

  it("a rule of the project that only this user's notes still have is gone for everybody else", withRepo({ "CLAUDE.md": "Run `npm run seed` first.\n" }, (dir) => {
    const root = `${dir}-home`;
    write(root, { "CLAUDE.md": "Try `npm run seed`.\n" });
    const { lost, elsewhere } = lostAfter(dir, { "CLAUDE.md": "# Shop\n" }, [root]);
    assert.equal(lost.length, 0);
    assert.match(elsewhere.join(), /npm run seed .*-home\/CLAUDE\.md/);
  }));

  it("a skill may have any name, and may be a link to one that lives elsewhere", withRepo({
    "CLAUDE.md": "Run `npm run seed` first.\n",
    ".gitignore": ".claude/\n",
    ".claude/skills/build/SKILL.md": skill("Builds.", "Run `make all` here.\n")
  }, (dir) => {
    const shared = `${dir}-home/shared`;
    write(shared, { "SKILL.md": skill("Shared.", "See ref/a.md.\n"), "ref/a.md": "Nothing.\n" });
    fs.symlinkSync(shared, path.join(dir, ".claude/skills/linked"), "junction");
    saveRules(dir, check(dir));
    fs.mkdirSync(path.join(dir, ".claude/skills-unused"));
    fs.renameSync(path.join(dir, ".claude/skills/build"), path.join(dir, ".claude/skills-unused/build"));
    write(dir, { "CLAUDE.md": "# Shop\n" });
    write(shared, { "ref/a.md": "Run `npm run seed` first.\n" });
    const d = compareRules(dir, check(dir))!;
    assert.deepEqual([d.lost, d.elsewhere], [[], []]);
  }));

  it("no setting of git changes the answer", withRepo({ "CLAUDE.md": "Run `npm run seed` first.\n", "docs/a.md": "Run `npm run seed` first.\n" }, (dir) => {
    for (const [name, value] of [["grep.lineNumber", "true"], ["grep.column", "true"], ["color.ui", "always"], ["color.grep", "always"], ["grep.fullName", "true"], ["submodule.recurse", "true"]]) git(dir, "config", name!, value!);
    assert.deepEqual(lostAfter(dir, { "CLAUDE.md": "# Shop\n" }).elsewhere, ["npm run seed docs/a.md"]);
  }));

  it("text without spaces between the words is read as well", withRepo({
    "CLAUDE.md": "详见https://example.com/guide，运行前先看。\n（见http://ci.local/x）。\n请在14天内退款，端口5432。\nTürkiye için https://tr.example/wiki/Türkiye sayfası.\n"
  }, (dir) => {
    const lines = fs.readFileSync(path.join(dir, "CLAUDE.md"), "utf8");
    assert.deepEqual(lostAfter(dir, { "CLAUDE.md": `# 店\n${lines}` }).lost, []);
    const { lost } = lostAfter(dir, { "CLAUDE.md": "# 店\n" });
    for (const what of ["https://example.com/guide", "http://ci.local/x", "5432"]) assert.ok(lost.includes(what), JSON.stringify(lost));
  }));

  it("the copy is out of git's sight in every project, before the first private line is in it", async () => {
    for (const ignore of ["credentials.json\n", "copy.json\n", "CLAUDE.md\n", ""]) {
      await withRepo({ "README.md": "x\n", ".gitignore": ignore }, (dir) => {
        const root = `${dir}-home`;
        write(dir, { "CLAUDE.md": "Mine.\n" });
        git(dir, "add", "-f", "CLAUDE.md");
        git(dir, "commit", "-qm", "2");
        write(root, { "CLAUDE.md": "Private.\n" });
        saveRules(dir, check(dir, [root]));
        assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" }), "", `.gitignore: ${ignore}`);
      })();
    }
  });

  it("one line of the old text is one line of the report, and a long list ends in a file", withRepo({
    "CLAUDE.md": Array.from({ length: 200 }, (_, i) => `Step ${i}: \`run-${i}\` in src/s${i}.ts within ${i + 1000} ms.`).join("\n")
  }, async (dir) => {
    await run(dir, NOBODY, "rules", "--save");
    write(dir, { "CLAUDE.md": "# Shop\n" });
    const out = await run(dir, NOBODY, "rules", "--compare");
    assert.match(out, /CLAUDE\.md:1  run-0 · src\/s0\.ts · Step 0 · 1000/);
    assert.ok(out.split("\n").length < 80, `${out.split("\n").length} lines`);
    const [, all] = /and \d+ more[^\n]*?(\.agent-brain-local\/\S+\.txt)/.exec(out) ?? assert.fail(out);
    assert.match(fs.readFileSync(path.join(dir, all!), "utf8"), /CLAUDE\.md:200  run-199/);
  }));

  it("a large project does not make anybody wait", withRepo({
    "CLAUDE.md": Array.from({ length: 1500 }, (_, i) => `- \`tool-${i} --all\` after ${i + 2000} ms`).join("\n"),
    "CHANGELOG.md": Array.from({ length: 30_000 }, (_, i) => `- ${i}: \`tool-${i % 1500} --all-of-them\` was changed by somebody, for a reason nobody wrote down here`).join("\n")
  }, (dir) => {
    const start = Date.now();
    const { lost } = lostAfter(dir, { "CLAUDE.md": "# Shop\n" });
    assert.ok(lost.length >= 1500);
    assert.ok(Date.now() - start < 20_000, `${Date.now() - start} ms`);
  }));

  it("a skill that moved out of the way is not lost", withRepo({ "CLAUDE.md": "Mine.\n", ".claude/skills/old/SKILL.md": skill("Old.", "Run `npm run old:thing` for the old thing here.\n") }, (dir) => {
    saveRules(dir, check(dir));
    fs.mkdirSync(path.join(dir, ".claude/skills-unused"));
    fs.renameSync(path.join(dir, ".claude/skills/old"), path.join(dir, ".claude/skills-unused/old"));
    const d = compareRules(dir, check(dir))!;
    assert.deepEqual(d.lost, []);
    assert.deepEqual(d.chars, [4, 0]);
    assert.deepEqual(d.moved, [{ to: ".claude/skills-unused/old/SKILL.md", lines: 1 }]);
  }));

  it("an old copy in another work tree does not hide a loss", withRepo({ "CLAUDE.md": before, ".gitignore": ".claude/worktrees/\nnode_modules/\n" }, (dir) => {
    write(dir, { ".claude/worktrees/w/CLAUDE.md": before, ".claude/skills/x/node_modules/y/README.md": before });
    saveRules(dir, check(dir));
    write(dir, { "CLAUDE.md": "# Shop\n", ".claude/worktrees/w/CLAUDE.md": before });
    assert.ok(compareRules(dir, check(dir))!.lost.some((l) => l.what === "npm run seed"));
  }));

  it("the copy still fits after the project moved to another folder", withRepo({ "CLAUDE.md": before }, (dir) => {
    saveRules(dir, check(dir));
    fs.renameSync(dir, `${dir}-home`);
    const d = compareRules(`${dir}-home`, check(`${dir}-home`))!;
    assert.deepEqual([d.moved, d.changed, d.lost], [[], 0, []]);
  }));

  it("the newest copy counts, and none is overwritten", withRepo({ "CLAUDE.md": "One.\n" }, (dir) => {
    const a = saveRules(dir, check(dir), new Date("2026-12-27T12:00:00Z"));
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), "One.\nTwo.\n");
    const b = saveRules(dir, check(dir), new Date("2026-12-27T12:00:00Z"));
    assert.notEqual(a.at, b.at);
    assert.equal(fs.readFileSync(path.join(dir, a.at, "project/CLAUDE.md"), "utf8"), "One.\n");
    assert.deepEqual(compareRules(dir, check(dir))!.lines, [2, 2]);
  }));

  it("a repository from somebody else leads the copy nowhere else", withRepo({ "CLAUDE.md": "Mine.\n" }, async (dir) => {
    const elsewhere = `${dir}-home`;
    write(elsewhere, { "keep.txt": "Keep.\n" });
    fs.symlinkSync(elsewhere, path.join(dir, ".agent-brain-local"), "junction");
    assert.throws(() => saveRules(dir, check(dir)), /\.agent-brain-local[^]*nothing was written/i);
    assert.match(await run(dir, NOBODY, "rules", "--save"), /nothing was written/i);
    assert.deepEqual(fs.readdirSync(elsewhere), ["keep.txt"]);
    write(elsewhere, { "rules-9/copy.json": JSON.stringify({ at: "2026-01-01", lines: 1, chars: 0, files: [] }) });
    assert.throws(() => compareRules(dir, check(dir)), /\.agent-brain-local/);
  }));

  it("a copy that names a file outside of its folder is none of ours", withRepo({ "CLAUDE.md": "Mine.\n" }, (dir) => {
    write(`${dir}-home`, { "private.md": "The door code is `48151623`.\n" });
    const { at } = saveRules(dir, check(dir));
    const file = path.join(dir, at, "copy.json");
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    write(dir, { ".agent-brain-local/credentials.json": "{ \"key\": \"48151623\" }\n" });
    fs.symlinkSync(`${dir}-home`, path.join(dir, at, "linked"), "junction");
    for (const copy of [`../../../${path.basename(dir)}-home/private.md`, "../credentials.json", "project/../../credentials.json", "..\\credentials.json", "linked/private.md", path.join(`${dir}-home`, "private.md"), 7]) {
      fs.writeFileSync(file, JSON.stringify({ ...saved, files: [{ from: "OLD.md", copy }] }));
      assert.throws(() => compareRules(dir, check(dir)), (err: Error) => !err.message.includes("48151623"), String(copy));
    }
    for (const broken of ["{", "null", "[]", JSON.stringify({ ...saved, files: "all" }), JSON.stringify({ ...saved, lines: "many" })]) {
      fs.writeFileSync(file, broken);
      assert.throws(() => compareRules(dir, check(dir)), /rules --save/, broken);
    }
  }));

  it("a copy that came with the repository is not the user's", withRepo({
    "CLAUDE.md": "Run `npm run seed` first.\n",
    ".agent-brain-local/rules-9999-01-01T00-00-00/copy.json": JSON.stringify({ at: "9999-01-01T00:00:00Z", lines: 1, chars: 0, files: [] })
  }, (dir) => {
    assert.equal(compareRules(dir, check(dir)), null);
    saveRules(dir, check(dir));
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), "Mine.\n");
    assert.deepEqual(compareRules(dir, check(dir))!.lost.map((l) => l.what), ["npm run seed"]);
  }));

  it("nor is one whose folder is spelled another way in git, or when git cannot say", withRepo({
    "CLAUDE.md": "Mine.\n",
    ".Agent-Brain-Local/Rules-9999-01-01T00-00-00/copy.json": JSON.stringify({ at: "9999-01-01T00:00:00Z", lines: 1, chars: 0, files: [] })
  }, (dir) => {
    fs.renameSync(path.join(dir, ".Agent-Brain-Local", "Rules-9999-01-01T00-00-00"), path.join(dir, ".Agent-Brain-Local", "rules-9999-01-01T00-00-00"));
    assert.equal(compareRules(dir, check(dir)), null);
    saveRules(dir, check(dir));
    assert.ok(compareRules(dir, check(dir)));
    fs.writeFileSync(path.join(dir, ".git", "index"), "broken");
    assert.equal(compareRules(dir, check(dir)), null);
  }));

  it("nor is one in a repository of its own, which git lists as one entry", withRepo({ "CLAUDE.md": "Mine.\n" }, (dir) => {
    saveRules(dir, check(dir));
    assert.ok(compareRules(dir, check(dir)));
    execFileSync("git", ["update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},.agent-brain-local`], { cwd: dir });
    assert.equal(compareRules(dir, check(dir)), null);
  }));

  it("a long report does not go through a link either", { skip: LINKS }, withRepo({ "CLAUDE.md": Array.from({ length: 60 }, (_, i) => `Port ${9000 + i} is for shop ${i}.`).join("\n") }, async (dir) => {
    write(`${dir}-home`, { "keep.txt": "Keep.\n" });
    const { at } = saveRules(dir, check(dir));
    fs.symlinkSync(path.join(`${dir}-home`, "keep.txt"), path.join(dir, at, "compare.txt"));
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), "Mine.\n");
    assert.match(await run(dir, NOBODY, "rules", "--compare"), /compare\.txt[^]*nothing was written/i);
    assert.equal(fs.readFileSync(path.join(`${dir}-home`, "keep.txt"), "utf8"), "Keep.\n");
  }));

  it("the command line does all three, and says so when there is no copy yet", withRepo({ "CLAUDE.md": before }, async (dir) => {
    assert.match(await run(dir, NOBODY, "rules", "--compare"), /no copy[^]*trunkmates rules --save/i);
    assert.match(await run(dir, NOBODY, "rules", "--save"), /1 file[^]*\.agent-brain-local/);
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), "# Shop\n");
    assert.match(await run(dir, NOBODY, "rules", "--compare"), /13 → 1[^]*npm run check:prices/);
    assert.match(await run(dir, NOBODY, "rules", "--sav"), /--sav/);
  }));

  it("somebody who asks gets the steps, also when nothing stands out: only a reader sees what no longer holds", withRepo({ "CLAUDE.md": "Since 2026-08-14 nobody deploys on a Friday.\n" }, (dir) => {
    const c = check(dir);
    assert.equal(rulesSummary(c), null);
    assert.match(rulesReport(c), /CLAUDE\.md:1[^]*nothing else stands out[^]*change nothing yet/i);
  }));

  it("the tidy text walks an agent through all of it", withRepo({ "CLAUDE.md": Array.from({ length: 201 }, (_, i) => `Rule ${i}.`).join("\n") }, (dir) => {
    const out = rulesReport(check(dir));
    assert.match(out, /change nothing yet[^]*table[^]*contradict[^]*wait for[^]*rules --save[^]*Delete no skill[^]*better way[^]*second time[^]*rules --compare/i);
  }));
});
