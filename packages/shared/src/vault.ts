/**
 * The vault: what a project's agents need but must not be written anywhere in the open. The values are
 * sealed where they are typed in, on a computer or on the dashboard's page, and opened where they are
 * used. The brain keeps the sealed text and never gets the key.
 *
 * This file also runs in the browser (packages/dashboard/scripts/build.mjs copies its build): it imports nothing.
 */

/** Where a session finds the key; in a cloud session it is a setting of the environment. */
export const VAULT_KEY_ENV = "BRAIN_VAULT_KEY";
/** Shows the brain that the caller holds the key, without showing the key. */
export const VAULT_ACCESS_HEADER = "X-Vault-Access";
export const VAULT_MAX_ITEMS = 500;
/** A sealed value: 64 KB of text and what sealing adds to it. */
export const VAULT_MAX_SEALED = 90_000;
export const VAULT_MAX_VALUE_BYTES = 64 * 1024;

const PREFIX = "abv_";
/** In front of every sealed value: what was sent without sealing is told from it, and another way to seal could follow. */
const SEAL = "s1.";
const text = new TextEncoder();
const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));
const random = (n: number): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(n));

/** 256 random bits, not a password somebody thought of: a stolen copy of the vault cannot be guessed open. */
export const newVaultKey = (): string => PREFIX + hex(random(32));
export const newVaultSalt = (): string => hex(random(16));
export const isVaultKey = (key: unknown): key is string => typeof key === "string" && /^abv_[0-9a-f]{64}$/.test(key);

/** The nonce and the tag are always there, so even an empty value has 38 characters. */
export const isSealed = (sealed: string): boolean => /^s1\.[A-Za-z0-9+/]{38,}={0,2}$/.test(sealed);

export interface OpenVault {
  /** For VAULT_ACCESS_HEADER: the brain hands out and takes sealed values only with it. */
  access: string;
  seal(name: string, value: string): Promise<string>;
  /** Rejects when the value was sealed with another key, in another vault or under another name. */
  open(name: string, sealed: string): Promise<string>;
}

/** The salt is the vault's own, so one key may serve several projects without their values fitting each other. */
export async function openVault(key: string, salt: string): Promise<OpenVault> {
  if (!isVaultKey(key)) throw new Error("not a vault key");
  const base = await crypto.subtle.importKey("raw", fromHex(key.slice(PREFIX.length)), "HKDF", false, ["deriveKey", "deriveBits"]);
  const part = (info: string) => ({ name: "HKDF", hash: "SHA-256", salt: fromHex(salt), info: text.encode(`trunkmates vault ${info}`) });
  const aes = await crypto.subtle.deriveKey(part("seal"), base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const access = hex(new Uint8Array(await crypto.subtle.deriveBits(part("access"), base, 256)));
  return {
    access,
    async seal(name, value) {
      const iv = random(12);
      const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: text.encode(name) }, aes, text.encode(value)));
      let bin = String.fromCharCode(...iv);
      for (const b of body) bin += String.fromCharCode(b);
      return SEAL + btoa(bin);
    },
    async open(name, sealed) {
      if (!isSealed(sealed)) throw new Error("not a sealed value");
      const bytes = Uint8Array.from(atob(sealed.slice(SEAL.length)), (c) => c.charCodeAt(0));
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: text.encode(name) }, aes, bytes.subarray(12));
      return new TextDecoder("utf-8", { ignoreBOM: true }).decode(plain);
    }
  };
}

/** The keys to the brain itself: the first two open the vault, the third is the owner's and not for agents. */
const OWN_KEYS = new Set(["BRAIN_API_KEY", VAULT_KEY_ENV, "DASHBOARD_TOKEN"]);

/**
 * Names that decide which program runs, what it loads, or where this command sends its key. None is a secret,
 * and a value put into the vault in one session would run code on the computer of everybody who uses it.
 * These are the known ones; no list can be whole. What often holds a password stays allowed (PIP_INDEX_URL).
 */
