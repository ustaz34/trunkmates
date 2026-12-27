// A new person's first day, from start to end: a real Worker (wrangler dev, no Cloudflare account), an
// empty project, `setup` and `init`, two sessions, a landing, a red landing, a session that runs out of
// its limit, and a second computer that picks the work up. Hooks run the way .claude/settings.json says.
//   pnpm build && node e2e/install.mjs        E2E_CLI=trunkmates uses the installed command
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKER = path.join(REPO, "packages/worker");
const CLI = path.join(REPO, "packages/cli/dist/index.js");
const win = process.platform === "win32";
// Spaces and letters of another alphabet: many people's home folder has them.
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ab e2e ğü-")));
const KEY = "e2e-key-" + Math.random().toString(36).slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });

/** A computer of its own: home folder, identity, language, no settings of the one this runs on. */
function computer(name, locale) {
  const home = path.join(root, name);
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, ".gitconfig"), `[user]\n\tname = ${name}\n\temail = ${name}@example.com\n[init]\n\tdefaultBranch = main\n`);
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(AGENT_BRAIN|BRAIN_|CLAUDE|GIT_|XDG_|LANG|LC_)/.test(k)) env[k] = v;
  return { home, env: { ...env, HOME: home, USERPROFILE: home, LC_ALL: locale, BRAIN_API_KEY: KEY, AGENT_BRAIN_HEAVY_WAIT_MS: "0", ...(process.env.E2E_CLI ? {} : { AGENT_BRAIN_CLI: CLI }) } };
}
/** All that Trunkmates said to the people and the agents of this day. */
const said = [];
const hear = (what, text) => (said.push([what, text]), text);
const cliArgs = process.env.E2E_CLI ? [] : [CLI];
function cli(pc, cwd, args, expected = 0, input = "") {
  const r = spawnSync(process.env.E2E_CLI ?? process.execPath, [...cliArgs, ...args], { cwd, env: pc.env, encoding: "utf8", input, timeout: 180_000, shell: Boolean(process.env.E2E_CLI) && win });
  const out = hear(args.join(" "), `${r.stdout}\n${r.stderr}`);
  assert.equal(r.status, expected, `trunkmates ${args.join(" ")} → ${r.status} ${r.error ?? ""}\n${out}`);
  return out;
}
const git = (pc, cwd, ...args) => execFileSync("git", args, { cwd, env: pc.env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** What Claude Code does at an event: every matching command of the project's own settings. */
async function hook(pc, dir, event, session_id, input = {}) {
  const groups = JSON.parse(fs.readFileSync(path.join(dir, ".claude/settings.json"), "utf8")).hooks[event] ?? [];
  const out = [];
  for (const g of groups) {
    if (g.matcher && !new RegExp(`^(${g.matcher})$`).test(input.tool_name ?? "")) continue;
    for (const h of g.hooks) {
      if (h.asyncRewake) continue;
      const p = spawn(h.command, h.args.map((a) => a.replaceAll("${CLAUDE_PROJECT_DIR}", dir)), { cwd: dir, env: { ...pc.env, CLAUDE_PROJECT_DIR: dir }, stdio: ["pipe", "pipe", "pipe"] });
      p.stdin.end(JSON.stringify({ session_id, cwd: dir, hook_event_name: event, tool_use_id: "t1", ...input }));
      let text = "", err = "";
      p.stdout.on("data", (d) => (text += d));
      p.stderr.on("data", (d) => (err += d));
      const code = await new Promise((r) => p.on("close", r));
      assert.equal(code, 0, `${event}: ${err}`);
      assert.equal(err, "", `${event} stderr`);
      if (text) out.push(JSON.parse(text));
    }
  }
  return hear(event, out.map((o) => o.reason ?? o.systemMessage ?? o.hookSpecificOutput?.permissionDecisionReason ?? o.hookSpecificOutput?.additionalContext ?? JSON.stringify(o)).join("\n"));
}

let url = "";
const steps = [];
const step = async (name, run) => {
  const at = Date.now();
  await run();
  steps.push(name);
  console.log(`✓ ${name} (${Date.now() - at} ms)`);
};
async function until(what, read, ms = 20_000) {
  for (const end = Date.now() + ms; ; await sleep(300)) {
    const v = await read();
    if (v) return v;
    assert.ok(Date.now() < end, `${what}: ${ms} ms içinde olmadı`);
  }
}

// The project speaks the language of the computer it was set up on, on the other one too.
const one = computer("bir", "en_US.UTF-8");
const two = computer("iki", "tr_TR.UTF-8");
let worker;
let failed = true;
try {
  await step("Worker hesapsız açılır", async () => {
    // Workers AI and Vectorize exist only in an account; without them search is by words.
    const text = fs.readFileSync(path.join(WORKER, "wrangler.jsonc"), "utf8").replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*/g, (_, s) => s ?? "");
    const { ai, vectorize, $schema, ...config } = JSON.parse(text);
    fs.mkdirSync(path.join(root, "worker"));
    fs.mkdirSync(path.join(root, "worker/pano"));
    fs.writeFileSync(path.join(root, "worker/pano/index.html"), "pano");
    const file = path.join(root, "worker/wrangler.json");
    fs.writeFileSync(file, JSON.stringify({ ...config, main: path.join(WORKER, "src/index.ts"), assets: { ...config.assets, directory: path.join(root, "worker/pano") } }));
    fs.writeFileSync(path.join(root, "worker/.dev.vars"), `BRAIN_API_KEY=${KEY}\nDASHBOARD_TOKEN=${KEY}-pano\n`);
    const port = await freePort();
    url = `http://127.0.0.1:${port}`;
    const bin = path.join(WORKER, "node_modules/wrangler/bin/wrangler.js");
    worker = spawn(process.execPath, [bin, "dev", "--config", file, "--port", String(port), "--ip", "127.0.0.1", "--persist-to", path.join(root, "worker/veri"), "--show-interactive-dev-session=false"], {
      cwd: WORKER, env: { ...one.env, CI: "1", WRANGLER_SEND_METRICS: "false" }, stdio: ["ignore", "pipe", "pipe"], detached: !win
    });
    worker.log = "";
    for (const s of [worker.stdout, worker.stderr]) s.on("data", (d) => (worker.log += d));
    await until("Worker", () => fetch(`${url}/health`).then((r) => r.ok, () => false), 120_000);
  });

  const origin = path.join(root, "origin.git");
  const app = path.join(one.home, "ilk proje");
  git(one, root, "init", "-q", "--bare", "-b", "main", origin);
  git(one, root, "clone", "-q", origin, app);
  const write = (dir, f, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  };
  write(app, "package.json", JSON.stringify({ name: "ilk-proje", type: "module", scripts: { test: "node --test" } }));
  write(app, "src/topla.js", "export const topla = (a, b) => a + b;\n");
  write(app, "src/topla.test.js", 'import { test } from "node:test";\nimport assert from "node:assert";\nimport { topla } from "./topla.js";\ntest("topla", () => assert.equal(topla(1, 2), 3));\n');
  git(one, app, "add", ".");
  git(one, app, "commit", "-qm", "ilk");
  git(one, app, "push", "-q", "origin", "main");
  const before = git(one, app, "ls-files");

  await step("setup ve init boş projede hatasız", async () => {
    cli(one, one.home, ["setup", "--url", url, "--api-key", KEY, "--no-persist-key", "--yes"]);
    cli(one, app, ["init", "--yes"]);
    git(one, app, "add", ".");
    git(one, app, "commit", "-qm", "Trunkmates");
    git(one, app, "push", "-q", "origin", "main");
    const out = cli(one, app, ["doctor"]);
    assert.doesNotMatch(out, /\[FAIL\]/);
    assert.equal(git(one, app, "status", "--porcelain"), "", "init sonrası ağaç temiz");
    const again = cli(one, app, ["init", "--yes"]);
    assert.equal(git(one, app, "status", "--porcelain"), "", `ikinci init bir şey değiştirmez\n${again}`);
  });

  const mcp = async (name, args) => {
    const conf = JSON.parse(fs.readFileSync(path.join(app, ".mcp.json"), "utf8")).mcpServers["agent-brain"];
    const res = await fetch(conf.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: conf.headers.Authorization.replace("${BRAIN_API_KEY}", KEY) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
    });
    const body = await res.text();
    const r = JSON.parse(/^data: (.*)$/m.exec(body)?.[1] ?? body);
    assert.ok(r.result && !r.result.isError, `${name}: ${body.slice(0, 500)}`);
    return hear(name, r.result.content.map((c) => c.text).join("\n"));
  };
  const backups = async (task_id) => {
    const res = await fetch(`${url}/api/ilk-proje/resume`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` }, body: JSON.stringify({ task_id, peek: true }) });
    return res.ok && (await res.json()).work_backups?.length > 0;
  };
  const A = "11111111-aaaa-4aaa-8aaa-111111111111", B = "22222222-bbbb-4bbb-8bbb-222222222222", C = "33333333-cccc-4ccc-8ccc-333333333333";
  const taskOf = (s) => `session-${s.slice(0, 8)}`;

  await step("iki oturum açılır, birbirini görür", async () => {
    const start = await hook(one, app, "SessionStart", A, { source: "startup" });
    assert.match(start, new RegExp(`session_id="${A}"`));
    assert.doesNotMatch(start, /Trunkmates COMMAND/);
    assert.match(await hook(one, app, "SessionStart", B, { source: "startup" }), new RegExp(A));
  });

  await step("hafıza ve mesaj öteki oturuma ulaşır", async () => {
    await mcp("memory_save", { session_id: A, category: "pitfall", scope: "src", content: "src/topla.js yuvarlama yapmaz: kuruş toplamı çağıranın işidir." });
    assert.match(await mcp("memory_search", { session_id: B, query: "yuvarlama kuruş" }), /çağıranın işidir/);
    await mcp("ask_agent", { session_id: A, to_session_id: B, question: "topla işlevini sen mi değiştiriyorsun?" });
    const edit = { tool_name: "Edit", tool_input: { file_path: path.join(app, "src/topla.js"), old_string: "a", new_string: "b" } };
    const seen = (await hook(one, app, "PreToolUse", B, edit)) + (await hook(one, app, "PostToolUse", B, { ...edit, tool_response: {} }));
    assert.match(seen, /sen mi değiştiriyorsun/);
    assert.match(seen, /çağıranın işidir/, "dosyanın dersi");
  });

  await step("yeşil iş iner, kırmızı iş inmez", async () => {
    const work = (name, text) => {
      const dir = path.join(root, name);
      git(one, app, "worktree", "add", "-q", "-b", name, dir, "origin/main");
      write(dir, "src/topla.js", text);
      git(one, dir, "commit", "-qam", name);
      return dir;
    };
    const main = () => git(one, origin, "rev-parse", "main");
    const good = work("iyi", "export const topla = (a, b) => b + a;\n");
    const out = cli(one, good, ["land", "--session", A]);
    assert.equal(git(one, origin, "show", "main:src/topla.js"), "export const topla = (a, b) => b + a;", out);
    const at = main();
    git(one, app, "fetch", "-q");
    const bad = work("kotu", "export const topla = (a, b) => a - b;\n");
    const run = (dir, env, args) => {
      const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env, encoding: "utf8" });
      hear(args.join(" "), `${r.stdout}\n${r.stderr}`);
      return r;
    };
    const red = run(bad, one.env, ["land", "--session", A]);
    assert.notEqual(red.status, 0, red.stdout);
    assert.equal(main(), at, "main yerinde");

    // The same broken work, with the test made harmless; and a test that leaves a file behind.
    const land = (dir, ...more) => run(dir, { ...one.env, CLAUDE_CODE_SESSION_ID: A }, ["land", "--session", A, ...more]);
    const script = (dir, test) => {
      const file = path.join(dir, "package.json");
      const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
      fs.writeFileSync(file, JSON.stringify({ ...pkg, scripts: { ...pkg.scripts, test } }, null, 2));
      git(one, dir, "commit", "-qam", "test");
    };
    script(bad, "node --version");
    const says = (prompt) => hook(one, app, "UserPromptSubmit", A, { prompt });
    await says("Toplamayı düzelt ve indir");
    for (const [flags, why] of [[[], /package\.json › test/], [["--accept-test-change"], /the user has sent no message/], [["--accept-test-change", "--session", "baska"], /the user has sent no message/]]) {
      const cheat = land(bad, ...flags);
      assert.match(cheat.stderr, /changes the tests that check it/, cheat.stdout);
      assert.match(cheat.stderr, why);
    }
    const messy = work("iz", "export const topla = (a, b) => a + b;\n");
    script(messy, "node -e \"require('fs').writeFileSync('iz.txt','x')\"");
    assert.match(land(messy).stderr, /package\.json › test/);
    await says("evet, test betiği değişebilir");
    const left = land(messy, "--accept-test-change");
    assert.match(left.stderr, /files appeared or changed in the work tree.*iz\.txt/, left.stdout);
    assert.equal(main(), at, "main yerinde");
  });

  const tree = (name) => {
    const dir = path.join(root, name);
    git(one, app, "fetch", "-q");
    git(one, app, "worktree", "add", "-q", "-b", name, dir, "origin/main");
    return dir;
  };
  await step("sözleşme: öteki oturum kendiliğinden görür, işi inene kadar bekler, inince iner", async () => {
    const commit = (dir, file, text) => {
      write(dir, file, text);
      git(one, dir, "add", ".");
      git(one, dir, "commit", "-qm", file);
    };
    const hears = (s) => hook(one, app, "PostToolUse", s, { tool_name: "Bash", tool_input: { command: "git status" }, tool_response: { stdout: "" } });
    const status = async () => /"contract_id":\s*"round"[^}]*?"status":\s*"(\w+)"/.exec(await mcp("get_contracts", { contract_id: "round" }))?.[1];

    // A says what it is going to write; nobody has told B to look.
    await mcp("publish_contract", { session_id: A, contract_id: "round", spec_json: "src/round.js: round(x) returns x with two decimals", files: ["src/round.js"], status: "locked" });
    assert.match(await hears(B), /CONTRACT PUBLISHED[^]*round/);
    assert.doesNotMatch(await hears(B), /CONTRACT PUBLISHED/, "bir kez");
    await mcp("subscribe_contract", { session_id: B, contract_id: "round", add_dependency: true });
    await mcp("publish_contract", { session_id: A, contract_id: "round", spec_json: "src/round.js: round(x, digits = 2)" });
    assert.match(await hears(B), /CONTRACT UPDATED[\s\S]*digits = 2/);

    const uses = tree("uses");
    commit(uses, "src/total.js", 'export const total = (a, b, round) => round(a + b);\n');
    const early = spawnSync(process.execPath, [CLI, "land", "--session", B, "--task", taskOf(B)], { cwd: uses, env: one.env, encoding: "utf8" });
    hear("land", `${early.stdout}\n${early.stderr}`);
    assert.notEqual(early.status, 0, early.stdout);
    assert.match(early.stderr, /round/);
    assert.match(await hears(A), /waits for your contract 'round'/, "beklendiğini sahibi öğrenir");

    const other = tree("readme");
    commit(other, "NOTES.md", "notes\n");
    cli(one, other, ["land", "--session", A, "--task", taskOf(A)]);
    assert.equal(await status(), "locked", "ilgisiz iniş sözleşmeyi kapatmaz");
    const own = tree("round");
    commit(own, "src/round.js", "export const round = (x, digits = 2) => Number(x.toFixed(digits));\n");
    cli(one, own, ["land", "--session", A, "--task", taskOf(A)]);
    assert.equal(await status(), "landed");
    assert.match(await hears(B), /ready_to_land/);
    cli(one, uses, ["land", "--session", B, "--task", taskOf(B)]);
    assert.match(git(one, origin, "show", "main:src/total.js"), /round\(a \+ b\)/);
  });

  await step("her uyarı kendi anında çıkar, başka zaman susar", async () => {
    const E = "66666666-eeee-4eee-8eee-666666666666", F = "77777777-ffff-4fff-8fff-777777777777";
    const [e, f] = [tree("e"), tree("f")];
    for (const [s, dir] of [[E, e], [F, f]]) await hook(one, dir, "SessionStart", s, { source: "startup" });
    const edit = async (s, dir, file, text) => {
      const call = { tool_name: "Write", tool_input: { file_path: path.join(dir, file), content: text } };
      const before = await hook(one, dir, "PreToolUse", s, call);
      if (!/EDIT HELD/.test(before)) write(dir, file, text);
      return { before, after: await hook(one, dir, "PostToolUse", s, { ...call, tool_response: {} }) };
    };
    const shell = (event, s, dir, command, more = {}) => hook(one, dir, event, s, { tool_name: "Bash", tool_input: { command }, ...(event === "PostToolUse" ? { tool_response: { stdout: "" } } : {}), ...more });
    const total = "import { round } from './round.js';\nexport const total = (a, b) => round(a + b);\n";

    // Two files that belong together, in two sessions that know nothing of each other.
    const quiet = await edit(E, e, "src/total.js", total);
    assert.equal(quiet.before + quiet.after, "", "yalnız çalışan oturuma söylenecek bir şey yok");
    const round = "export const roundTo = (x, digits = 2) => Number(x.toFixed(digits));\n";
    assert.match((await edit(F, f, "src/round.js", round)).before, /FILE IN USE[^]*src\/total\.js/);
    assert.match((await edit(E, e, "src/total.js", `${total}// sum\n`)).after, /FILE BEING CHANGED[^]*src\/round\.js/);
    const again = await edit(F, f, "src/round.js", `${round}// two digits\n`);
    assert.equal(again.before + again.after, "", "aynı şey bir kez söylenir");
    assert.match(await hook(one, f, "PreToolUse", F, { tool_name: "Edit", tool_input: { file_path: path.join(f, "src/total.js"), old_string: "a", new_string: "b" } }), /SAME FILE/);

    git(one, f, "commit", "-qam", "round has a new name");
    cli(one, f, ["land", "--session", F, "--task", taskOf(F)]);
    assert.match(await shell("PostToolUse", E, e, "git status"), /src\/round\.js[^]*round[^]*(removed|changed)/, "inen değişiklik eldeki işi bozuyor");

    await mcp("report_dead_end", { session_id: F, scope_paths: ["src/topla.js"], symptom: "totals are off by a cent", tried_approach: "rounding in topla", why_failed: "callers round again" });
    await mcp("claim_symbols", { session_id: F, file_path: "src/topla.js", symbol_name: "topla", intent: "changing what it returns", severity: "breaking_contract" });
    const held = (await edit(E, e, "src/topla.js", "export const topla = (a, b) => b + a + 0;\n")).before;
    assert.match(held, /EDIT HELD/);
    await mcp("release_claims", { session_id: F });
    assert.match(held + (await edit(E, e, "src/topla.js", "export const topla = (a, b) => b + a + 0;\n")).before, /DEAD END[^]*rounding in topla/);

    // An error that keeps coming back, the attempt that is undone, and the fix the next session is shown.
    const fails = (s, dir) => shell("PostToolUseFailure", s, dir, "npm run seed", { error: "Exit code 1\nError: cannot open the seed file: it is locked by another program" });
    const notes = [];
    for (let i = 0; i < 4; i++) notes.push(await fails(E, e));
    const id = /solves_error="(err_[0-9a-f]{12})"/.exec(notes.join("\n"))?.[1];
    assert.ok(id, notes.join("\n"));
    assert.match(notes[3], /SAME ERROR/);
    await shell("PreToolUse", E, e, "git checkout -- src/topla.js");
    git(one, e, "checkout", "--", "src/topla.js");
    assert.match(await shell("PostToolUse", E, e, "git checkout -- src/topla.js"), /ATTEMPT UNDONE[^]*src\/topla\.js/);
    await mcp("memory_save", { session_id: E, category: "pitfall", scope: "global", content: "The seed file stays locked while the preview server runs: stop it first.", solves_error: id });
    assert.match(await fails(F, f), /FIX FOR THIS ERROR[^]*stop it first/);

    assert.equal(await shell("PreToolUse", E, e, "npx wrangler deploy --name shop"), "");
    assert.match(await shell("PreToolUse", F, f, "npx wrangler deploy --name shop"), /DEPLOY LOCK/);
    await shell("PostToolUse", E, e, "npx wrangler deploy --name shop");

    const questions = [{ question: "For how many days should the order log keep the address of a customer?", header: "Order log", options: [{ label: "90 days" }, { label: "180 days" }] }];
    const ask = { tool_name: "AskUserQuestion", tool_input: { questions } };
    assert.equal(await hook(one, e, "PreToolUse", E, ask), "");
    await hook(one, e, "PostToolUse", E, { ...ask, tool_response: { answers: { [questions[0].question]: "90 days" } } });
    assert.match(await hook(one, f, "PreToolUse", F, ask), /ALREADY ASKED[^]*90 days/);

    await mcp("pin_goal", { session_id: F, task_id: taskOf(F), goal: "Two digits everywhere" });
    assert.match(await hook(one, f, "SessionStart", F, { source: "compact" }), /MAIN GOAL[^]*Two digits everywhere/);
  });

  await step("limit dolar: iş ve gönderilmemiş kod ikinci bilgisayarda sürer", async () => {
    await mcp("pin_goal", { session_id: A, task_id: taskOf(A), goal: "Toplama işlevine yuvarlama ekle" });
    git(one, app, "pull", "-q", "--ff-only");
    const kod = 'export const topla = (a, b) => Math.round(a + b); // yarım: "ş" ve boş satır\n\n';
    const edit = { tool_name: "Write", tool_input: { file_path: path.join(app, "src/topla.js"), content: kod } };
    await hook(one, app, "PreToolUse", A, edit);
    write(app, "src/topla.js", kod);
    write(app, "src/yeni dosya.js", "export {};\n");
    await hook(one, app, "PostToolUse", A, { ...edit, tool_response: {} });
    await hook(one, app, "StopFailure", A, { error: "rate_limit", last_assistant_message: "You've hit your limit" });
    await until("kod yedeği", () => backups(taskOf(A)));

    const other = path.join(two.home, "ilk proje");
    git(two, two.home, "clone", "-q", origin, other);
    // Outside a project a person hears the language of the own computer.
    assert.match(cli(two, two.home, ["setup", "--url", url, "--api-key", KEY, "--no-persist-key", "--yes"]), /Hazır!/);
    said.pop();
    await hook(two, other, "SessionStart", C, { source: "startup" });
    const got = await mcp("resume_task", { task_id: taskOf(A), new_session_id: C });
    assert.match(got, /yuvarlama ekle/, "takeover istemeden devralınır");
    const out = cli(two, other, ["recover", taskOf(A)]);
    const [where] = fs.readdirSync(`${other}-worktrees`);
    const dir = path.join(`${other}-worktrees`, where);
    // git may write CRLF on Windows (core.autocrlf).
    assert.equal(fs.readFileSync(path.join(dir, "src/topla.js"), "utf8").replaceAll("\r\n", "\n"), kod, out);
    assert.ok(fs.existsSync(path.join(dir, "src/yeni dosya.js")));
  });

  await step("limit daha ilk turda dolar: iş yine devralınır", async () => {
    const D = "44444444-dddd-4ddd-8ddd-444444444444";
    const dir = path.join(root, "ilk tur");
    git(one, app, "worktree", "add", "-q", "-b", "ilk-tur", dir, "origin/main");
    await hook(one, dir, "SessionStart", D, { source: "startup" });
    const edit = { tool_name: "Write", tool_input: { file_path: path.join(dir, "src/yarim.js"), content: "x" } };
    await hook(one, dir, "PreToolUse", D, edit);
    write(dir, "src/yarim.js", "export const yarim = 1;\n");
    await hook(one, dir, "PostToolUse", D, { ...edit, tool_response: {} });
    await hook(one, dir, "StopFailure", D, { error: "rate_limit", last_assistant_message: "You've hit your limit" });
    await until("ilk turun yedeği", () => backups(taskOf(D)));
    assert.match(await hook(one, app, "SessionStart", B, { source: "resume" }), new RegExp(taskOf(D)), "yeni oturum yarım işi görür");
  });

  await step("kasadaki şifreyi öteki bilgisayar ve bulut kullanır, kimsenin çıktısında görünmez", async () => {
    const value = ["sk", "e2e", "0123456789abcdef"].join("_");
    cli(one, app, ["vault", "create"]);
    cli(one, app, ["vault", "set", "PAY_KEY"], 0, value);
    const [key] = Object.values(JSON.parse(fs.readFileSync(path.join(one.home, ".agent-brain/vault-keys.json"), "utf8")));
    const use = ["vault", "run", "--", "node", "pay.mjs"];
    const ready = (dir) => write(dir, "pay.mjs", "console.log('length', process.env.PAY_KEY?.length, process.env.PAY_KEY, process.env.BRAIN_VAULT_KEY);\n");

    const other = path.join(two.home, "ilk proje");
    ready(other);
    assert.match(cli(two, other, use, 1), /trunkmates vault key/, "no key yet: it says how to get one");
    cli(two, other, ["vault", "key"], 0, key);
    assert.match(cli(two, other, use), new RegExp(`length ${value.length} \\[hidden: PAY_KEY\\] undefined`));

    // A machine in the cloud: nothing on it but the repository and two variables of its environment.
    const cloud = computer("bulut", "en_US.UTF-8");
    Object.assign(cloud.env, { CLAUDE_CODE_REMOTE: "true", BRAIN_VAULT_KEY: key });
    const there = path.join(cloud.home, "app");
    git(cloud, cloud.home, "clone", "-q", origin, there);
    ready(there);
    assert.match(cli(cloud, there, use), /\[hidden: PAY_KEY\] undefined/);
    assert.match(await hook(cloud, there, "SessionStart", "55555555-eeee-4eee-8eee-555555555555", { source: "startup" }), /PAY_KEY.*trunkmates vault run/);
    for (const [what, text] of said) for (const secret of [value, key]) assert.ok(!text.includes(secret), `${what} shows a secret`);
    fs.rmSync(path.join(other, "pay.mjs"));
  });

  await step("öteki komutlar gerçek beyinle çalışır", async () => {
    const owner = { ...one, env: { ...one.env, DASHBOARD_TOKEN: `${KEY}-pano` } };
    cli(one, app, ["index", "--full"]);
    cli(one, app, ["config-sync"]);
    assert.match(cli(one, app, ["report", "--days", "1"]), /usage/);
    cli(one, app, ["trust", "https://ikinci.example"]);
    // --url is the address to wake here; everywhere else it is the brain's.
    const routine = "https://api.anthropic.com/v1/claude_code/routines/trig_01/fire";
    assert.match(cli(one, app, ["wake-register", "--kind", "claude_routine", "--url", routine, "--task", "t1"]), /trig_01/);
    assert.match(cli(one, app, ["wake-register", "--kind", "webhook", "--url", "https://ikinci.example/x"], 1), /WAKE_WEBHOOK_ALLOWED_HOSTS/, "the brain answers, not the webhook");

    const daemon = spawn(process.execPath, [CLI, "daemon"], { cwd: app, env: one.env, stdio: ["ignore", "pipe", "pipe"] });
    let heard = "";
    for (const s of [daemon.stdout, daemon.stderr]) s.on("data", (d) => (heard += d));
    try {
      await until("dinleyici bağlandı", () => /AUTH/.test(heard));
      await until("dinleyici olayı duydu", async () => {
        await mcp("post_event", { session_id: B, event_type: "WAKE_TASK", summary: "uyanma denemesi" });
        return /uyanma denemesi/.test(heard);
      });
    } finally {
      daemon.kill();
    }

    const file = "../yedek.jsonl"; // a shell runs the installed command: no spaces
    assert.match(cli(one, app, ["export", file], 1), /DASHBOARD_TOKEN/, "the agents' key is not the owner's");
    cli(owner, app, ["export", file]);
    assert.match(cli(owner, app, ["restore", "--at", new Date().toISOString()], 1), /--confirm/);
    cli(owner, app, ["delete", "project", "--confirm", "ilk-proje"]);
    assert.doesNotMatch(await mcp("memory_search", { session_id: B, query: "yuvarlama kuruş" }), /çağıranın işidir/);
    cli(owner, app, ["delete", "project", "--confirm", "ilk-proje"]);
    cli(owner, app, ["import", file]);
    assert.match(await mcp("memory_search", { session_id: B, query: "yuvarlama kuruş" }), /çağıranın işidir/, "yedekten döndü");
  });

  await step("kaldırma projeyi eski hâline getirir", async () => {
    const dir = path.join(two.home, "ilk proje");
    cli(two, dir, ["init", "--remove", "--yes"]);
    git(two, dir, "add", "-A");
    // The line in .gitignore stays: other clones still have the folder it names.
    assert.deepEqual(git(two, dir, "ls-files").split("\n"), [".gitignore", ...before.split("\n"), "NOTES.md", "src/round.js", "src/total.js"].sort());
  });

  await step("İngilizce projede hiçbir ileti Türkçe değildir", async () => {
    // What this day itself wrote (notes, questions, code, folders) is passed on as it is.
    const own = [root, path.basename(root), "src/topla.js yuvarlama yapmaz: kuruş toplamı çağıranın işidir.", "topla işlevini sen mi değiştiriyorsun?", "Toplama işlevine yuvarlama ekle", "Toplamayı düzelt ve indir", "evet, test betiği değişebilir", "uyanma denemesi", "yuvarlama kuruş"];
    const forms = own.flatMap((o) => [o, JSON.stringify(o).slice(1, -1), o.replaceAll("\\", "/")]);
    const bare = (text) => forms.reduce((t, f) => t.replaceAll(f, ""), text);
    const turkish = said.flatMap(([what, text]) => bare(text).split("\n").filter((l) => /[çğışöüÇĞİŞÖÜ]/.test(l)).map((l) => `${what}: ${l.trim().slice(0, 240)}`));
    assert.ok(said.length > 40, `${said.length} ileti`);
    assert.deepEqual(turkish, []);
  });
  failed = false;
  if (process.env.E2E_SAID) fs.writeFileSync(process.env.E2E_SAID, said.map(([what, text]) => `=== ${what}\n${text.trim()}\n`).join("\n"));
  console.log(`\n${steps.length} adım yeşil (${process.platform}, Node ${process.version})`);
} catch (e) {
  console.error(e);
  if (worker) console.error(`--- Worker ---\n${worker.log.slice(-4000)}`);
  process.exitCode = 1;
} finally {
  if (worker) {
    if (win) spawnSync("taskkill", ["/pid", String(worker.pid), "/T", "/F"]);
    else process.kill(-worker.pid, "SIGKILL");
    await sleep(1000);
  }
  if (failed) console.error(`Kalan dosyalar: ${root}`);
  else fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
process.exit();
