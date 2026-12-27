import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type Key, emitKeypressEvents } from "node:readline";
import {
  type AgentBrainConfig,
  type OpenVault,
  VAULT_KEY_ENV,
  VAULT_MAX_VALUE_BYTES,
  envEntries,
  envLine,
  isVaultKey,
  newVaultKey,
  newVaultSalt,
  openVault,
  parseEnv,
  plural,
  say,
  vaultRefuses
} from "@agent-brain/shared";
import { AgentBrainApiError, type BrainClient } from "./client.js";
import { tryRunGit } from "./git.js";
import { plainText } from "./resume-text.js";
import type { Secret } from "./vault-mask.js";
import { runWithSecrets } from "./vault-run.js";

export interface VaultCommand {
  client: BrainClient;
  config: AgentBrainConfig;
  args: string[];
  flags: Record<string, string | boolean>;
  /** What stood after `--`. */
  command?: string[];
  /** Where the user is; file names are meant from there. */
  cwd: string;
}

const log = (text: string) => console.log(`[trunkmates] ${text}`);
const inCloud = () => process.env.CLAUDE_CODE_REMOTE === "true";

/** `vault run` tells the command which values it was given, for a script in it that says `vault run` again. */
const GIVEN_ENV = "AGENT_BRAIN_VAULT_GIVEN";

/** This session cannot open the vault; everything else that goes wrong is another error. */
class NoKey extends Error {}

export const vaultKeysPath = (home: string = os.homedir()): string => path.join(home, ".agent-brain", "vault-keys.json");

function savedKeys(): Record<string, string> {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(vaultKeysPath(), "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, string>) : {};
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    // The message of JSON.parse shows a piece of the file, which can be a piece of a key.
    const why = err instanceof SyntaxError ? say("geçerli JSON değil", "it is no valid JSON") : (err as Error).message;
    // Written over, a file that only has a typing error would take every other key with it.
    throw new Error(say(
      `${vaultKeysPath()} okunamadı (${why}); kasa anahtarların orada, düzelt ya da başka yere taşı.`,
      `${vaultKeysPath()} could not be read (${why}); your vault keys are in it, repair it or move it away.`
    ));
  }
}

