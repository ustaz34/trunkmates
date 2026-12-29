import { say, type ContractRecord, type ContractSubscriber, type MemoryItem, type RadarSummary } from "@agent-brain/shared";
import type { ImpactRadiusResultBounded } from "../brain/code-graph.js";

/**
 * How long a tool's answer may get. Claude Code moves an MCP result over 50,000 characters into a
 * file (25,000 tokens at most, https://code.claude.com/docs/en/mcp#mcp-output-limits-and-warnings):
 * the agent then works without it. Well below that, a long answer already takes the place of the
 * agent's own work.
 */
export const MCP_ANSWER_BUDGET = 30_000;

/** Columns the brain keeps for itself; an agent has no use for them. */
const OWN_BOOKS = new Set(["vector_indexed", "vector_attempts", "vector_next_retry_at", "vector_error", "events_seen_until"]);
/** Written by an agent, compared or applied as it is: never looked into. */
const AS_WRITTEN = new Set(["spec_json", "inline_patch", "definition_json", "payload_json"]);
const TIME = /(^|_)(at|heartbeat|now)$/;

/** A row as an agent reads it: nothing empty, nothing of the brain's own books, times as dates. */
export function lean(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(lean);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([k, v]) => v !== null && v !== undefined && !OWN_BOOKS.has(k))
      .map(([k, v]) => [k, AS_WRITTEN.has(k) ? v : typeof v === "number" && v > 1e12 && TIME.test(k) ? minute(v) : lean(v)])
  );
}

const minute = (at: number) => `${new Date(at).toISOString().slice(0, 16)}Z`;

/** The first ones of a list; the last entry says how many there are besides. */
export function first<T>(list: T[], n: number): Array<T | string> {
  return list.length <= n + 1 ? list : [...list.slice(0, n), `…+${list.length - n}`];
}

const cutText = (text: string, max: number) => (text.length <= max + 12 ? text : `${text.slice(0, max)}…[+${text.length - max}]`);

/**
 * The answer within the budget. Long texts give way first, then the ends of long lists; what was cut
 * is said in `_shortened`. An answer that fits is returned untouched.
 */
export function fit(value: unknown, budget: number): unknown {
  const size = (v: unknown) => JSON.stringify(v)?.length ?? 0;
  if (size(value) <= budget) return value;
  let out = value;
  let cuts = new Map<string, string>();
  const shorten = (v: unknown, path: string, text: number, items: number): unknown => {
    if (typeof v === "string") {
      const short = cutText(v, text);
      if (short !== v) cuts.set(path, say(`${path}: en çok ${text} karakter`, `${path}: at most ${text} characters`));
      return short;
    }
    if (Array.isArray(v)) {
      if (v.length > items) cuts.set(`${path}[]`, `${path}: ${items} / ${v.length}`);
      return v.slice(0, items).map((x) => shorten(x, `${path}[]`, text, items));
    }
    if (!v || typeof v !== "object") return v;
    // The note about whose text this is stays whole.
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "_trust" ? x : shorten(x, path ? `${path}.${k}` : k, text, items)]));
  };
  for (const [text, items] of [[8000, 1000], [4000, 200], [2000, 100], [1000, 60], [600, 40], [400, 20], [300, 10], [200, 5], [100, 2]] as const) {
    cuts = new Map();
    out = shorten(value, "", text, items);
    if (out && typeof out === "object" && !Array.isArray(out)) out = { ...out, _shortened: [...cuts.values()] };
    if (size(out) <= budget) break;
  }
  return out;
}

const parsed = (json: string | null | undefined): unknown => {
  try {
    return json ? JSON.parse(json) : undefined;
  } catch {
    return json;
  }
};

