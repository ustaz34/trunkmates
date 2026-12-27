import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const HEADERS = { Authorization: "Bearer test-brain-secret-key", "Content-Type": "application/json" };

async function hook(p: string, action: string, body: Record<string, unknown>) {
  const res = await exports.default.fetch(`http://example.com/hooks/${p}/${action}`, { method: "POST", headers: HEADERS, body: JSON.stringify(body) });
  expect(res.status).toBe(200);
  return res.json<Record<string, unknown> & { additionalContext?: string }>();
}
const start = (p: string, session_id: string, extra: object = {}) => hook(p, "session-start", { session_id, ...extra });
/** What a session is shown at its next step. */
const next = async (p: string, session_id: string) => (await hook(p, "post-tool", { session_id, tool_name: "Read" })).additionalContext ?? "";
const brain = (p: string) => env.PROJECT_BRAIN.getByName(p);
const publish = (p: string, spec_json: string, extra: object = {}) =>
  brain(p).publishContract({ projectId: p, contract_id: "users-api", owner_task_id: "session-owner", session_id: "owner", spec_json, ...extra });

describe("a contract reaches the sessions it is for", () => {
  it("tells the sessions at work once that it exists, and how to follow it", async () => {
    const p = "cr-news";
    await start(p, "owner");
    await start(p, "other");
    await publish(p, '{"getUser":"(id: string) => User"}');
    const told = await next(p, "other");
    expect(told).toContain("users-api");
    expect(told).toContain("getUser");
    expect(told).toContain("subscribe_contract");
    expect(await next(p, "other")).not.toContain("users-api");
    expect(await next(p, "owner")).not.toContain("users-api");
  });

  it("is named to a session that starts later, as long as the work on it goes on", async () => {
    const p = "cr-later";
    await start(p, "owner");
    await publish(p, '{"getUser":"(id: string) => User"}');
    expect((await start(p, "late")).additionalContext).toContain("users-api");
    await publish(p, '{"getUser":"(id: string) => User"}', { status: "landed" });
    expect((await start(p, "later")).additionalContext).not.toContain("users-api");
  });
});

describe("sessions that have only just started", () => {
  // The brain opens a session's task at the end of its first turn; a contract is written before that.
  it("publish and follow a contract without naming a task", async () => {
    const p = "cr-new";
    await start(p, "11111111-aaaa");
    await start(p, "22222222-bbbb");
    const spec = '{"getUser":"(id: string) => User"}';
    const first = await brain(p).publishContract({ projectId: p, contract_id: "users-api", session_id: "11111111-aaaa", spec_json: spec });
    expect(first).toMatchObject({ ok: true, contract: { owner_task_id: "session-11111111" } });
    // A subagent speaks for the session that started it.
    const followed = await brain(p).subscribeContract({ projectId: p, contract_id: "users-api", session_id: "22222222-bbbb~agent", add_dependency: true });
    expect(followed).toMatchObject({ ok: true, subscription: { task_id: "session-22222222" } });
    expect(followed).not.toHaveProperty("note");
    await next(p, "22222222-bbbb");
    await brain(p).publishContract({ projectId: p, contract_id: "users-api", session_id: "11111111-aaaa", spec_json: '{"getUser":"(id: number) => User"}' });
    expect(await next(p, "22222222-bbbb")).toContain("id: number");
    expect(await brain(p).publishContract({ projectId: p, contract_id: "nobody", spec_json: spec })).toMatchObject({ ok: false, code: "incomplete" });
  });
});

