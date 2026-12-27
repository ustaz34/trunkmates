import { say } from "@agent-brain/shared";

export interface Secret {
  name: string;
  value: string;
}

const EVERYDAY = /^(?:production|development|staging|localhost|postgres|undefined|disabled|enabled|-?[\d.]{1,10})$/i;

/** Short values and everyday words would be crossed out all over an output without protecting anything. */
export function worthHiding(value: string): boolean {
  if (value.length < 8 || EVERYDAY.test(value)) return false;
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) return true;
  const url = new URL(value);
  return Boolean(url.username || url.password || url.search || url.hash || url.pathname !== "/");
}

/** What a value looks like in the middle of a longer base64 text, whichever of the three places it starts at. */
function insideBase64(value: Buffer): string[] {
  return [0, 1, 2].map((before) => {
    const all = Buffer.concat([Buffer.alloc(before), value]).toString("base64").replace(/=+$/, "");
    // The first and the last character also hold bits of the neighbours.
    return all.slice(before === 0 ? 0 : before + 1, (value.length + before) % 3 === 0 ? undefined : -1);
  });
}

function formsOf(value: string): string[] {
  const bytes = Buffer.from(value);
  const b64 = insideBase64(bytes);
  const lines = value.includes("\n") ? value.split(/\r?\n/).filter((l) => l.length >= 8 && !l.startsWith("-----")) : [];
  return [
    value,
    value.trimEnd(),
    value.replace(/\r?\n/g, "\r\n"),
    JSON.stringify(value).slice(1, -1),
    encodeURIComponent(value),
    new URLSearchParams({ v: value }).toString().slice(2),
    bytes.toString("hex"),
    bytes.toString("hex").toUpperCase(),
    bytes.toString("base64"),
    bytes.toString("base64url"),
    ...b64,
    ...b64.map((b) => b.replaceAll("+", "-").replaceAll("/", "_")),
    ...lines
  ];
}

/**
 * Crosses the values out of a stream. It works on bytes (as latin1 text, one character each), so output that
 * is no text comes through unchanged. The end of a chunk that could be the beginning of a value waits for the next.
 */
export class Masker {
  private readonly names = new Map<string, string>();
  /** Longest first. */
  private readonly forms: string[];
  /** The forms by how they begin: a long key would otherwise be compared at thousands of places. */
  private readonly byStart = new Map<string, string[]>();
  /** The first two bytes of every form: almost every place of an output is passed over with this alone. */
  private readonly begins = new Uint8Array(65536);
  private rest = "";

  constructor(secrets: Secret[]) {
    for (const { name, value } of secrets) {
      if (!worthHiding(value)) continue;
      for (const form of formsOf(value)) {
        const bytes = Buffer.from(form).toString("latin1");
        if (bytes.length >= 8 && !this.names.has(bytes)) this.names.set(bytes, name);
      }
    }
    this.forms = [...this.names.keys()].sort((a, b) => b.length - a.length);
    for (const f of this.forms) {
      const start = f.slice(0, 4);
      const alike = this.byStart.get(start);
      if (alike) alike.push(f);
      else this.byStart.set(start, [f]);
      this.begins[(f.charCodeAt(0) << 8) | f.charCodeAt(1)] = 1;
    }
  }

  push(chunk: Buffer): Buffer {
    if (this.forms.length === 0) return chunk;
    this.rest += chunk.toString("latin1");
    return this.take(this.couldBegin(this.rest));
  }

  end(): Buffer {
    return this.take(this.rest.length);
  }

  /** The values that could begin at this place. A pattern of them all would be too large for a RegExp, whose error shows it. */
  private alike(text: string, at: number): string[] | undefined {
    if (!this.begins[(text.charCodeAt(at) << 8) | text.charCodeAt(at + 1)]) return undefined;
    return this.byStart.get(text.slice(at, at + 4));
  }

  /** Where the longest end of the text starts that a value could begin with. */
  private couldBegin(text: string): number {
    const longest = this.forms[0]!.length;
    for (let at = Math.max(0, text.length - longest + 1); at < text.length; at++) {
      const alike = text.length - at < 4 ? this.forms : this.alike(text, at);
      if (!alike) continue;
      const tail = text.slice(at);
      if (alike.some((f) => f.length > tail.length && f.startsWith(tail))) return at;
    }
    return text.length;
  }

  /** Gives out everything up to `until`, and what a value that starts before it still covers. */
  private take(until: number): Buffer {
    let out = "";
    let from = 0;
    for (let at = 0; at < until; ) {
      const found = this.alike(this.rest, at)?.find((f) => this.rest.startsWith(f, at));
      if (found === undefined) {
        at++;
        continue;
      }
      const name = this.names.get(found)!;
      out += this.rest.slice(from, at) + Buffer.from(say(`[gizli: ${name}]`, `[hidden: ${name}]`)).toString("latin1");
      from = at = at + found.length;
    }
    if (from < until) {
      out += this.rest.slice(from, until);
      from = until;
    }
    this.rest = this.rest.slice(from);
    return Buffer.from(out, "latin1");
  }
}