/** An event's payload can list every file of a landing: the first few say what it was about, git has the rest. */
function briefPayload(json: string | null): unknown {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return cutText(v, 200);
    if (Array.isArray(v)) return first(v, 5).map(walk);
    if (!v || typeof v !== "object") return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
  };
  const brief = walk(parsed(json));
  const text = JSON.stringify(brief ?? "");
  return text.length > 1500 ? cutText(text, 1500) : brief;
}

export function radarView(radar: RadarSummary): object {
  return {
    ...radar,
    recent_events: radar.recent_events.map(({ payload_json, summary, ...e }) => ({ ...e, summary: cutText(summary, 300), payload: briefPayload(payload_json) }))
  };
}

const MEMORY_START = 1200;

/** The start of a long record is enough to see whether it is the one; `id` brings all of it. */
export function memoryView<T extends MemoryItem>(item: T): T {
  if (item.content.length <= MEMORY_START * 1.25) return item;
  return {
    ...item,
    content: `${item.content.slice(0, MEMORY_START)}…[${say(
      `+${item.content.length - MEMORY_START} karakter; tamamı: memory_search id="${item.id}"`,
      `+${item.content.length - MEMORY_START} characters; all of it: memory_search id="${item.id}"`
    )}]`
  };
}

/** Of a task: what resume_task brings to whoever takes it over. */
const FOR_THE_NEXT = new Set(["handoff_snapshot_json", "verbatim_tail_json"]);
const RECEIPT_TEXT = 200;

/**
 * The row an agent has just written, as the answer: what was kept where. It knows its own text, so of a long
 * one only the beginning comes back. For the row alone: what the brain has to say about it stays whole.
 */
export function receipt<T>(row: T): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return cutText(v, RECEIPT_TEXT);
    if (Array.isArray(v)) return first(v, 20).map(walk);
    if (!v || typeof v !== "object") return v;
    return Object.fromEntries(Object.entries(v).filter(([k]) => !FOR_THE_NEXT.has(k)).map(([k, x]) => [k, walk(x)]));
  };
  return walk(row) as T;
}

const NEIGHBOURS = 60;

/** Who uses the file and what it uses, by name: the same as the edges say, without repeating the file in each. */
export function impactView(impact: ImpactRadiusResultBounded): object {
  const { edges: _edges, edges_truncated: _cut, edge_count: _count, direct_neighbors: _direct, truncated, used_by, uses, transitive_neighbors, ...rest } = impact;
  return {
    ...rest,
    used_by: first(used_by, NEIGHBOURS),
    uses: first(uses, NEIGHBOURS),
    transitive_neighbors: first(transitive_neighbors, NEIGHBOURS),
    ...(truncated ? { truncated } : {})
  };
}

export function cardView(card: { node_id: string; node_type: string; path_or_name: string; summary: string | null; exports: string[]; score: number }): object {
  const { node_id, node_type, summary, exports, ...rest } = card;
  return {
    ...rest,
    ...(node_type === "file" ? {} : { node_id, node_type }),
    summary: summary && cutText(summary, 280),
    ...(exports.length > 0 ? { exports: first(exports, 12) } : {})
  };
}

const LANDED_CONTRACT_DAYS = 14;

/** What still concerns somebody; a contract whose work landed long ago is the code by now. */
export function contractsView<T extends ContractRecord & { subscribers: ContractSubscriber[] }>(contracts: T[], asked: boolean, now = Date.now()): object {
  const old = asked ? [] : contracts.filter((c) => c.status === "landed" && c.updated_at < now - LANDED_CONTRACT_DAYS * 86_400_000);
  const shown = contracts.filter((c) => !old.includes(c));
  return {
    count: shown.length,
    ...(old.length > 0 ? { note: say(
      `İşi ${LANDED_CONTRACT_DAYS} günden önce ana dala inmiş ${old.length} sözleşme daha var: status="landed".`,
      `Besides these, ${old.length} whose work landed more than ${LANDED_CONTRACT_DAYS} days ago: status="landed".`
    ) } : {}),
    contracts: shown
  };
}
