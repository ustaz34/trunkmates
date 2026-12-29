import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { captureHandoffPatch, fetchRebaseAndPushMain, rebaseOrAbort, stageWorkingChanges } from "./git.js";

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.js");
// Submodules of these tests are folders on this computer, which git does not follow by itself.
const quiet = { GIT_CONFIG_COUNT: "3", GIT_CONFIG_KEY_0: "protocol.file.allow", GIT_CONFIG_VALUE_0: "always", GIT_CONFIG_KEY_1: "user.name", GIT_CONFIG_VALUE_1: "T", GIT_CONFIG_KEY_2: "user.email", GIT_CONFIG_VALUE_2: "t@example.com" };

interface World {
  root: string;
  work: string;
  /** Another clone of the same origin. */
  other: string;
  sent: Array<{ sub: string; body: Record<string, any> }>;
  git: (dir: string, ...args: string[]) => string;
  commit: (dir: string, file: string, text: string, message?: string) => string;
  land: (...args: string[]) => Promise<{ status: number | null; out: string }>;
  landIn: (dir: string, ...args: string[]) => Promise<{ status: number | null; out: string }>;
  /** Any other command, in `work`. */
  run: (...args: string[]) => Promise<{ status: number | null; out: string }>;
  onMain: (file: string) => string | null;
}
type Answer = (sub: string, method: string, body: Record<string, any>) => { status?: number; body: unknown } | undefined;