/** For the owner of the computer alone (on Windows the folder of the user is); one command at a time, never half written. */
export function changeKeys(change: (keys: Record<string, string>) => void): void {
  const file = vaultKeysPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  for (const since = Date.now(); ; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)) {
    try {
      fs.writeFileSync(lock, "", { flag: "wx" });
      break;
    } catch (err) {
      // Windows says EPERM while the other one is just removing it, and also where nobody may write.
      if (!["EEXIST", "EPERM"].includes((err as NodeJS.ErrnoException).code ?? "") || Date.now() - since > 10_000) throw err;
      // Held for milliseconds; after seconds whoever held it is gone.
      const held = fs.statSync(lock, { throwIfNoEntry: false });
      if (held && Date.now() - held.mtimeMs > 5000) fs.rmSync(lock, { force: true });
    }
  }
  try {
    const keys = savedKeys();
    change(keys);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(keys, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/** The salt is in the name: a vault that was deleted and made anew has another key. */
const slot = (projectId: string, salt: string) => `${projectId} ${salt}`;

/** Text, or null for bytes that are none: read as if they were, they would come out as other characters. */
function utf8(bytes: Buffer): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

function readEnvFile(file: string, name: string): string {
  const text = utf8(fs.readFileSync(file));
  if (text === null) throw new Error(say(
    `${name} UTF-8 metin değil (Windows PowerShell'in '>' işareti UTF-16 yazar). UTF-8 olarak kaydet; hiçbir şey yapılmadı.`,
    `${name} is not UTF-8 text (the '>' of Windows PowerShell writes UTF-16). Save it as UTF-8; nothing was done.`
  ));
  return text;
}

/**
 * What a person types or pastes, up to Enter. A pasted key of many lines arrives at once: the Enter that
 * ends the answer is the one after which nothing more comes.
 */
export function hiddenInput(from: NodeJS.ReadableStream & { setRawMode?: (on: boolean) => unknown }, quietMs = 150): Promise<string> {
  return new Promise((resolve, reject) => {
    let typed: string[] = [];
    let last = "";
    let quiet: NodeJS.Timeout | undefined;
    const done = (stopped: boolean) => {
      clearTimeout(quiet);
      from.off("keypress", onKey);
      from.off("end", gone);
      from.setRawMode?.(false);
      from.pause();
      if (stopped) reject(new Error(say("Vazgeçildi, hiçbir şey yazılmadı.", "Stopped, nothing was written.")));
      else resolve(typed.join("").replace(/\n$/, ""));
    };
    const gone = () => done(true);
    const onKey = (char: string | undefined, key: Key) => {
      clearTimeout(quiet);
      const before = last;
      last = key.name ?? "";
      if (key.ctrl && key.name === "c") return done(true);
      if (key.name === "return" || key.name === "enter") {
        if (!(key.name === "enter" && before === "return")) typed.push("\n");
        quiet = setTimeout(() => done(false), quietMs);
      } else if (key.name === "backspace") typed = typed.slice(0, -1);
      else if (key.ctrl && key.name === "u") typed = [];
      else if (char !== undefined && !key.ctrl) typed.push(char);
    };
    emitKeypressEvents(from);
    from.setRawMode?.(true);
    from.on("keypress", onKey);
    from.on("end", gone);
    from.resume();
  });
}

/** Standard input to its end, or typed in by a person without being shown. */
async function secretInput(what: string): Promise<string> {
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(c as Buffer);
    const text = utf8(Buffer.concat(chunks));
    if (text === null) throw new Error(say(
      "Gelen değer UTF-8 metin değil; bir ortam değişkeni yalnız metin taşır. Bir dosyanın içeriğiyse önce base64'e çevir. Hiçbir şey yazılmadı.",
      "The value that came is not UTF-8 text, and an environment variable holds only text. If it is a file, turn it into base64 first. Nothing was written."
    ));
    return text.replace(/^\uFEFF/, "").replace(/\r?\n$/, "");
  }
  process.stderr.write(what);
  try {
    return await hiddenInput(process.stdin);
  } finally {
    process.stderr.write("\n");
  }
}

const onDashboard = (c: VaultCommand) => `${c.client.baseUrl}/?project=${encodeURIComponent(c.config.projectId)}`;

function howToMakeOne(c: VaultCommand): string {
  return inCloud() ? say(
    `Kullanıcı panoda kurar (${onDashboard(c)}, Kasa), anahtarını bulut ortamının ayarlarına ${VAULT_KEY_ENV} adıyla ekler ve yeni oturum açar.`,
    `The user makes it on the dashboard (${onDashboard(c)}, Vault), adds its key to the settings of the cloud environment as ${VAULT_KEY_ENV} and starts a new session.`
  ) : say(
    `Kurmak için panodaki Kasa (${onDashboard(c)}) ya da: trunkmates vault create`,
    `To make one: Vault on the dashboard (${onDashboard(c)}), or trunkmates vault create`
  );
}

/** Where a person puts the key, for a session that has none. */
function whereTheKeyGoes(): string {
  return inCloud() ? say(
    `Bulut oturumunda: kullanıcı, şifre yöneticisindeki anahtarı claude.ai/code'daki bulut ortamının ayarlarına ${VAULT_KEY_ENV} adıyla ekler ve yeni oturum açar.`,
    `In a cloud session: the user takes the key from their password manager, adds it to the settings of the cloud environment at claude.ai/code as ${VAULT_KEY_ENV} and starts a new session.`
  ) : say(
    `Anahtarı bir ekip arkadaşından ya da kendi şifre yöneticinden al, kendi terminalinde şunu çalıştır: trunkmates vault key. (Bulut ortamında: ${VAULT_KEY_ENV} değişkeni.)`,
    `Get the key from a teammate or from your password manager and run this in a terminal of your own: trunkmates vault key. (In a cloud environment: the variable ${VAULT_KEY_ENV}.)`
  );
}

async function theVault(c: VaultCommand) {
  const vault = await c.client.getVault();
  if (!vault) throw new Error(`${say("Bu projenin kasası yok.", "This project has no vault.")} ${howToMakeOne(c)}`);
  return vault;
}

interface Opened {
  vault: OpenVault;
  salt: string;
  secrets: Secret[];
  /** Names whose value cannot be opened any more; only who needs one of them is stopped by it. */
  damaged: string[];
}

/** The vault with its values, or an error that says which key did not fit and where the right one goes. */
async function opened(c: VaultCommand, given?: string): Promise<Opened> {
  const { salt } = await theVault(c);
  const saved = given ? undefined : savedKeys()[slot(c.config.projectId, salt)];
  const fromEnv = process.env[VAULT_KEY_ENV]?.trim();
  const key = given ?? saved ?? fromEnv;
  const source = given ? say("Verdiğin anahtar", "The key you gave") : saved ? vaultKeysPath() : VAULT_KEY_ENV;
  if (!key) throw new NoKey(say(
    `Kasanın anahtarı bu oturumda yok (${VAULT_KEY_ENV}). ${whereTheKeyGoes()}`,
    `This session does not have the key of the vault (${VAULT_KEY_ENV}). ${whereTheKeyGoes()}`
  ));
  const { length } = key;
  if (!isVaultKey(key)) throw new Error(say(
    `${source}: bu bir kasa anahtarı değil. Anahtar abv_ ile başlar ve 68 karakterdir; eksik kopyalanmış olabilir (gelen: ${length} karakter).`,
    `${source}: this is not a vault key. A key begins with abv_ and has 68 characters; part of it may be missing (this one has ${length}).`
  ));
  const vault = await openVault(key, salt);
  let sealed: Array<{ name: string; sealed: string }>;
  try {
    sealed = await c.client.sealedValues(vault.access);
  } catch (err) {
    if (err instanceof AgentBrainApiError && err.code === "vault_key") throw new Error(say(
      `${source} '${c.config.projectId}' projesinin kasasını açmıyor: başka bir projenin anahtarı ya da kasa yeniden kurulmuş. ${whereTheKeyGoes()}`,
      `${source} does not open the vault of '${c.config.projectId}': it belongs to another project, or the vault was made anew. ${whereTheKeyGoes()}`
    ));
    throw err;
  }
  // The brain takes no such name, but an imported backup may bring one.
  const refused = sealed.filter((s) => vaultRefuses(s.name)).map((s) => s.name);
  if (refused.length > 0) {
    // What is no name could be a sentence for the agent that reads this: it is counted, not shown.
    const names = refused.filter((n) => vaultRefuses(n) !== "bad_name");
    const rest = refused.length - names.length;
    console.error(say(
      `[trunkmates] Kasada olmaması gereken adlar kullanılmadı: ${[...names, ...(rest ? [`${rest} ad daha`] : [])].join(", ")}`,
      `[trunkmates] Not used, because they have no place in a vault: ${[...names, ...(rest ? [`${rest} more`] : [])].join(", ")}`
    ));
  }
  const values = await Promise.all(sealed.filter((s) => !refused.includes(s.name)).map(async ({ name, sealed: text }) => ({ name, value: await vault.open(name, text).catch(() => null) })));
  return {
    vault,
    salt,
    secrets: values.flatMap(({ name, value }) => (value === null ? [] : [{ name, value }])),
    damaged: values.filter((v) => v.value === null).map((v) => v.name)
  };
}

const damagedText = (names: string[]): string => say(
  `Kasadaki değeri bozulmuş, açılamıyor: ${names.join(", ")}. Yeniden yazılır: trunkmates vault set AD --replace`,
  `Damaged in the vault and cannot be opened: ${names.join(", ")}. To set it again: trunkmates vault set NAME --replace`
);

/** For the doctor: can this computer use the vault? null where the project has none. */
export async function vaultHealth(c: VaultCommand): Promise<{ ok: boolean; text: string } | null> {
  if (!(await c.client.getVault())) return null;
  try {
    const { secrets, damaged } = await opened(c);
    if (damaged.length > 0) return { ok: false, text: damagedText(damaged) };
    return { ok: true, text: say(`${secrets.length} şifre, anahtarı bu bilgisayarda`, `${plural(secrets.length, "secret")}, and this computer has the key`) };
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : String(err) };
  }
}