describe("a contract is landed when its work has landed", () => {
  /** The owner's session has a goal of its own, so one commit does not end its task. */
  async function owner(p: string, extra: object = {}) {
    await start(p, "owner");
    const goal = (await brain(p).setPinnedGoal({ projectId: p, session_id: "owner", goal: "uzun iş" })) as { task_id: string };
    await publish(p, '{"getUser":"(id: string) => User"}', { owner_task_id: goal.task_id, ...extra });
    await start(p, "waiting", { task_id: "page" });
    await brain(p).setTaskDependencies({ projectId: p, task_id: "page", depends_on: ["users-api"] });
    let n = 0;
    return {
      task_id: goal.task_id,
      land: async (...changed_files: string[]) => {
        const base = `m${n}`;
        const t = await brain(p).acquireLandingToken({ projectId: p, session_id: "owner", task_id: goal.task_id, lane_id: "web", base_sha: base, origin_main_sha: base, changed_files });
        await brain(p).completeLanding({ projectId: p, queue_id: t.queue_id, session_id: "owner", landed_sha: `m${++n}`, onto_sha: base, status: "landed" });
      },
      contract: async () => (await brain(p).getContracts({ projectId: p }))[0]!,
      page: async () => (await brain(p).getTask({ projectId: p, task_id: "page" }))!.task.status
    };
  }

  it("another commit of the session that owns it does not land it; the owner is asked once", async () => {
    const p = "cr-landed";
    const o = await owner(p);
    await o.land("README.md");
    expect((await o.contract()).status).toBe("proposed");
    expect(await o.page()).not.toBe("ready_to_land");
    const asked = await next(p, "owner");
    expect(asked).toContain("users-api");
    expect(asked).toContain("publish_contract");
    await o.land("docs/a.md");
    expect(await next(p, "owner")).not.toContain("users-api");
  });

  it("with the files it is about, it lands by itself once all of them have", async () => {
    const p = "cr-files";
    const o = await owner(p, { files: ["src/users.ts", "src/types.ts"] });
    await o.land("README.md");
    // Its work goes on: there is nothing to ask yet.
    expect(await next(p, "owner")).toBe("");
    await o.land("src/users.ts");
    expect((await o.contract()).status).toBe("proposed");
    expect(await next(p, "owner")).not.toContain("publish_contract");
    await o.land("src/types.ts");
    expect((await o.contract()).status).toBe("landed");
    expect(await o.page()).toBe("ready_to_land");
  });

  it("a word is enough to say that it landed, and those who wait hear of it", async () => {
    const p = "cr-said";
    const o = await owner(p);
    const r = await brain(p).publishContract({ projectId: p, contract_id: "users-api", session_id: "owner", status: "landed" });
    expect(r).toMatchObject({ ok: true, contract: { status: "landed", owner_task_id: o.task_id, spec_json: '{"getUser":"(id: string) => User"}' } });
    expect(await o.page()).toBe("ready_to_land");
    expect(await next(p, "waiting")).toContain("[BEKLEDİĞİN İŞ İNDİ]");
  });

  it("a task closed by hand lands its contracts and tells those who wait", async () => {
    const p = "cr-closed";
    const o = await owner(p);
    await brain(p).saveHandoff({
      projectId: p, task_id: o.task_id, session_id: "owner", status: "landed",
      snapshot: { task_id: o.task_id, original_goal: "iş", current_cursor: { phase: "landing", next_immediate_action: "yok" }, dead_ends_do_not_repeat: [], files_touched_and_learned: [], workspace_ref: { base_main_sha: "m0" }, updated_at: Date.now() }
    } as unknown as Parameters<ReturnType<typeof brain>["saveHandoff"]>[0]);
    expect((await o.contract()).status).toBe("landed");
    expect(await o.page()).toBe("ready_to_land");
    expect(await next(p, "waiting")).toContain("[BEKLEDİĞİN İŞ İNDİ]");
  });

  it("a landing that stops at an open contract tells its owner once that somebody waits", async () => {
    const p = "cr-gate";
    await owner(p);
    const ask = () => brain(p).acquireLandingToken({ projectId: p, session_id: "waiting", task_id: "page", lane_id: "web", base_sha: "m0", origin_main_sha: "m0", changed_files: ["src/page.ts"] });
    expect((await ask()).status).toBe("waiting_dependency");
    await ask();
    const told = await next(p, "owner");
    expect(told).toContain("page");
    expect(told.split("users-api").length).toBe(2);
    expect(await next(p, "owner")).toBe("");
  });
});

