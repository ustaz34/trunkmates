import { normalizeRepoPath } from "./config-schema.js";
import { detectSensitiveContent } from "./sensitive-content.js";
import type { MemoryCategory } from "./types.js";

export const AGENT_BRAIN_RULE_START = "<!-- agent-brain:start -->";
export const AGENT_BRAIN_RULE_END = "<!-- agent-brain:end -->";

/**
 * Read at the start of every session, on top of the user's own rules: only what an agent has to know before
 * it looks for a tool. When which tool helps is said by the MCP server itself (mcp/instructions.ts in the
 * worker); the two must not tell an agent different things.
 */
export const DEFAULT_AGENT_BRAIN_RULES_BODY = `## Trunkmates Ortak Protokolü

Bu depoda aynı anda başka ajanlar da çalışır; Trunkmates onları birbirine bağlar. Çoğunu kancalar kendiliğinden yapar, hangi aracın ne zaman işe yaradığını Trunkmates'in MCP tanıtımı söyler. Bilmen gereken:

- Ana dala \`git push\` ile değil \`trunkmates land\` ile in: testleri koşar, sırasını bekler.
- Başkalarının da kullandığı bir şeyi (ad, parametre, uç nokta, tablo) değiştireceksen kodu yazmadan önce \`publish_contract\` ile duyur.
- Sonraki oturumun yeniden keşfedeceği bir şey öğrendiysen \`memory_save\` ile kaydet; yerel notunu ötekiler göremez. İçine sır ya da kendi bilgisayarının yolunu yazma.
- Yarım kalan işi \`save_handoff\` ile bırak, eski işi \`resume_task\` ile sürdür.`;

export const AGENT_BRAIN_RULES_BODY_EN = `## Trunkmates Shared Protocol

Other agents work in this repository at the same time; Trunkmates connects them. Its hooks do most of it by themselves, and its MCP server says which tool helps when. What you need to know:

- Land on the main branch with \`trunkmates land\`, not with \`git push\`: it runs the tests and waits for its turn.
- Before you change something others use too (a name, a parameter, an endpoint, a table), announce it with \`publish_contract\`.
- When you learned something the next session would have to find out again, save it with \`memory_save\`; the others cannot see a local note. Leave out secrets and paths of your own machine.
- Leave unfinished work with \`save_handoff\`; go on with earlier work with \`resume_task\`.`;

const lineEnd = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n");

/** The file without the managed block; a file that has none comes back unchanged. */
export function removeManagedRuleBlock(content: string): string {
  const start = content.indexOf(AGENT_BRAIN_RULE_START);
  const end = content.indexOf(AGENT_BRAIN_RULE_END);
  if (start < 0 || end < start) return content;
  const eol = lineEnd(content);
  const mark = content.startsWith("\uFEFF") ? "\uFEFF" : "";
  const before = content.slice(mark.length, start).trimEnd();
  const after = content.slice(end + AGENT_BRAIN_RULE_END.length).trimStart();
  return before || after ? mark + [before, after].filter(Boolean).join(eol + eol).trimEnd() + eol : "";
}

export function buildManagedRuleBlock(body: string = DEFAULT_AGENT_BRAIN_RULES_BODY): string {
  const trimmed = body.trim();
  if (trimmed.startsWith(AGENT_BRAIN_RULE_START) && trimmed.endsWith(AGENT_BRAIN_RULE_END)) {
    return trimmed;
  }
  return `${AGENT_BRAIN_RULE_START}\n${trimmed}\n${AGENT_BRAIN_RULE_END}`;
}

/**
 * Idempotently inserts or updates ONLY the `<!-- agent-brain:start --> ... <!-- agent-brain:end -->`
 * block inside a markdown rule file (e.g. CLAUDE.md) without touching user content outside the markers.
 */