/** `A,B`, which PowerShell hands on as `A B`. */
const listed = (flag: string | boolean | undefined): string[] => (typeof flag === "string" ? flag.split(/[\s,]+/).filter(Boolean) : []);

function chosen({ secrets, damaged }: Opened, only: string[]): Secret[] {
  const unknown = only.filter((n) => !damaged.includes(n) && !secrets.some((s) => s.name === n));
  if (unknown.length > 0) throw new Error(say(
    `Kasada yok: ${unknown.join(", ")}. Hiçbir şey yapılmadı.`,
    `Not in the vault: ${unknown.join(", ")}. Nothing was done.`
  ));
  const broken = damaged.filter((n) => only.length === 0 || only.includes(n));
  if (broken.length > 0) throw new Error(damagedText(broken));
  return only.length > 0 ? secrets.filter((s) => only.includes(s.name)) : secrets;
}

async function list(c: VaultCommand): Promise<void> {
  const vault = await c.client.getVault();
  const line = (text: string) => plainText(text).replace(/\s+/g, " ");
  if (!vault) return log(`${say("Bu projenin henüz kasası yok.", "This project has no vault yet.")} ${howToMakeOne(c)}`);
  const width = Math.max(0, ...vault.items.map((i) => i.name.length));
  for (const i of vault.items) console.log(`${line(i.name).padEnd(width)}  ${new Date(i.updated_at).toISOString().slice(0, 10)}${i.changed_by ? `  ${line(i.changed_by)}` : ""}`);
  if (vault.items.length === 0) log(say("Kasa boş.", "The vault is empty."));
  const names = new Set(vault.items.map((i) => i.name));
  const missing = c.config.requiredEnv.map((e) => (typeof e === "string" ? e : e.name)).filter((n) => !names.has(n) && !process.env[n]);
  if (missing.length > 0) log(say(
    `Projenin istediği ama ne kasada ne bu oturumda olan: ${missing.join(", ")}. Kullanıcı panodaki Kasa'ya ekler: ${onDashboard(c)}`,
    `Needed by the project, but neither in the vault nor in this session: ${missing.join(", ")}. The user adds it in the Vault of the dashboard: ${onDashboard(c)}`
  ));
  const key = savedKeys()[slot(c.config.projectId, vault.salt)] || process.env[VAULT_KEY_ENV];
  log(key ? say("Kullanmak için: trunkmates vault run -- <komut>", "To use them: trunkmates vault run -- <command>") : say(
    `Kasanın anahtarı bu oturumda yok. ${whereTheKeyGoes()}`,
    `This session does not have the key of the vault. ${whereTheKeyGoes()}`
  ));
}