describe("a contract published over REST", () => {
  it("names its files the way every other call does", async () => {
    const p = "cr-rest";
    const post = async (files: string[]) => {
      const res = await exports.default.fetch(`http://example.com/api/${p}/contracts`, { method: "POST", headers: HEADERS, body: JSON.stringify({ contract_id: "users-api", owner_task_id: "api", spec_json: "{}", files }) });
      return { status: res.status, body: await res.json<{ contract?: { files_json?: string } }>() };
    };
    await exports.default.fetch(`http://example.com/api/${p}/graph/sync`, { method: "POST", headers: HEADERS, body: JSON.stringify({ nodes: [{ node_id: "file:src/users.ts", node_type: "file", path_or_name: "src/users.ts", content_hash: "1" }], edges: [] }) });
    expect((await post(["/home/alice/shop/src/users.ts", "src/new.ts"])).body.contract?.files_json).toBe('["src/users.ts","src/new.ts"]');
    expect((await post(["/home/alice/shop/src/unknown.ts"])).status).toBe(400);
  });
});

describe("whose contract it is, and when its work has landed", () => {
  const SPEC = '{"getUser":"(id: string) => User"}';
  const land = async (p: string, n: number, who: { session_id: string; task_id?: string; skeleton_of?: string }, ...changed_files: string[]) => {
    const t = await brain(p).acquireLandingToken({ projectId: p, lane_id: "web", base_sha: `m${n}`, origin_main_sha: `m${n}`, changed_files, ...who });
    await brain(p).completeLanding({ projectId: p, queue_id: t.queue_id, session_id: who.session_id, landed_sha: `m${n + 1}`, onto_sha: `m${n}`, status: "landed" });
  };
  const close = (p: string, task_id: string, session_id: string, status: "landed" | "paused" = "landed") =>
    brain(p).saveHandoff({
      projectId: p, task_id, session_id, status,
      snapshot: { task_id, original_goal: "iş", current_cursor: { phase: "landing", next_immediate_action: "yok" }, dead_ends_do_not_repeat: [], files_touched_and_learned: [], workspace_ref: { base_main_sha: "m0" }, updated_at: Date.now() }
    } as unknown as Parameters<ReturnType<typeof brain>["saveHandoff"]>[0]);
  const status = async (p: string) => (await brain(p).getContracts({ projectId: p }))[0]!.status;

  it("the session that wrote it under another task's name goes on owning it", async () => {
    const p = "cw-owner";
    for (const s of ["owner", "other"]) await start(p, s);
    await publish(p, SPEC, { owner_task_id: "api" });
    const say = (session_id: string) => brain(p).publishContract({ projectId: p, contract_id: "users-api", session_id, status: "landed" });
    expect(await say("other")).toMatchObject({ ok: false, code: "not_owner" });
    // Nobody is on that task, so who waits for the contract writes to the one who wrote it.
    await start(p, "waiting", { task_id: "page" });
    await brain(p).setTaskDependencies({ projectId: p, task_id: "page", depends_on: ["users-api"] });
    await brain(p).acquireLandingToken({ projectId: p, session_id: "waiting", task_id: "page", lane_id: "web", base_sha: "m0", origin_main_sha: "m0", changed_files: ["src/page.ts"] });
    expect(await next(p, "owner")).toContain("[SENİ BEKLİYORLAR]");
    expect(await say("owner")).toMatchObject({ ok: true, contract: { owner_task_id: "api", status: "landed" } });
  });

  it("a commit of the same session for another task lands it too", async () => {
    const p = "cw-files";
    await start(p, "owner");
    await brain(p).setPinnedGoal({ projectId: p, session_id: "owner", goal: "uzun iş" });
    await publish(p, SPEC, { files: ["src/users.ts"] });
    await land(p, 0, { session_id: "owner", task_id: "another" }, "src/users.ts");
    expect(await status(p)).toBe("landed");
  });

  it("written for somebody else's task, a commit of the writer does not land it: only the writer knows whether that was the work", async () => {
    const p = "cw-lead";
    await start(p, "owner");
    await publish(p, SPEC, { owner_task_id: "api", files: ["src/users.ts"] });
    await land(p, 0, { session_id: "owner", task_id: "session-owner" }, "README.md");
    expect(await next(p, "owner")).toBe("");
    await land(p, 1, { session_id: "owner", task_id: "session-owner" }, "src/users.ts");
    expect(await status(p)).toBe("proposed");
    expect(await next(p, "owner")).toContain("[AÇIK SÖZLEŞME]");
    await start(p, "builder", { task_id: "api" });
    await land(p, 2, { session_id: "builder", task_id: "api" }, "src/users.ts");
    expect(await status(p)).toBe("landed");
  });

  it("only who wrote it or has its task changes it without a reason, also when nobody has joined that task", async () => {
    const p = "cw-writer";
    for (const s of ["owner", "other"]) await start(p, s);
    await publish(p, SPEC, { owner_task_id: "api" });
    const again = (session_id: string, extra: object = {}) => brain(p).publishContract({ projectId: p, contract_id: "users-api", owner_task_id: "api", session_id, status: "locked", ...extra });
    expect(await again("other")).toMatchObject({ ok: false, code: "not_owner" });
    // Nor by not saying who asks.
    expect(await brain(p).publishContract({ projectId: p, contract_id: "users-api", owner_task_id: "api", status: "locked" })).toMatchObject({ ok: false, code: "not_owner", error: expect.stringContaining("session_id") });
    expect(await again("owner")).toMatchObject({ ok: true });
    expect(await again("other", { takeover_reason: "sahibiyle konuşuldu" })).toMatchObject({ ok: true });
    // Whoever wrote it last has ended: there is nobody left to ask.
    await hook(p, "session-end", { session_id: "other", reason: "clear" });
    await start(p, "late");
    expect(await again("late")).toMatchObject({ ok: true });
    await start(p, "builder", { task_id: "api" });
    expect(await again("builder")).toMatchObject({ ok: true });
  });

  it("goes along when its task is taken over, and stays when another one is", async () => {
    const p = "cw-moved";
    for (const s of ["owner", "heir"]) await start(p, s);
    await brain(p).setPinnedGoal({ projectId: p, session_id: "owner", goal: "uzun iş" });
    await publish(p, SPEC, { owner_task_id: "api" });
    await close(p, "side", "owner", "paused");
    await brain(p).resumeTask({ projectId: p, task_id: "side", new_session_id: "heir", takeover: true });
    const say = (session_id: string) => brain(p).publishContract({ projectId: p, contract_id: "users-api", session_id, status: "locked" });
    expect(await say("heir")).toMatchObject({ ok: false });
    expect(await say("owner")).toMatchObject({ ok: true, contract: { owner_task_id: "api" } });
    await brain(p).resumeTask({ projectId: p, task_id: "session-owner", new_session_id: "heir", takeover: true });
    expect(await say("heir")).toMatchObject({ ok: true, contract: { owner_task_id: "api" } });
  });

  it("a skeleton on the main branch finishes neither the contract nor the task", async () => {
    const p = "cw-skeleton";
    await start(p, "owner", { task_id: "api" });
    await publish(p, SPEC, { owner_task_id: "api", files: ["src/users.ts"] });
    await land(p, 0, { session_id: "owner", skeleton_of: "users-api" }, "src/users.ts");
    expect(await status(p)).toBe("proposed");
    await close(p, "api", "owner", "paused");
    expect((await brain(p).getTask({ projectId: p, task_id: "api" }))!.task.status).toBe("paused");
    await brain(p).resumeTask({ projectId: p, task_id: "api", new_session_id: "owner" });
    await brain(p).claimSymbols({ projectId: p, session_id: "owner", file_path: "src/users.ts", symbol_name: "getUser", intent: "yazılıyor", severity: "breaking_contract" });
    await land(p, 1, { session_id: "owner", task_id: "api", skeleton_of: "users-api" }, "src/users.ts");
    expect((await brain(p).checkPreEdit({ projectId: p, session_id: "other", file_path: "src/users.ts" })).allowed).toBe(false);
    expect((await brain(p).getTask({ projectId: p, task_id: "api" }))!.task.status).toBe("in_progress");
    await land(p, 2, { session_id: "owner", task_id: "api" }, "src/users.ts");
    expect(await status(p)).toBe("landed");
  });

  it("types that landed as a skeleton need not land again, unless they are all the contract names", async () => {
    const p = "cw-types";
    await start(p, "owner");
    await brain(p).setPinnedGoal({ projectId: p, session_id: "owner", goal: "uzun iş" });
    const by = { session_id: "owner", task_id: "session-owner" };
    await publish(p, SPEC, { files: ["types.ts", "users.ts"] });
    await land(p, 0, { ...by, skeleton_of: "users-api" }, "types.ts");
    expect(await status(p)).toBe("proposed");
    await land(p, 1, by, "users.ts");
    expect(await status(p)).toBe("landed");
    // Types and stubs of everything it names: which of them the work still changes, only its owner knows.
    await publish(p, '{"getUser":"(id: number) => User"}');
    await land(p, 2, { ...by, skeleton_of: "users-api" }, "types.ts", "users.ts");
    await brain(p).markContractSkeletonLanded({ projectId: p, contract_id: "users-api", skeleton_sha: "m3", files: ["types.ts", "users.ts"], session_id: "owner" });
    expect(await next(p, "owner")).toBe("");
    await land(p, 3, by, "users.ts");
    expect(await status(p)).toBe("locked");
    expect(await next(p, "owner")).toMatch(/AÇIK SÖZLEŞME.*types\.ts/s);
  });

  it("two tasks that wait for each other's contract can both put their types on the main branch", async () => {
    const p = "cw-mutual";
    for (const [s, task_id, waitsFor] of [["a", "users", "cart-api"], ["b", "cart", "users-api"]] as const) {
      await start(p, s, { task_id });
      await brain(p).publishContract({ projectId: p, contract_id: `${task_id}-api`, session_id: s, owner_task_id: task_id, spec_json: SPEC, files: ["types.ts", "api.ts"] });
      await brain(p).setTaskDependencies({ projectId: p, task_id, depends_on: [waitsFor] });
    }
    const ask = (session_id: string, skeleton_of?: string, changed_files = ["types.ts"]) =>
      brain(p).acquireLandingToken({ projectId: p, session_id, task_id: "users", lane_id: "web", base_sha: "m0", origin_main_sha: "m0", changed_files, skeleton_of });
    expect((await ask("a")).status).toBe("waiting_dependency");
    // Only with a contract of one's own: to name somebody else's, or none that exists, is no way past the gate.
    expect((await ask("a", "cart-api")).status).toBe("waiting_dependency");
    expect((await ask("a", "nothing")).status).toBe("waiting_dependency");
    const stranger = await ask("stranger", "users-api");
    expect(stranger.status).toBe("waiting_dependency");
    expect(stranger.reason).toMatch(/'users-api' öyle bir sözleşme değil/);
    // And only with files that contract names: the rest of the work waits, and the answer says what to do.
    const more = await ask("a", "users-api", ["types.ts", "page.ts"]);
    expect(more.status).toBe("waiting_dependency");
    expect(more.reason).toMatch(/files[^]*page\.ts/);
    const types = await ask("a", "users-api");
    expect(types.status).toBe("token_granted");
    const said = (await brain(p).getRadar({ projectId: p })).recent_events.map((e) => e.summary).join("\n");
    expect(said).toMatch(/users-api.*cart-api/);
    // The token is for the types: asked for the whole work with the same files, the gate holds.
    expect((await ask("a")).status).toBe("waiting_dependency");
    // Nobody waits for the types of a contract that has landed.
    await brain(p).publishContract({ projectId: p, contract_id: "users-api", session_id: "a", status: "landed" });
    expect((await ask("a", "users-api")).status).toBe("waiting_dependency");
  });

  it("closing the task closes what a commit of it left open", async () => {
    const p = "cw-rest";
    await start(p, "owner", { task_id: "api" });
    await close(p, "api", "owner", "paused");
    await brain(p).resumeTask({ projectId: p, task_id: "api", new_session_id: "owner" });
    await publish(p, SPEC, { owner_task_id: "api", files: ["a.ts", "b.ts"] });
    await land(p, 0, { session_id: "owner", task_id: "api" }, "a.ts");
    expect(await status(p)).toBe("proposed");
    expect((await brain(p).getTask({ projectId: p, task_id: "api" }))!.task.status).toBe("landed");
    expect(await next(p, "owner")).toMatch(/AÇIK SÖZLEŞME.*b\.ts/s);
    await close(p, "api", "owner");
    expect(await status(p)).toBe("landed");
  });

  it("opened again, it waits for its files again", async () => {
    const p = "cw-again";
    await start(p, "owner");
    await brain(p).setPinnedGoal({ projectId: p, session_id: "owner", goal: "uzun iş" });
    await publish(p, SPEC, { files: ["src/users.ts"] });
    await land(p, 0, { session_id: "owner", task_id: "session-owner" }, "src/users.ts");
    expect(await status(p)).toBe("landed");
    await publish(p, SPEC, { status: "locked" });
    await land(p, 1, { session_id: "owner", task_id: "session-owner" }, "README.md");
    expect(await status(p)).toBe("locked");
    await land(p, 2, { session_id: "owner", task_id: "session-owner" }, "src/users.ts");
    expect(await status(p)).toBe("landed");
  });

  it("a new version counts what landed for the old one as still to come", async () => {
    const p = "cw-version";
    await start(p, "owner");
    await brain(p).setPinnedGoal({ projectId: p, session_id: "owner", goal: "uzun iş" });
    await publish(p, SPEC, { files: ["a.ts", "b.ts"] });
    await land(p, 0, { session_id: "owner", task_id: "session-owner" }, "a.ts");
    await publish(p, '{"getUser":"(id: number) => User"}');
    await land(p, 1, { session_id: "owner", task_id: "session-owner" }, "b.ts");
    expect(await status(p)).not.toBe("landed");
    await land(p, 2, { session_id: "owner", task_id: "session-owner" }, "a.ts");
    expect(await status(p)).toBe("landed");
  });

  it("the first commit of a task does not land a contract that names more files", async () => {
    const p = "cw-unit";
    await start(p, "owner", { task_id: "api" });
    await publish(p, SPEC, { owner_task_id: "api", files: ["a.ts", "b.ts"] });
    await land(p, 0, { session_id: "owner", task_id: "api" }, "a.ts");
    expect(await status(p)).not.toBe("landed");
    await land(p, 1, { session_id: "owner", task_id: "api" }, "b.ts");
    expect(await status(p)).toBe("landed");
  });

  it("nobody can count what a folder still needs, so once something lands in it the owner is asked", async () => {
    const p = "cw-folder";
    await start(p, "owner");
    await brain(p).setPinnedGoal({ projectId: p, session_id: "owner", goal: "uzun iş" });
    await publish(p, SPEC, { files: ["src/api/"] });
    await land(p, 0, { session_id: "owner", task_id: "session-owner" }, "src/apis.ts");
    expect(await next(p, "owner")).toBe("");
    await land(p, 1, { session_id: "owner", task_id: "session-owner" }, "src/api/users.ts");
    expect(await status(p)).toBe("proposed");
    expect(await next(p, "owner")).toMatch(/AÇIK SÖZLEŞME.*src\/api\//s);
  });

  it("the question whether it has landed reaches the owner also when the commit lands from a terminal", async () => {
    const p = "cw-terminal";
    await start(p, "owner");
    await brain(p).setPinnedGoal({ projectId: p, session_id: "owner", goal: "uzun iş" });
    await publish(p, SPEC);
    await land(p, 0, { session_id: "cli_host_42", task_id: "session-owner" }, "README.md");
    expect(await next(p, "owner")).toContain("[AÇIK SÖZLEŞME]");
  });

  it("and reaches who did the work also when the commit names a task that is not theirs", async () => {
    const p = "cw-asked";
    for (const s of ["owner", "boss"]) {
      await start(p, s);
      await brain(p).setPinnedGoal({ projectId: p, session_id: s, goal: "uzun iş" });
    }
    await publish(p, SPEC, { owner_task_id: "api", files: ["a.ts", "b.ts"] });
    await land(p, 0, { session_id: "owner", task_id: "api" }, "a.ts");
    expect(await next(p, "owner")).toMatch(/AÇIK SÖZLEŞME.*b\.ts/s);
    // Somebody else's commit for that task says nothing about the other contracts of its owner.
    await brain(p).publishContract({ projectId: p, contract_id: "cart-api", session_id: "owner", spec_json: SPEC, files: ["cart.ts"] });
    await land(p, 1, { session_id: "boss", task_id: "session-owner" }, "cart.ts", "x.ts");
    expect((await brain(p).getContracts({ projectId: p })).find((c) => c.contract_id === "cart-api")!.status).toBe("landed");
    await brain(p).publishContract({ projectId: p, contract_id: "tax-api", session_id: "owner", spec_json: SPEC, files: ["tax.ts"] });
    await land(p, 2, { session_id: "boss", task_id: "session-boss" }, "tax.ts");
    expect((await brain(p).getContracts({ projectId: p })).find((c) => c.contract_id === "tax-api")!.status).toBe("proposed");
  });

  it("is announced once, not with every version, and does not push other news out of the radar", async () => {
    const p = "cw-radar";
    const others = Array.from({ length: 30 }, (_, i) => `s${i}`);
    for (const s of ["owner", ...others]) await start(p, s);
    await brain(p).postEvent({ projectId: p, from_session: "owner", event_type: "BLOCKED", target_scope: "all", summary: "yayın durdu" });
    await publish(p, SPEC);
    expect(await next(p, "s0")).toContain("[SÖZLEŞME YAYINLANDI]");
    // Words of ours further down in somebody else's payload do not take their event off the radar.
    await brain(p).postEvent({ projectId: p, from_session: "s1", event_type: "INFO", target_scope: "all", summary: "saklı", payload: { x: { notice: "contract_news" } } });
    expect((await brain(p).getRadar({ projectId: p })).recent_events.map((e) => e.summary)).toContain("saklı");
    await publish(p, '{"getUser":"(id: number) => User"}');
    expect(await next(p, "s0")).not.toContain("users-api");
    expect((await start(p, "late")).additionalContext).toContain("yayın durdu");
  });

  it("at the start of a session, how to read a contract is said outside the agents' data", async () => {
    const p = "cw-start";
    await start(p, "owner");
    await publish(p, SPEC);
    const [ours = "", theirs = ""] = ((await start(p, "late")).additionalContext ?? "").split("<<<AJAN-VERISI>>>");
    expect(theirs).toContain("users-api v1");
    expect(ours).toMatch(/get_contracts.*subscribe_contract/s);
    expect(theirs).not.toContain("subscribe_contract");
  });
});
