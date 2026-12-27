import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const HEADERS = { Authorization: "Bearer test-brain-secret-key", "Content-Type": "application/json" };
const ROOT = "/repo";
type Imports = Array<[string, string[] | null]>;

const hook = async (p: string, action: string, session_id: string, body: object = {}) => {
  const res = await exports.default.fetch(`http://example.com/hooks/${p}/${action}`, { method: "POST", headers: HEADERS, body: JSON.stringify({ session_id, repo_root: ROOT, cwd: ROOT, ...body }) });
  expect(res.status).toBe(200);
  return String((await res.json<{ additionalContext?: string }>()).additionalContext ?? "");
};
const before = (p: string, s: string, file: string, extra: object = {}) => hook(p, "pre-edit", s, { tool_name: "Edit", tool_input: { file_path: `${ROOT}/${file}` }, ...extra });
const edited = (p: string, s: string, file: string, imports: Imports = [], extra: object = {}) =>
  hook(p, "post-tool", s, { tool_name: "Edit", tool_input: { file_path: `${ROOT}/${file}` }, touched: [{ path: `${ROOT}/${file}`, imports }], ...extra });
const start = async (p: string, ...sessions: string[]) => {
  for (const s of sessions) await hook(p, "session-start", s);
};

describe("work that meets another session's work through an import", () => {
  it("before an edit, says once who uses the file, and that a contract comes first", async () => {
    const p = "rm-used";
    await start(p, "page", "server", "far");
    await edited(p, "page", "src/page.ts", [["./lib/pay", ["charge"]]]);
    await edited(p, "far", "src/far.ts", [["./lib/play", ["x"]]]);
    const told = await before(p, "server", "src/lib/pay.ts");
    expect(told).toContain("[KULLANILAN DOSYA]");
    expect(told).toContain("publish_contract");
    expect(told).toContain("src/page.ts");
    expect(told).not.toContain("src/far.ts");
    expect(await before(p, "server", "src/lib/pay.ts")).not.toContain("KULLANILAN");
    expect(await before(p, "page", "src/lib/pay.ts")).not.toContain("KULLANILAN");
    expect(await before(p, "server", "src/page2.ts")).not.toContain("KULLANILAN");
  }, 30_000);

  it("after an edit, says once that what it uses is being changed elsewhere", async () => {
    const p = "rm-moving";
    await start(p, "server", "page");
    await edited(p, "server", "src/lib/pay.ts");
    expect(await edited(p, "page", "src/a.ts", [["./lib/other", ["x"]]])).not.toContain("DEĞİŞMEKTE");
    const told = await edited(p, "page", "src/page.ts", [["./lib/pay", ["charge"]]]);
    expect(told).toContain("[DEĞİŞMEKTE OLAN DOSYA]");
    expect(told).toContain("src/lib/pay.ts");
    expect(told).toContain("subscribe_contract");
    expect(await edited(p, "page", "src/page.ts", [["./lib/pay", ["charge"]]])).not.toContain("DEĞİŞMEKTE");
    // The two now know of each other: the first is told at its next edit, and that is all.
    expect(await before(p, "server", "src/lib/pay.ts")).toContain("[KULLANILAN DOSYA]");
  });

  it("with a file of that name in every package, means the one next to the importing file", async () => {
    const p = "rm-packages";
    const files = ["a", "b"].flatMap((x) => [`packages/${x}/lib/payBill.ts`, `packages/${x}/lib/cart/index.ts`]);
    const synced = await exports.default.fetch(`http://example.com/api/${p}/graph/sync`, {
      method: "POST", headers: HEADERS,
      body: JSON.stringify({ nodes: files.map((f) => ({ node_id: `file:${f}`, node_type: "file", path_or_name: f, content_hash: f })), edges: [] })
    });
    expect(await synced.json()).toMatchObject({ upserted_nodes: 4 });
    await start(p, "page", "server");
    await edited(p, "page", "packages/a/page.ts", [["@/lib/payBill", ["payBill"]], ["@/lib/cart", null]]);
    for (const f of ["payBill.ts", "cart/index.ts"]) {
      expect(await before(p, "server", `packages/b/lib/${f}`), f).not.toContain("KULLANILAN");
      expect(await before(p, "server", `packages/a/lib/${f}`), f).toContain("[KULLANILAN DOSYA]");
    }
  });

  it("finds the nearest one also when hundreds of packages have such a file", async () => {
    const p = "rm-many";
    const files = Array.from({ length: 400 }, (_, i) => `packages/p${i}/ui/button.ts`);
    await exports.default.fetch(`http://example.com/api/${p}/graph/sync`, {
      method: "POST", headers: HEADERS,
      body: JSON.stringify({ nodes: files.map((f) => ({ node_id: `file:${f}`, node_type: "file", path_or_name: f, content_hash: f })), edges: [] })
    });
    await start(p, "page", "server");
    await edited(p, "page", "packages/p399/page.ts", [["@/ui/button", ["Button"]]]);
    expect(await before(p, "server", "packages/p5/ui/button.ts")).not.toContain("KULLANILAN");
    expect(await before(p, "server", "packages/p399/ui/button.ts")).toContain("[KULLANILAN DOSYA]");
  });

  it("does not count a session's own subagents, or work that was undone", async () => {
    const p = "rm-own";
    await start(p, "main", "other");
    await edited(p, "main", "src/page.ts", [["./lib/pay", null]], { agent_id: "sub1" });
    expect(await before(p, "main", "src/lib/pay.ts")).not.toContain("KULLANILAN");
    await hook(p, "post-tool", "main", { tool_name: "Bash", tool_input: { command: "git restore ." }, touched: [], restored: [`${ROOT}/src/page.ts`] });
    expect(await before(p, "other", "src/lib/pay.ts")).not.toContain("KULLANILAN");
  });
});