async function create(c: VaultCommand): Promise<void> {
  if (inCloud()) throw new Error(say(
    `Bulut oturumunda kasa kurulmaz: anahtarın tek kopyası bu makineyle birlikte silinirdi. ${howToMakeOne(c)}`,
    `A vault is not made in a cloud session: the only copy of its key would go away with this machine. ${howToMakeOne(c)}`
  ));
  if (await c.client.getVault()) throw new Error(say(
    "Bu projenin kasası zaten var. Anahtarını ekip arkadaşından ya da şifre yöneticinden al: trunkmates vault key",
    "This project already has a vault. Get its key from a teammate or from your password manager: trunkmates vault key"
  ));
  const key = newVaultKey();
  const salt = newVaultSalt();
  const mine = slot(c.config.projectId, salt);
  // Kept before the vault exists: an answer that got lost on the way must not leave a vault nobody can open.
  changeKeys((keys) => { keys[mine] = key; });
  try {
    await c.client.createVault({ salt, access: (await openVault(key, salt)).access });
  } catch (err) {
    // An error on the way back can come after the vault was stored: the brain is asked. Without an answer the key stays.
    const there = await c.client.getVault().catch(() => undefined);
    if (there?.salt !== salt) {
      if (there !== undefined && err instanceof AgentBrainApiError && err.status !== null) changeKeys((keys) => { delete keys[mine]; });
      throw err;
    }
  }
  log(say(
    `Kasa kuruldu. Anahtarı bu bilgisayarda: ${vaultKeysPath()}`,
    `The vault is there. Its key is on this computer: ${vaultKeysPath()}`
  ));
  log(say(
    `Kullanıcı anahtarı kendi terminalinde 'trunkmates vault key --show' ile görüp şifre yöneticisine kaydetmeli: kaybolursa kasayı kimse açamaz, Trunkmates de. Anahtarı alan ekip arkadaşı 'trunkmates vault key' ile kaydeder; bulut ortamına ${VAULT_KEY_ENV} adıyla eklenir.`,
    `The user has to see the key with 'trunkmates vault key --show' in a terminal of their own and keep it in their password manager: if it is lost nobody can open the vault, not even Trunkmates. A teammate who is given it saves it with 'trunkmates vault key'; a cloud environment gets it as ${VAULT_KEY_ENV}.`
  ));
}