export function upsertManagedRuleBlock(
  existingContent: string,
  ruleBody: string = DEFAULT_AGENT_BRAIN_RULES_BODY
): string {
  const eol = lineEnd(existingContent);
  const block = buildManagedRuleBlock(ruleBody).replace(/\r?\n/g, eol);
  const startIdx = existingContent.indexOf(AGENT_BRAIN_RULE_START);
  const endIdx = existingContent.indexOf(AGENT_BRAIN_RULE_END);

  if (startIdx >= 0 && endIdx > startIdx) {
    const before = existingContent.slice(0, startIdx);
    const after = existingContent.slice(endIdx + AGENT_BRAIN_RULE_END.length);
    const merged = `${before}${block}${after}`;
    return merged.endsWith("\n") ? merged : `${merged}${eol}`;
  }

  const trimmedExisting = existingContent.trimEnd();
  if (!trimmedExisting) {
    return `${block}${eol}`;
  }
  return `${trimmedExisting}${eol}${eol}${block}${eol}`;
}

export function isLocalMemoryOrRuleFile(filePath: string): boolean {
  const norm = normalizeRepoPath(filePath);
  const lower = norm.toLowerCase();
  const base = lower.split("/").pop() ?? "";

  if (base === "memory.md" || base === "claude.md" || base === "agents.md") {
    return true;
  }
  if ((lower.startsWith("memory/") || lower.includes("/memory/")) && lower.endsWith(".md")) {
    return true;
  }
  return false;
}

/**
 * Returns a human-readable rejection reason if the text contains secrets, tokens,
 * credentials, personal data (TCKN, phone numbers) or machine-specific local user home
 * paths; otherwise returns null. Rule set: see sensitive-content.ts (#31).
 */
export function detectSensitiveMemoryContent(text: string): string | null {
  return detectSensitiveContent(text);
}

export interface MemoryMigrationCandidate {
  category: MemoryCategory;
  scope: string;
  content: string;
  source: string;
  rejectedReason: string | null;
}

function inferCategory(heading: string, content: string): MemoryCategory {
  const combined = `${heading} ${content}`.toLowerCase();
  // Whole words where a common word contains the short one: "bug" in "bugün", "api" in "yapi".
  if (/pitfall|tuzak|(?<!\p{L})bugs?(?!\p{L})|avoid|dikkat|(?<!\p{L})never(?!\p{L})|sakın|warning|gotcha/u.test(combined)) {
    return "pitfall";
  }
  if (/contract|sözleşme|(?<!\p{L})apis?(?!\p{L})|schema|şema|interface|endpoint/u.test(combined)) {
    return "contract";
  }
  if (/(convention|kural|style|naming|format|lint|standard)/.test(combined)) {
    return "convention";
  }
  return "architecture";
}

interface MemoryBlock {
  bullet: boolean;
  indent: number;
  text: string;
}

/** `**Why:** …`, `**How to apply:** …`: says something about the block before it, nothing on its own. */
const LABEL_RE = /^\*\*[^*\n]{1,40}:\*\*|^\*\*[^*\n]{1,40}\*\*:/;

/** Words left once links to other notes are taken out. */
function ownWords(text: string): number {
  return (text.replace(/\[\[[^\]]*\]\]|\[[^\]]*\]\([^)]*\)/g, " ").match(/[\p{L}\p{N}]+/gu) ?? []).length;
}

/**
 * The blocks of one section as records that can be read alone: a "these are:" line goes with each item
 * of the list it opens, and a label or a stray half line with the block it belongs to.
 */
function joinBlocks(blocks: MemoryBlock[]): string[] {
  const out: string[] = [];
  let lead = "";
  let waiting = "";
  for (const [i, b] of blocks.entries()) {
    const next = blocks[i + 1];
    if (!b.bullet) lead = "";
    if (!b.bullet && next && b.text.endsWith(":") && b.text.length <= 200) {
      if (next.bullet) lead = `${waiting}${b.text} `;
      else waiting += `${b.text}\n`;
      if (next.bullet) waiting = "";
      continue;
    }
    const partial = ownWords(b.text) < 2 || (!b.bullet && (LABEL_RE.test(b.text) || ownWords(b.text) < 8));
    if (partial && out.length > 0) out[out.length - 1] += `\n${b.text}`;
    else if (partial && next) waiting += `${b.text}\n`;
    else {
      out.push(`${waiting}${lead}${b.text}`);
      waiting = "";
    }
  }
  if (waiting) out.push(waiting.trim());
  return out;
}