const STEERS = new RegExp(`^(?:${[
  "PATH|PATHEXT|COMSPEC|SHELL|SHELLOPTS|BASHOPTS|BASH_ENV|BASH_FUNC.*|IFS|PS4|PROMPT_COMMAND|ZDOTDIR|HOME|USERPROFILE|SYSTEMROOT|WINDIR|PSMODULEPATH|XDG_(?:CONFIG|DATA)_(?:HOME|DIRS)",
  "LD_(?:PRELOAD|LIBRARY_PATH|AUDIT)|DYLD_.*|OPENSSL_(?:CONF|MODULES|ENGINES)|CURL_HOME|WGETRC",
  "CC|CXX|(?:GNU)?MAKEFLAGS|MAKEFILES|GO(?:FLAGS|ENV|ROOT|TOOLCHAIN)|RUSTC.*|RUST(?:DOC)?FLAGS|RUSTDOC|RUSTUP_.*|CARGO_(?:HOME|ENCODED_RUST(?:DOC)?FLAGS|BUILD_.*|TARGET_.*_(?:RUNNER|LINKER|RUSTFLAGS))",
  "CLASSPATH|DOTNET_(?:STARTUP_HOOKS|ADDITIONAL_DEPS|SHARED_STORE|ROOT(?:_.*)?)|COR(?:ECLR)?_(?:ENABLE_PROFILING|PROFILER.*)|(?:JAVA|MAVEN|GRADLE|SBT)_OPTS|MAVEN_ARGS|GRADLE_USER_HOME",
  "PYTEST_(?:ADDOPTS|PLUGINS)|(?:PIP|UV)_CONFIG_FILE|GEM_(?:HOME|PATH)|BUNDLE_(?:GEMFILE|PATH|CONFIG)|PHPRC|PHP_INI_SCAN_DIR",
  "NODE_(?:OPTIONS|PATH|EXTRA_CA_CERTS|TLS_REJECT_UNAUTHORIZED)|NPM_CONFIG_.*|YARN_(?:YARN_PATH|RC_FILENAME|PLUGINS)|BUN_OPTIONS",
  "PYTHON(?:PATH|HOME|STARTUP|INSPECT|USERBASE|EXECUTABLE|WARNINGS|BREAKPOINT)|PERL5?(?:OPT|LIB|DB)|RUBY(?:OPT|LIB)|(?:_|JDK_)?JAVA_(?:TOOL_)?OPTIONS",
  "GIT_(?:SSH|SSH_COMMAND|EXEC_PATH|CONFIG.*|ASKPASS|EDITOR|SEQUENCE_EDITOR|PAGER|EXTERNAL_DIFF|PROXY_COMMAND|TEMPLATE_DIR|DIR|WORK_TREE)|SSH_ASKPASS|EDITOR|VISUAL|(?:MAN)?PAGER|LESS(?:OPEN|CLOSE)|BROWSER",
  "AGENT_BRAIN_.*"
].join("|")})$`, "i");

/** Why a name has no place in the vault; case does not matter, as on Windows. */
export function vaultRefuses(name: string): "bad_name" | "own_key" | "steers" | null {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) return "bad_name";
  if (OWN_KEYS.has(name.toUpperCase())) return "own_key";
  return STEERS.test(name) ? "steers" : null;
}

export interface EnvEntry {
  name: string;
  value: string;
  /** Where the value is written, its quotes included. */
  from: number;
  to: number;
}

/** Every NAME=value of an .env file with its place in it. */
export function envEntries(s: string): EnvEntry[] {
  const found: EnvEntry[] = [];
  const start = /[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*=[ \t]*/y;
  const lineBreak = /[\r\n]/g;
  const lineEnd = (from: number) => {
    lineBreak.lastIndex = from;
    return lineBreak.exec(s)?.index ?? s.length;
  };
  for (let at = s.startsWith("\uFEFF") ? 1 : 0; at < s.length; ) {
    start.lastIndex = at;
    const m = start.exec(s);
    if (!m) {
      at = lineEnd(at) + 1;
      continue;
    }
    const from = start.lastIndex;
    const quote = s[from];
    let close = -1;
    if (quote === '"' || quote === "'" || quote === "`") {
      close = s.indexOf(quote, from + 1);
      const first = close;
      // Only in double quotes is a backslash sure to belong to the quote: 'C:\\dir\\' ends where its line ends.
      const goesOn = () => s[close - 1] === "\\" && (quote === '"' || !/^[ \t]*(?:#.*)?$/.test(s.slice(close + 1, lineEnd(close))));
      while (close > 0 && goesOn()) close = s.indexOf(quote, close + 1);
      if (close < 0) close = first;
    }
    if (close > 0) {
      const inside = s.slice(from + 1, close).replace(/\r\n?/g, "\n");
      found.push({ name: m[1]!, value: quote === '"' ? inside.replace(/\\n/g, "\n").replace(/\\r/g, "\r") : inside, from, to: close + 1 });
      at = lineEnd(close) + 1;
    } else {
      const end = lineEnd(from);
      const value = s.slice(from, end).split("#")[0]!.trimEnd();
      found.push({ name: m[1]!, value: value.trim(), from, to: from + value.length });
      at = end + 1;
    }
  }
  return found;
}

/**
 * NAME=value lines as dotenv and Node read them: quotes, values over several lines, comments, `export`;
 * of a name that comes twice the last. Names that are none for an environment variable (`my-key`) come
 * along; vaultRefuses tells them.
 */
export function parseEnv(source: string): Array<{ name: string; value: string }> {
  return [...new Map(envEntries(source).map((e) => [e.name, e.value]))].map(([name, value]) => ({ name, value }));
}

/** The line that gives this value back in every reader of .env files; null when there is none. */
export function envLine(name: string, value: string): string | null {
  if (/^[\w@%+=:,./-]*$/.test(value)) return `${name}=${value}`;
  if (value.includes("\r")) return null;
  // In front of the closing quote a backslash would keep it from closing.
  if (value.endsWith("\\")) return /[\s#'"`]/.test(value) ? null : `${name}=${value}`;
  if (!value.includes("'")) return `${name}='${value}'`;
  if (!/["\\]/.test(value)) return `${name}="${value}"`;
  return value.includes("`") ? null : `${name}=\`${value}\``;
}