async function key(c: VaultCommand): Promise<void> {
  if (c.flags.show) {
    if (!process.stdout.isTTY) throw new Error(say(
      "Anahtar yalnız bir insanın terminalinde gösterilir; buradan okunursa bir sohbette kalabilir. Kullanıcı bu komutu kendi terminalinde çalıştırır.",
      "The key is shown only in the terminal of a person; read from here it could stay in a conversation. The user runs this command in a terminal of their own."
    ));
    const { salt } = await theVault(c);
    const found = savedKeys()[slot(c.config.projectId, salt)] ?? process.env[VAULT_KEY_ENV];
    if (!found) throw new Error(say("Bu bilgisayarda bu kasanın anahtarı yok.", "This computer does not have the key of this vault."));
    console.log(found);
    return;
  }
  if (inCloud()) throw new Error(whereTheKeyGoes());
  await theVault(c);
  const given = (await secretInput(say("Kasanın anahtarı (yazarken görünmez): ", "Key of the vault (not shown while you type): "))).trim();
  if (!given) throw new Error(say("Anahtar gelmedi.", "No key came."));
  const { salt, secrets } = await opened(c, given);
  changeKeys((keys) => { keys[slot(c.config.projectId, salt)] = given; });
  log(say(
    `Anahtar kaydedildi (${vaultKeysPath()}); kasadaki ${secrets.length} şifreyi açıyor.`,
    `The key was saved (${vaultKeysPath()}); it opens the ${plural(secrets.length, "secret")} in the vault.`
  ));
}

async function set(c: VaultCommand, names: string[]): Promise<void> {
  const from = typeof c.flags.from === "string" ? c.flags.from : null;
  if (names.some((n) => n.includes("=")) || (!from && names.length !== 1)) throw new Error(names.length > 0 ? say(
    "Değer komutun içine yazılmaz (terminal geçmişinde kalır): 'trunkmates vault set AD' değeri sorar ya da standart girdiden okur, --from .env bütün bir dosyayı alır. Hiçbir şey yazılmadı.",
    "A value is not given as an argument (it would stay in the history of the shell): 'trunkmates vault set NAME' asks for it or reads it from standard input, --from .env takes a whole file. Nothing was written."
  ) : say(
    "Kullanım: trunkmates vault set AD | --from .env [AD …]",
    "Usage: trunkmates vault set NAME | --from .env [NAME …]"
  ));
  const refuse = (n: string): string | null => {
    const why = vaultRefuses(n);
    return why === "own_key" ? say(`${n} beynin kendi anahtarıdır, kasaya konmaz`, `${n} is a key of the brain itself and does not go into the vault`)
      : why === "steers" ? say(`${n} programların neyi yükleyeceğini belirler; kasada olsaydı onu kullanan her bilgisayarda etkili olurdu`, `${n} decides what programs load; in the vault it would act on every computer that uses it`)
      : why ? say("Verilen ad bir ortam değişkeni adı değil (harf, rakam ve _)", "The name you gave is none for an environment variable (letters, digits and _)") : null;
  };
  for (const n of names) {
    const why = refuse(n);
    if (why) throw new Error(why);
  }
  const { vault, secrets, damaged } = await opened(c);
  let items: Secret[];
  if (from) {
    const all = parseEnv(readEnvFile(path.resolve(c.cwd, from), from));
    const absent = names.filter((n) => !all.some((s) => s.name === n));
    if (absent.length > 0) throw new Error(say(`${from} içinde yok: ${absent.join(", ")}`, `Not in ${from}: ${absent.join(", ")}`));
    const wanted = names.length > 0 ? all.filter((s) => names.includes(s.name)) : all;
    items = wanted.filter((s) => s.value !== "" && !refuse(s.name));
    const left = wanted.filter((s) => !items.includes(s)).map((s) => s.name);
    if (left.length > 0) log(say(`Alınmadı (boş, beynin kendi anahtarı, programları yönlendiren bir ad ya da değişken adı değil): ${left.join(", ")}`, `Left out (empty, a key of the brain itself, a name that steers programs, or none for a variable): ${left.join(", ")}`));
  } else {
    const value = await secretInput(say(`${names[0]} (yazarken görünmez): `, `${names[0]} (not shown while you type): `));
    if (!value) throw new Error(say(
      `${names[0]} için değer gelmedi. Değeri bilen kullanıcıysa panodaki Kasa'ya ekler: ${onDashboard(c)}`,
      `No value came for ${names[0]}. If it is the user who knows it, they add it in the Vault of the dashboard: ${onDashboard(c)}`
    ));
    items = [{ name: names[0]!, value }];
  }
  for (const i of items) {
    if (i.value.includes("\0")) throw new Error(say(`${i.name}: bir ortam değişkeni bu değeri taşıyamaz (sıfır baytı içeriyor).`, `${i.name}: an environment variable cannot hold this value (it has a zero byte).`));
    if (Buffer.byteLength(i.value) > VAULT_MAX_VALUE_BYTES) throw new Error(say(`${i.name}: değer çok büyük (en çok ${VAULT_MAX_VALUE_BYTES / 1024} KB).`, `${i.name}: the value is too large (${VAULT_MAX_VALUE_BYTES / 1024} KB at most).`));
  }
  const now = new Map<string, string | null>([...secrets.map((s) => [s.name, s.value] as const), ...damaged.map((n) => [n, null] as const)]);
  const changed = items.filter((i) => now.get(i.name) !== i.value);
  const over = changed.filter((i) => now.has(i.name)).map((i) => i.name);
  if (over.length > 0 && !c.flags.replace) throw new Error(say(
    `Kasada başka bir değerle zaten var: ${over.join(", ")}. Hiçbir şey yazılmadı; üzerine yazmak için --replace ekle.`,
    `Already in the vault with another value: ${over.join(", ")}. Nothing was written; add --replace to write over it.`
  ));
  if (changed.length === 0) return log(items.length === 0 ? say("Yazılacak şifre yok.", "No secret to write.") : say("Kasada zaten aynıları var.", "The vault has the same values already."));
  const { saved } = await c.client.putVaultItems(vault.access, {
    items: await Promise.all(changed.map(async (i) => ({ name: i.name, sealed: await vault.seal(i.name, i.value) }))),
    ...(over.length > 0 ? { replace: true } : {}),
    by: process.env.AGENT_BRAIN_MACHINE || os.hostname()
  });
  log(say(`Kasaya yazıldı: ${saved.join(", ")}`, `Written to the vault: ${saved.join(", ")}`));
}