/**
 * Splits a Markdown memory file into records by headings, list items and paragraphs, and flags the
 * sensitive ones for rejection. An item keeps its continuation lines, nested items and code.
 * `title` says what the whole file is about; every record carries it.
 */
export function parseMemoryCandidatesFromMarkdown(
  markdown: string,
  source: string = "MEMORY.md",
  title: string = ""
): MemoryMigrationCandidate[] {
  const candidates: MemoryMigrationCandidate[] = [];
  let heading = "";
  let blocks: MemoryBlock[] = [];
  let fence = "";
  let blank = true;

  const flushSection = () => {
    const about = [title, heading].filter(Boolean).join(" › ");
    for (const text of joinBlocks(blocks)) {
      // Only links to other notes: the notes themselves are imported.
      if (text.length < 8 || ownWords(text) < 2) continue;
      const content = about ? `[${about}] ${text}` : text;
      candidates.push({
        category: inferCategory(about, text),
        scope: "global",
        content,
        source,
        rejectedReason: detectSensitiveMemoryContent(content)
      });
    }
    blocks = [];
    blank = true;
  };

  for (const rawLine of markdown.replace(/\r\n/g, "\n").split("\n")) {
    const trimmed = rawLine.trim();
    const last = blocks[blocks.length - 1];

    const fenceMark = /^(`{3,}|~{3,})/.exec(trimmed)?.[1];
    if (fence || fenceMark) {
      if (last) last.text += `\n${rawLine.trimEnd()}`;
      else blocks.push({ bullet: false, indent: 0, text: rawLine.trimEnd() });
      if (!fence) fence = fenceMark!;
      else if (trimmed.startsWith(fence) && trimmed.replace(/^[`~]+/, "") === "") fence = "";
      blank = false;
      continue;
    }
    if (trimmed === AGENT_BRAIN_RULE_START || trimmed === AGENT_BRAIN_RULE_END) continue;
    if (trimmed === "" || /^([-*_])(\s*\1){2,}$/.test(trimmed)) {
      blank = true;
      continue;
    }

    const headingMatch = /^#{1,6}\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flushSection();
      heading = headingMatch[1]!.trim();
      continue;
    }

    const indent = rawLine.length - rawLine.trimStart().length;
    const bulletMatch = /^(?:[-*+]|\d+[.)])\s+(.+)$/.exec(trimmed);
    const inside = last?.bullet === true && indent >= last.indent + 2;
    if (bulletMatch && !inside) blocks.push({ bullet: true, indent, text: bulletMatch[1]!.trim() });
    else if (last && (inside || !blank)) {
      // A table row or nested item keeps its line; the rest of a sentence does not.
      last.text += `${bulletMatch || blank || trimmed.startsWith("|") ? "\n" : " "}${trimmed}`;
    } else blocks.push({ bullet: false, indent: 0, text: trimmed });
    blank = false;
  }

  flushSection();
  return candidates;
}

/** Above this a file is split; the agent is shown whole records of this size (lessons). */
const WHOLE_NOTE_CHARS = 2500;

/**
 * Records of one memory file. A note with frontmatter (`name`, `description`: Claude Code's own memory
 * format) holds one fact, so it stays one record when it is short enough.
 */
export function memoryCandidatesFromNote(
  body: string,
  source: string,
  title: string
): MemoryMigrationCandidate[] {
  const text = body.trim();
  const content = `[${title}] ${text}`;
  if (title && ownWords(text) >= 2 && content.length <= WHOLE_NOTE_CHARS && !detectSensitiveMemoryContent(content)) {
    return [{ category: inferCategory(title, ""), scope: "global", content, source, rejectedReason: null }];
  }
  return parseMemoryCandidatesFromMarkdown(body, source, title);
}