async function world(run: (w: World) => Promise<void>, answer: Answer = () => undefined, testCommand = "node -e 0"): Promise<void> {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ab-care-")));
  const sent: World["sent"] = [];
  const server = http.createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += String(c)));
    req.on("end", () => {
      const sub = (req.url ?? "").replace(/^\/api\/[^/]+\//, "");
      const body = data ? (JSON.parse(data) as Record<string, any>) : {};
      sent.push({ sub, body });
      const usual: Record<string, unknown> = {
        "landing/acquire": { queue_id: "q1", status: "token_granted", lane_id: "core", effective_lock_key: "core", token_expires_at: Date.now() + 60_000, reverify_required: false, latest_main_sha: null },
        "landing/check": { ok: true, reverify_required: false },
        "landing/renew": { ok: true, expires_at: Date.now() + 60_000 },
        "landing/abort": { ok: true },
        "landing/complete": { entry: { id: "q1", status: "landed" }, promoted_next: null },
        config: { ok: true }
      };
      const r = answer(sub, req.method ?? "", body) ?? (usual[sub] ? { body: usual[sub] } : { status: 404, body: { ok: false, error: `Unknown API route: ${sub}` } });
      res.writeHead(r.status ?? 200, { "Content-Type": "application/json" }).end(JSON.stringify(r.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const env = { ...process.env, ...quiet, HOME: root, USERPROFILE: root, BRAIN_API_KEY: "k", AGENT_BRAIN_URL: url, AGENT_BRAIN_SESSION_ID: "", CLAUDE_CODE_SESSION_ID: "" };
  const git = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const [origin, work, other] = ["origin.git", "work", "other"].map((n) => path.join(root, n)) as [string, string, string];
  const commit = (dir: string, file: string, text: string, message = file) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", message);
    return git(dir, "rev-parse", "HEAD");
  };
  const cli = (dir: string, args: string[]) =>
    new Promise<{ status: number | null; out: string }>((resolve, reject) => {
      const p = spawn(process.execPath, [CLI, ...args], { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      p.stdout.on("data", (c) => (out += String(c)));
      p.stderr.on("data", (c) => (out += String(c)));
      p.on("error", reject);
      p.on("close", (status) => resolve({ status, out }));
    });
  const landIn: World["landIn"] = (dir, ...args) => cli(dir, ["land", "--session", "s", ...args]);
  try {
    git(root, "init", "-q", "--bare", "-b", "main", origin);
    git(root, "clone", "-q", origin, other);
    git(other, "checkout", "-q", "-B", "main");
    fs.writeFileSync(path.join(other, ".gitignore"), ".agent-brain-local/\n");
    commit(other, ".agent-brain.json", JSON.stringify({ projectId: "demo", workerUrl: url, lanes: [{ id: "core", paths: ["**"], testCommand, mode: "serial" }] }), "base");
    git(other, "push", "-q", "-u", "origin", "main");
    git(root, "clone", "-q", origin, work);
    await run({
      root,
      work,
      other,
      sent,
      git,
      commit,
      landIn,
      run: (...args) => cli(work, args),
      land: (...args) => landIn(work, ...args),
      onMain: (file) => {
        try {
          return git(origin, "show", `main:${file}`);
        } catch {
          return null;
        }
      }
    });
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
const pendingFile = (w: World) => path.join(w.work, ".git", "agent-brain-pushed.json");

describe("land says what an agent needs to know", { concurrency: 5 }, () => {
  it("the task of the landing is the one the brain found for the session", () =>
    world(async (w) => {
      w.commit(w.work, "a.txt", "1");
      const r = await w.land();
      assert.equal(r.status, 0, r.out);
      assert.match(r.out, /BAŞARILI![^\n]*görev=session-s/);
      assert.doesNotMatch(r.out, /görev kimliği yok|bağlanmayacak/);
    }, (sub) => (sub === "landing/complete" ? { body: { entry: { id: "q1", status: "landed", task_id: "session-s" }, promoted_next: null } } : undefined)));

  it("a work tree of this repository inside it, as Claude Code makes for a subagent, is nobody's change here", () =>
    world(async (w) => {
      const agent = path.join(w.work, ".claude", "worktrees", "agent-1");
      w.git(w.work, "worktree", "add", "-q", "-b", "agent-1", agent);
      fs.writeFileSync(path.join(agent, "half.txt"), "1");
      fs.writeFileSync(path.join(w.work, "a.txt"), "1");
      w.git(w.work, "add", "a.txt");
      w.git(w.work, "commit", "-qm", "a");
      const r = await w.land();
      assert.equal(r.status, 0, r.out);
      assert.equal(w.onMain("a.txt"), "1");
      assert.deepEqual(w.sent.find((s) => s.sub === "landing/acquire")?.body.changed_files, ["a.txt"]);
      // Nor does it travel with a handoff or a backup: there it would be a submodule without an address.
      fs.writeFileSync(path.join(w.work, "b.txt"), "1");
      const patch = captureHandoffPatch(w.git(w.work, "rev-parse", "HEAD"), w.work);
      assert.deepEqual([patch.files, patch.skipped], [["b.txt"], []]);
      assert.deepEqual(stageWorkingChanges(w.work), ["b.txt"]);
      // Another repository in here is still something to decide about.
      w.git(w.work, "commit", "-qm", "b");
      w.git(w.root, "clone", "-q", w.other, path.join(w.work, "vendor"));
      const again = await w.land();
      assert.equal(again.status, 1, again.out);
      assert.match(again.out, /vendor/);
    }));

  it("unfinished files in the folder: whose they may be, and how to land without them", () =>
    world(async (w) => {
      w.commit(w.work, "a.txt", "1");
      fs.writeFileSync(path.join(w.work, "half.txt"), "1");
      const r = await w.land();
      assert.equal(r.status, 1, r.out);
      const way = /half\.txt[^]*başka bir oturum[^]*(git worktree add --detach "([^"]+)" HEAD)/.exec(r.out);
      assert.ok(way, r.out);
      w.git(w.work, "worktree", "add", "-q", "--detach", way[2]!, "HEAD");
      assert.match(r.out, /inmemesi gereken commit[^]*git cherry-pick/);
      const there = await w.landIn(way[2]!);
      assert.equal(there.status, 0, there.out);
      assert.deepEqual([w.onMain("a.txt"), w.onMain("half.txt")], ["1", null]);
    }));

  it("a repository without a remote: says so, instead of nothing to land", () =>
    world(async (w) => {
      w.commit(w.work, "a.txt", "1");
      w.git(w.work, "remote", "remove", "origin");
      const r = await w.land();
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, /git remote add origin/);
    }));

  it("a test command that stays to wait for changes is stopped, and it says what to change", () =>
    world(async (w) => {
      w.commit(w.work, "a.txt", "1");
      const t = Date.now();
      const r = await w.land();
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, /izleme kipi[^]*\.agent-brain\.json/);
      assert.equal(w.onMain("a.txt"), null);
      assert.ok(Date.now() - t < 60_000);
    }, undefined, `node -e "console.log('Waiting for file changes...');setInterval(()=>{},1000)"`));

  it("a brain that refuses the key, or does not answer: nothing is lost, and nobody pushes by hand", () =>
    world(async (w) => {
      w.commit(w.work, "a.txt", "1");
      for (const [args, why] of [[[], /anahtarı kabul etmedi \(401\)[^]*BRAIN_API_KEY[^]*trunkmates doctor/], [["--url", "http://127.0.0.1:1"], /Beyne ulaşılamadı/]] as const) {
        const r = await w.land(...args);
        assert.equal(r.status, 1, r.out);
        assert.match(r.out, why);
        assert.match(r.out, /Hiçbir şey push edilmedi[^]*yeniden 'trunkmates land'[^]*elle push yapma/);
      }
      assert.equal(w.onMain("a.txt"), null);
    }, () => ({ status: 401, body: { ok: false, error: "Unauthorized" } })));

  it("an answer that is missing after the push does not say that nothing was pushed", () =>
    world(async (w) => {
      w.commit(w.work, "a.txt", "1");
      const r = await w.land();
      assert.equal(w.onMain("a.txt"), "1");
      assert.doesNotMatch(r.out, /Hiçbir şey push edilmedi/);
    }, (sub) => (/^(landing|config)/.test(sub) ? undefined : { status: 401, body: { ok: false, error: "Unauthorized" } })));

  it("nor does the next command, while the brain is still away", () =>
    world(async (w) => {
      w.commit(w.work, "a.txt", "1");
      await w.land();
      assert.equal(w.onMain("a.txt"), "1");
      const again = await w.land("--url", "http://127.0.0.1:1");
      assert.equal(again.status, 1, again.out);
      assert.doesNotMatch(again.out, /Hiçbir şey push edilmedi/);
      assert.match(again.out, /zaten ana dalda[^]*yeniden 'trunkmates land'/);
      // Work on top of it has not gone out.
      w.commit(w.work, "b.txt", "1");
      assert.match((await w.land("--url", "http://127.0.0.1:1")).out, /Hiçbir şey push edilmedi/);
    }, (sub) => (sub === "landing/complete" ? { status: 503, body: { ok: false, error: "down" } } : undefined)));

  it("a main branch that takes no direct push: the commands for a pull request", () =>
    world(async (w) => {
      const refuse = path.join(w.root, "origin.git", "hooks", "pre-receive");
      fs.writeFileSync(refuse, "#!/bin/sh\nwhile read a b ref; do [ \"$ref\" = refs/heads/main ] && echo 'error: GH006: Protected branch update failed' >&2 && exit 1; done; exit 0\n", { mode: 0o755 });
      w.commit(w.work, "a.txt", "1");
      const sha = w.git(w.work, "rev-parse", "HEAD").slice(0, 8);
      const onMain = await w.land();
      assert.equal(onMain.status, 1, onMain.out);
      assert.ok(onMain.out.includes(`git push origin HEAD:refs/heads/work/${sha}`), onMain.out);
      // A name that would go on as a command in the shell it is pasted into.
      w.git(w.work, "checkout", "-q", "-b", "x;echo$IFS`id`");
      const odd = (await w.land()).out;
      assert.ok(odd.includes(`git push origin HEAD:refs/heads/work/${sha}`), odd);
      assert.doesNotMatch(odd, /--head x;/);
      w.git(w.work, "checkout", "-q", "-b", "quote");
      const r = await w.land();
      const push = /git push origin HEAD:refs\/heads\/quote/.exec(r.out);
      assert.ok(push, r.out);
      assert.match(r.out, /gh pr create --base main --head quote --fill/);
      w.git(w.work, ...push[0].split(" ").slice(1));
      // Main goes on; the landing rebases the branch that is on origin already.
      const hooks = path.join(w.root, "origin.git", "hooks");
      fs.renameSync(refuse, path.join(hooks, "off"));
      w.git(w.other, "pull", "-q");
      w.commit(w.other, "c.txt", "1");
      w.git(w.other, "push", "-q", "origin", "main");
      fs.renameSync(path.join(hooks, "off"), refuse);
      const later = /git push (.*) origin HEAD:refs\/heads\/quote/.exec((await w.land()).out);
      assert.ok(later);
      w.git(w.work, ...later[0].split(" ").slice(1));
      assert.equal(w.git(path.join(w.root, "origin.git"), "rev-parse", "quote"), w.git(w.work, "rev-parse", "HEAD"));
    }));
});

describe("land looks after what it finds", { concurrency: 5 }, () => {
  it("a rebase the user is in the middle of stays as it is", () =>
    world(async (w) => {
      w.commit(w.work, "a.txt", "1");
      w.commit(w.work, "b.txt", "1");
      execFileSync("git", ["rebase", "-q", "-i", "HEAD~2"], { cwd: w.work, env: { ...process.env, ...quiet, GIT_SEQUENCE_EDITOR: "sed -i.bak 1s/pick/edit/" }, stdio: "ignore" });
      fs.writeFileSync(path.join(w.work, "a.txt"), "düzeltildi");
      w.git(w.work, "commit", "-q", "-a", "--amend", "--no-edit");
      const head = w.git(w.work, "rev-parse", "HEAD");
      const r = await w.land();
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, /yarım kalmış bir rebase/);
      // Begun while the landing was already on its way.
      await assert.rejects(rebaseOrAbort("origin/main", w.work), /yarım kalmış bir rebase/);
      assert.ok(fs.existsSync(path.join(w.work, ".git", "rebase-merge")));
      assert.equal(w.git(w.work, "rev-parse", "HEAD"), head);
    }));

  it("what is not a conflict is not called one", () =>
    world(async (w) => {
      w.commit(w.other, "c.txt", "1");
      w.git(w.other, "push", "-q");
      const head = w.commit(w.work, "a.txt", "1");
      w.git(w.work, "config", "commit.gpgsign", "true");
      w.git(w.work, "config", "gpg.program", "yok-boyle-bir-program");
      const r = await w.land();
      assert.equal(r.status, 1, r.out);
      assert.doesNotMatch(r.out, /çakış/);
      assert.match(r.out, /rebase yapılamadı[^]*yok-boyle-bir-program/);
      assert.equal(w.git(w.work, "rev-parse", "HEAD"), head);
    }));

  it("a file whose own test no lane runs is named, by the doctor too", () =>
    world(async (w) => {
      const file = path.join(w.other, ".agent-brain.json");
      const config = JSON.parse(fs.readFileSync(file, "utf8")) as { lanes: Array<{ paths: string[] }> };
      config.lanes[0]!.paths = ["*.txt"];
      w.commit(w.other, ".agent-brain.json", JSON.stringify(config));
      w.commit(w.other, "services/api/go.mod", "module x");
      w.git(w.other, "push", "-q");
      w.git(w.work, "pull", "-q");
      w.commit(w.work, "a.txt", "1");
      assert.doesNotMatch((await w.land()).out, /redetect-lanes/);
      w.commit(w.work, "services/api/main.go", "package main");
      const r = await w.land();
      assert.equal(r.status, 0, r.out);
      const said = /services\/api\/main\.go[^]*cd services\/api && go vet[^]*init --redetect-lanes/;
      assert.match(r.out, said);
      assert.match((await w.run("doctor")).out, /cd services\/api && go vet[^]*init --redetect-lanes/);
    }));

  it("a submodule others moved on is not taken back", () =>
    world(async (w) => {
      const lib = path.join(w.root, "lib");
      w.git(w.root, "init", "-q", "-b", "main", lib);
      const v1 = w.commit(lib, "x.txt", "1");
      w.git(w.other, "submodule", "add", "-q", lib, "libs/lib");
      w.git(w.other, "commit", "-qm", "lib v1");
      w.git(w.other, "push", "-q");
      w.git(w.work, "pull", "-q");
      w.git(w.work, "submodule", "update", "-q", "--init");
      const v2 = w.commit(lib, "x.txt", "2");
      w.git(path.join(w.other, "libs/lib"), "pull", "-q", "origin", "main");
      w.git(w.other, "commit", "-qam", "lib v2");
      w.git(w.other, "push", "-q");
      w.commit(w.work, "a.txt", "1");
      const r = await w.land();
      assert.equal(r.status, 0, r.out);
      w.git(w.other, "fetch", "-q");
      assert.equal(w.git(w.other, "ls-tree", "origin/main", "libs/lib").split(/\s+/)[2], v2);
      assert.equal(w.git(path.join(w.work, "libs/lib"), "rev-parse", "HEAD"), v2);
      // The copy somebody left behind: to commit it would take the update back.
      w.git(path.join(w.work, "libs/lib"), "checkout", "-q", v1);
      fs.writeFileSync(path.join(w.work, "b.txt"), "1");
      w.git(w.work, "add", "b.txt");
      w.git(w.work, "commit", "-qm", "b");
      const again = await w.land();
      assert.equal(again.status, 1, again.out);
      assert.match(again.out, /git submodule update --init libs\/lib/);
    }));

  it("a main branch whose name would go on as a command is refused before anything runs, and the doctor says so", () =>
    world(async (w) => {
      const lanes = path.join(w.work, ".agent-brain.json");
      fs.writeFileSync(lanes, JSON.stringify({ ...JSON.parse(fs.readFileSync(lanes, "utf8")), defaultBranch: "x;id" }));
      w.git(w.work, "push", "-q", "origin", "HEAD:refs/heads/x;id");
      w.git(w.work, "fetch", "-q");
      w.commit(w.work, "a.txt", "1");
      const r = await w.land();
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, /kabuk için anlamı olan bir işaret var: 'x;id'/);
      assert.doesNotMatch(r.out, /git (push|rebase|checkout) /);
      assert.match((await w.run("doctor")).out, /kabuk için anlamı olan/);
    }));

  it("a remote with another name is said, not taken for nothing to do", () =>
    world(async (w) => {
      w.git(w.work, "remote", "rename", "origin", "upstream");
      w.commit(w.work, "a.txt", "1");
      const r = await w.land();
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, /git remote rename upstream origin/);
    }));

  it("somebody who pushes while the push hook runs only costs another try", () =>
    world(async (w) => {
      w.commit(w.work, "a.txt", "1");
      w.commit(w.other, "c.txt", "1");
      const slashes = (p: string) => p.replace(/\\/g, "/");
      const once = slashes(path.join(w.root, "once"));
      fs.writeFileSync(path.join(w.work, ".git", "hooks", "pre-push"), `#!/bin/sh\n[ -e "${once}" ] && exit 0\ntouch "${once}"\nunset GIT_DIR\ncd "${slashes(w.other)}" && git push -q origin main\n`, { mode: 0o755 });
      const r = await w.land();
      assert.equal(r.status, 0, r.out);
      assert.match(r.out, /Yeniden doğrulama gerekiyor/);
      assert.deepEqual([w.onMain("a.txt"), w.onMain("c.txt")], ["1", "1"]);
    }));

  it("a record the brain will never take does not close the way for good", () =>
    world(
      async (w) => {
        fs.writeFileSync(pendingFile(w), JSON.stringify([{ queue_id: "eski", session_id: "s", landed_sha: w.git(w.work, "rev-parse", "HEAD"), pushed_at: Date.now() }]));
        w.commit(w.work, "a.txt", "1");
        const r = await w.land();
        assert.equal(r.status, 0, r.out);
        assert.match(r.out, /Uyarı: .*kayd/);
        assert.ok(!fs.existsSync(pendingFile(w)));
      },
      (sub, _, body) => (sub === "landing/complete" && body.queue_id === "eski" ? { status: 400, body: { ok: false, error: "İniş kuyruğu kaydı bulunamadı" } } : undefined)
    ));

  it("a push that never happened is not recorded once later work carries its commit", () =>
    world(async (w) => {
      const never = w.commit(w.work, "a.txt", "1");
      fs.writeFileSync(pendingFile(w), JSON.stringify([{ queue_id: "ölen", session_id: "s", landed_sha: never, pushed_at: Date.now() }]));
      w.commit(w.work, "b.txt", "1");
      assert.equal((await w.land()).status, 0);
      w.commit(w.work, "c.txt", "1");
      assert.equal((await w.land()).status, 0);
      assert.deepEqual(w.sent.filter((s) => s.sub === "landing/complete").map((s) => s.body.queue_id), ["q1", "q1"]);
    }));

  it("one bad answer to the first request is not the end", () => {
    let n = 0;
    return world(
      async (w) => {
        w.commit(w.work, "a.txt", "1");
        const r = await w.land();
        assert.equal(r.status, 0, r.out);
        assert.equal(n, 2);
      },
      (sub, method) => (sub === "config" && method === "PUT" && n++ === 0 ? { status: 500, body: { ok: false, error: "x" } } : undefined)
    );
  });

  it("what was taken off main on purpose does not come back unasked", () =>
    world(async (w) => {
      w.commit(w.work, "sizinti.txt", "gizli");
      w.git(w.work, "push", "-q");
      w.git(w.work, "checkout", "-q", "-b", "is");
      w.commit(w.work, "a.txt", "1");
      w.git(w.other, "commit", "-q", "--allow-empty", "-m", "temiz");
      w.git(w.other, "push", "-q", "--force");
      const r = await w.land();
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, /main'den çıkarılmış[^]*sizinti\.txt/);
      assert.equal(w.onMain("sizinti.txt"), null);
      // Taken off while the tests ran: the last look is right before the push.
      await assert.rejects(fetchRebaseAndPushMain("main", w.work), /main'den çıkarılmış/);
      const wanted = await w.land("--override-reason", "bilerek geri geliyor");
      assert.equal(wanted.status, 0, wanted.out);
      assert.equal(w.onMain("sizinti.txt"), "gizli");
    }));

  it("a test that fails because nothing is installed here says that", () =>
    world(async (w) => {
      w.commit(w.work, "package.json", JSON.stringify({ devDependencies: { vitest: "3" } }));
      fs.writeFileSync(path.join(w.work, "pnpm-lock.yaml"), "");
      w.git(w.work, "add", "-A");
      w.git(w.work, "commit", "-qm", "lock");
      const r = await w.land();
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, /kurulu değil[^\n]*pnpm install/);
      fs.mkdirSync(path.join(w.work, "node_modules"));
      fs.writeFileSync(path.join(w.work, ".git", "info", "exclude"), "node_modules\n");
      assert.doesNotMatch((await w.land()).out, /kurulu değil/);
    }, undefined, "node -e process.exit(1)"));

  it("a red test on a branch that is behind names the way out", () =>
    world(
      async (w) => {
        const red = w.commit(w.work, "a.txt", "1");
        assert.doesNotMatch((await w.land()).out, /gerisinde/, "main holds nothing new");
        w.commit(w.other, "onarim.txt", "1");
        w.git(w.other, "push", "-q");
        const r = await w.land();
        assert.equal(r.status, 1, r.out);
        assert.match(r.out, /1 commit gerisinde[^]*git rebase origin\/main/);
        assert.equal(w.git(w.work, "rev-parse", "HEAD"), red);
        w.git(w.work, "rebase", "-q", "origin/main");
        assert.equal((await w.land()).status, 0);
      },
      undefined,
      `node -e "process.exit(require('fs').existsSync('onarim.txt') ? 0 : 1)"`
    ));

  it("work that was handed over half done lands only when its task is named or taken up; the branch left behind is named", () => {
    let status = "paused";
    return world(
      async (w) => {
        w.git(w.work, "checkout", "-q", "-b", "wip/t1");
        w.commit(w.work, "yarim.txt", "1", "wip(t1): handoff snapshot");
        w.commit(w.work, "baska.txt", "1");
        const r = await w.land();
        assert.equal(r.status, 1, r.out);
        assert.match(r.out, /'t1' görevinin yarım/);
        assert.match(r.out, /--task t1/);
        assert.equal(w.onMain("yarim.txt"), null);
        const named = await w.land("--task", "t1");
        assert.equal(named.status, 0, named.out);
        assert.match(named.out, /git branch -d wip\/t1/);
        assert.doesNotMatch(named.out, /worktree remove/, "the main copy stays");
        // Somebody took it up.
        status = "in_progress";
        w.commit(w.work, "yarim2.txt", "1", "wip(t1): handoff snapshot");
        assert.equal((await w.land()).status, 0);
      },
      (sub, method) => (sub === "tasks/t1" && method === "GET" ? { body: { task: { task_id: "t1", status } } } : undefined)
    );
  });

  it("the name in such a commit is put into a command only when it is nothing but a name", () =>
    world(
      async (w) => {
        w.commit(w.work, "a.txt", "1", "wip(t1;echo$IFS`id`): handoff snapshot");
        const r = await w.land();
        assert.equal(r.status, 1, r.out);
        assert.match(r.out, /--task <görev>/);
        assert.doesNotMatch(r.out, /--task t1;|task_id="t1;/);
      },
      (sub, method) => (sub.startsWith("tasks/") && method === "GET" ? { status: 404, body: { ok: false, error: "no such task" } } : undefined)
    ));

  it("the copy of a task is named as well when that is where it landed from", () =>
    world(async (w) => {
      const copy = path.join(w.root, "work-worktrees", "t2");
      w.git(w.work, "worktree", "add", "-q", "-b", "wip/t2", copy);
      w.commit(copy, "a.txt", "1");
      w.git(copy, "push", "-q", "-u", "origin", "wip/t2");
      const r = await w.landIn(copy);
      assert.equal(r.status, 0, r.out);
      assert.match(r.out, /git worktree remove ".*t2"/);
      assert.match(r.out, /git push origin --delete wip\/t2/);
      // What it says to run works, in the order it says it.
      w.git(w.work, "pull", "-q");
      const steps = r.out.split("\n").filter((l) => /^ {2}git /.test(l)).map((l) => l.trim().slice(4));
      for (const s of steps) w.git(w.work, ...[...s.matchAll(/"([^"]+)"|(\S+)/g)].map((m) => m[1] ?? m[2]!));
      assert.equal(steps.length, 3);
      assert.equal(w.git(w.work, "branch", "-a", "--list", "*t2"), "");
      assert.ok(!fs.existsSync(copy));
    }));
});