async function pull(c: VaultCommand): Promise<void> {
  const secrets = chosen(await opened(c), listed(c.flags.only));
  const name = typeof c.flags.to === "string" ? c.flags.to : ".env";
  const file = path.resolve(c.cwd, name);
  if (tryRunGit(["check-ignore", "-q", "--", file], c.cwd) === null) throw new Error(say(
    `${name} yazılmadı: git bu dosyayı yok saymıyor, şifreler bir commit'e girebilirdi. Önce .gitignore dosyasına ekle.`,
    `${name} was not written: git does not ignore this file, and the secrets could end up in a commit. Add it to .gitignore first.`
  ));
  const old = fs.existsSync(file) ? readEnvFile(file, name) : "";
  const eol = old.includes("\r\n") ? "\r\n" : "\n";
  const own = new Map(parseEnv(old).map((s) => [s.name, s.value]));
  const differs = secrets.filter((s) => own.has(s.name) && own.get(s.name) !== s.value);
  const write = secrets.filter((s) => !own.has(s.name) || (c.flags.replace && differs.includes(s)));
  const lines = new Map<string, string>();
  const unwritable: string[] = [];
  for (const s of write) {
    const line = envLine(s.name, s.value);
    if (line === null) unwritable.push(s.name);
    else lines.set(s.name, line.replaceAll("\n", eol));
  }
  let text = old;
  for (const [n, line] of lines) if (own.has(n)) text = withValue(text, n, line);
  const added = [...lines].filter(([n]) => !own.has(n)).map(([, line]) => line);
  if (added.length > 0) text = text + (text && !text.endsWith("\n") ? eol : "") + added.join(eol) + eol;
  if (text !== old) {
    // A file that was there keeps its mode: with secrets in it, it is for its owner alone.
    if (fs.existsSync(file)) fs.chmodSync(file, fs.statSync(file).mode & 0o700);
    fs.writeFileSync(file, text, { mode: 0o600 });
    log(say(`${name} dosyasına yazıldı: ${[...lines.keys()].join(", ")}`, `Written to ${name}: ${[...lines.keys()].join(", ")}`));
  } else log(say(`${name} dosyasında eksik yok.`, `Nothing is missing in ${name}.`));
  if (differs.length > 0 && !c.flags.replace) log(say(
    `Sende başka bir değerle duran, dokunulmadı: ${differs.map((s) => s.name).join(", ")} (kasadakini almak için --replace)`,
    `Yours differ and were left alone: ${differs.map((s) => s.name).join(", ")} (--replace takes the vault's)`
  ));
  if (unwritable.length > 0) log(say(
    `Bir .env dosyasına yazılamayan değer: ${unwritable.join(", ")}. Bunlar için: trunkmates vault run -- <komut>`,
    `No .env file can hold the value of ${unwritable.join(", ")}. For these: trunkmates vault run -- <command>`
  ));
}