describe("an attempt that was given up", () => {
  const failed = (p: string, s: string) => hook(p, "post-tool", s, { tool_name: "Bash", failed_only: true, error_line: "Error: cannot resolve the module graph of the payment page" });
  const undo = (p: string, s: string, file: string) => hook(p, "post-tool", s, { tool_name: "Bash", tool_input: { command: "git restore ." }, touched: [], restored: [`${ROOT}/${file}`] });

  it("after the same error came again and the work was undone, asks once to write the dead end down", async () => {
    const p = "rm-undo";
    await start(p, "a");
    await edited(p, "a", "src/pay.ts");
    await failed(p, "a");
    await failed(p, "a");
    const asked = await undo(p, "a", "src/pay.ts");
    expect(asked).toContain("[GERİ ALINAN DENEME]");
    expect(asked).toContain("report_dead_end");
    expect(asked).toContain("src/pay.ts");
    await edited(p, "a", "src/pay.ts");
    expect(await undo(p, "a", "src/pay.ts")).not.toContain("GERİ ALINAN");
  });

  it("says nothing about an undo without a repeated error", async () => {
    const p = "rm-undo-quiet";
    await start(p, "a");
    await edited(p, "a", "src/pay.ts");
    await failed(p, "a");
    expect(await undo(p, "a", "src/pay.ts")).not.toContain("GERİ ALINAN");
  });
});

describe("the tools introduce themselves", () => {
  const init = async (p: string, headers: Record<string, string> = {}) => {
    const res = await exports.default.fetch(`http://example.com/mcp/${p}`, {
      method: "POST",
      headers: { ...HEADERS, Accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } })
    });
    const raw = await res.text();
    const line = raw.split("\n").find((l) => l.startsWith("data: "));
    return (JSON.parse(line ? line.slice(6) : raw) as { result: { instructions?: string } }).result.instructions ?? "";
  };
  const tools = async (p: string) => {
    const res = await exports.default.fetch(`http://example.com/mcp/${p}`, { method: "POST", headers: { ...HEADERS, Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
    const raw = await res.text();
    const line = raw.split("\n").find((l) => l.startsWith("data: "));
    return JSON.stringify((JSON.parse(line ? line.slice(6) : raw) as { result: { tools: unknown[] } }).result.tools);
  };

  it("says when to look for them, in the project's language, within what Claude Code shows", async () => {
    const [tr, en, offered] = [await init("rm-intro"), await init("rm-intro", { "X-Agent-Brain-Lang": "en" }), await tools("rm-intro")];
    expect(tr).toMatch(/sözleşme/);
    expect(en).toMatch(/contract/);
    expect(tr).toMatch(/kontrol edeceğin bir bilgi/);
    expect(en).toMatch(/something to check, not a rule/);
    // Claude Code cuts server instructions at 4096 characters (2048 before 2.1.296): what matters most comes first.
    for (const text of [tr, en]) {
      expect(text.length).toBeLessThan(4096);
      for (const first of ["memory_search", "publish_contract", "ask_agent"]) expect(text.slice(0, 2048)).toContain(first);
      // "Tidy up my rules" is enough: nobody has to know the command.
      expect(text).toContain("`trunkmates rules`");
      // An agent without a password asks for it in the chat, unless it knows of a better place.
      expect(text).toContain("`trunkmates vault`");
      // Every tool, parameter and value it names exists.
      for (const named of text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []) expect(offered).toContain(`"${named}"`);
    }
  });
});