/** The last entry of this name, which is the one that counts, gets the value of `line`; `export` and a comment stay. */
function withValue(text: string, name: string, line: string): string {
  const last = envEntries(text).filter((e) => e.name === name).at(-1);
  if (!last) return text;
  const after = /^[^\r\n]*/.exec(text.slice(last.to))![0];
  const comment = /^[ \t]*(?:#.*)?$/.test(after);
  return text.slice(0, last.from) + line.slice(name.length + 1) + text.slice(last.to + (comment ? 0 : after.length));
}

/** The values the `vault run` around this one gave, where a script says `vault run` again. */
function givenAround(projectId: string): Secret[] {
  const [project, ...names] = (process.env[GIVEN_ENV] ?? "").split(" ");
  return project === projectId ? names.flatMap((name) => (process.env[name] === undefined ? [] : [{ name, value: process.env[name]! }])) : [];
}

async function valuesToRunWith(c: VaultCommand): Promise<Secret[]> {
  const only = listed(c.flags.only);
  try {
    return chosen(await opened(c), only);
  } catch (err) {
    // The key itself is not handed on to a command, so in a cloud session the inner one has none.
    const given = givenAround(c.config.projectId);
    if (!(err instanceof NoKey) || given.length === 0) throw err;
    const absent = only.filter((n) => !given.some((s) => s.name === n));
    if (absent.length > 0) throw new Error(say(
      `Bu komutu saran 'vault run' şunu vermemiş: ${absent.join(", ")}. Onun --only listesine ekle.`,
      `The 'vault run' around this command did not give it ${absent.join(", ")}. Add it to the --only of that one.`
    ));
    return only.length > 0 ? given.filter((s) => only.includes(s.name)) : given;
  }
}

async function run(c: VaultCommand): Promise<void> {
  if (!c.command?.length) throw new Error(say(
    "Kullanım: trunkmates vault run [--only AD,AD] -- <komut>. Komut -- işaretinden sonra gelir.",
    "Usage: trunkmates vault run [--only NAME,NAME] -- <command>. The command comes after --."
  ));
  const secrets = await valuesToRunWith(c);
  const api = process.env.BRAIN_API_KEY;
  process.exitCode = await runWithSecrets(c.command, secrets, {
    cwd: c.cwd,
    ...(api ? { hide: [{ name: "BRAIN_API_KEY", value: api }] } : {}),
    // `env` in a script would print it, and with it every value would be open.
    leaveOut: [VAULT_KEY_ENV],
    extra: { [GIVEN_ENV]: [c.config.projectId, ...secrets.map((s) => s.name)].join(" ") }
  });
}

export async function cmdVault(c: VaultCommand): Promise<void> {
  const [what = "list", ...names] = c.args;
  switch (what) {
    case "list": return list(c);
    case "create": return create(c);
    case "key": return key(c);
    case "set": return set(c, names);
    case "pull": return pull(c);
    case "run": return run(c);
    case "remove": {
      if (names.length === 0) throw new Error(say("Kullanım: trunkmates vault remove AD …", "Usage: trunkmates vault remove NAME …"));
      const { vault } = await opened(c);
      const { removed } = await c.client.removeVaultItems(vault.access, names);
      const absent = names.filter((n) => !removed.includes(n));
      if (removed.length > 0) log(say(`Kasadan silindi: ${removed.join(", ")}`, `Removed from the vault: ${removed.join(", ")}`));
      if (absent.length > 0) log(say(`Kasada yoktu: ${absent.join(", ")}`, `Was not in the vault: ${absent.join(", ")}`));
      return;
    }
    default:
      throw new Error(say(
        `'vault ${what}' yok. Olanlar: list, create, key, set, run, pull, remove. Yardım: trunkmates --help`,
        `There is no 'vault ${what}'. There are: list, create, key, set, run, pull, remove. Help: trunkmates --help`
      ));
  }
}
