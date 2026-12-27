import { VAULT_MAX_ITEMS, plural, redactSecrets, say, vaultRefuses } from "@agent-brain/shared";
import { timingSafeTokenEquals } from "../security/auth.js";
import { BrainBackup } from "./backup.js";

/**
 * The secrets of a project, sealed where they were typed in. This object never sees a value or the key
 * (packages/shared/src/vault.ts): it keeps the sealed text and gives it only to who shows the proof of the
 * key. Names, times and who changed what are open to everybody who may ask the brain.
 */
export interface VaultItem {
  name: string;
  updated_at: number;
  changed_by: string | null;
}

type Refused = { ok: false; code: "no_vault" | "vault_key" | "exists" | "vault_full"; error: string; names?: string[] };

const sha256 = async (text: string): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, "0")).join("");

export class BrainVault extends BrainBackup {
  private storedVault(): { salt: string; access_sha256: string; created_at: number } | null {
    return this.ctx.storage.sql.exec<{ salt: string; access_sha256: string; created_at: number }>("SELECT salt, access_sha256, created_at FROM vault").toArray()[0] ?? null;
  }

  async getVault(input: { projectId: string }): Promise<{ salt: string; created_at: number; items: VaultItem[] } | null> {
    this.ensureProjectId(input.projectId);
    const vault = this.storedVault();
    if (!vault) return null;
    const items = this.ctx.storage.sql.exec<VaultItem & Record<string, SqlStorageValue>>("SELECT name, updated_at, changed_by FROM vault_items ORDER BY name").toArray();
    return { salt: vault.salt, created_at: vault.created_at, items };
  }

  async createVault(input: { projectId: string; salt: string; access: string }): Promise<{ ok: true } | Refused> {
    this.ensureProjectId(input.projectId);
    const hash = await sha256(input.access);
    if (this.storedVault()) return { ok: false, code: "exists", error: say(
      "Bu projenin zaten bir kasası var. Anahtarı kaybolduysa önce proje sahibi kasayı siler (pano, Kasa).",
      "This project already has a vault. If its key is lost, the project's owner deletes the vault first (dashboard, Vault)."
    ) };
    this.ctx.storage.sql.exec("INSERT INTO vault (id, salt, access_sha256, created_at) VALUES (1, ?, ?, ?)", input.salt, hash, Date.now());
    this.vaultChanged();
    return { ok: true };
  }

  async vaultValues(input: { projectId: string; access: string }): Promise<{ ok: true; items: Array<{ name: string; sealed: string }> } | Refused> {
    this.ensureProjectId(input.projectId);
    const refused = await this.withoutKey(input.access);
    if (refused) return refused;
    return { ok: true, items: this.ctx.storage.sql.exec<{ name: string; sealed: string }>("SELECT name, sealed FROM vault_items ORDER BY name").toArray() };
  }

  /** All of them or none; a name that is there already is written over only with `replace`. */
  async putVaultItems(input: { projectId: string; access: string; items: Array<{ name: string; sealed: string }>; replace?: boolean; by?: string }): Promise<
    { ok: true; saved: string[] } | Refused
  > {
    this.ensureProjectId(input.projectId);
    const refused = await this.withoutKey(input.access);
    if (refused) return refused;
    const sql = this.ctx.storage.sql;
    const known = new Set(sql.exec<{ name: string }>("SELECT name FROM vault_items").toArray().map((r) => r.name));
    const names = [...new Set(input.items.map((i) => i.name))];
    const there = names.filter((n) => known.has(n));
    if (there.length > 0 && !input.replace) return { ok: false, code: "exists", names: there, error: say(
      `Kasada zaten var: ${there.join(", ")}. Hiçbir şey yazılmadı; üzerine yazmak ayrıca istenmeli.`,
      `Already in the vault: ${there.join(", ")}. Nothing was written; writing over a value has to be asked for.`
    ) };
    if (known.size + names.length - there.length > VAULT_MAX_ITEMS) return { ok: false, code: "vault_full", error: say(
      `Bir kasa en çok ${VAULT_MAX_ITEMS} şifre tutar.`,
      `A vault holds at most ${VAULT_MAX_ITEMS} secrets.`
    ) };
    const by = input.by ? redactSecrets(input.by).slice(0, 100) : null;
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      for (const { name, sealed } of input.items) {
        sql.exec("INSERT OR REPLACE INTO vault_items (name, sealed, changed_by, updated_at) VALUES (?, ?, ?, ?)", name, sealed, by, now);
      }
    });
    this.vaultChanged();
    return { ok: true, saved: names };
  }

  async removeVaultItems(input: { projectId: string; access: string; names: string[] }): Promise<{ ok: true; removed: string[] } | Refused> {
    this.ensureProjectId(input.projectId);
    const refused = await this.withoutKey(input.access);
    if (refused) return refused;
    const removed = input.names.filter((n) => this.ctx.storage.sql.exec("DELETE FROM vault_items WHERE name = ? RETURNING name", n).toArray().length > 0);
    if (removed.length > 0) this.vaultChanged();
    return { ok: true, removed };
  }

  /** Everything in it is gone: the way out when the key is lost or somebody who had it must not have it any more. */
  async deleteVault(input: { projectId: string }): Promise<{ ok: true }> {
    this.ensureProjectId(input.projectId);
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM vault_items");
      this.ctx.storage.sql.exec("DELETE FROM vault");
    });
    this.vaultChanged();
    return { ok: true };
  }

  /** What a new session is told. An imported backup may hold other names than the vault takes: they could carry an instruction. */
  async vaultNames(input: { projectId: string }): Promise<string[]> {
    this.ensureProjectId(input.projectId);
    return this.ctx.storage.sql.exec<{ name: string }>("SELECT name FROM vault_items ORDER BY name").toArray().map((r) => r.name).filter((n) => !vaultRefuses(n));
  }

  private async withoutKey(access: string): Promise<Refused | null> {
    const hash = await sha256(access);
    const vault = this.storedVault();
    if (!vault) return { ok: false, code: "no_vault", error: say(
      "Bu projenin kasası yok. Kurmak için: trunkmates vault create ya da panodaki Kasa.",
      "This project has no vault. To make one: trunkmates vault create, or Vault on the dashboard."
    ) };
    if (await timingSafeTokenEquals(hash, vault.access_sha256)) return null;
    return { ok: false, code: "vault_key", error: say(
      "Bu anahtar bu projenin kasasını açmıyor.",
      "This key does not open the vault of this project."
    ) };
  }

  private vaultChanged(): void {
    this.broadcastWs({ type: "STATE_CHANGED", reason: "vault_changed", timestamp: Date.now() });
  }
}

const NAMES_SHOWN = 40;

export function vaultNote(names: string[]): string {
  const shown = names.slice(0, NAMES_SHOWN).join(", ") + (names.length > NAMES_SHOWN ? `, +${names.length - NAMES_SHOWN}` : "");
  return say(
    `Projenin kasasında ${names.length} şifre var (yalnız adları): ${shown}. Birini isteyen komutu şöyle çalıştır: trunkmates vault run -- <komut>. Değerler yalnız o komuta verilir ve çıktısında gizlenir. Bir değeri sohbete, dosyaya ya da commit'e yazma; eksik olanı kullanıcı panodaki Kasa'ya ekler.`,
    `The project's vault holds ${plural(names.length, "secret")} (names only): ${shown}. Run a command that needs one like this: trunkmates vault run -- <command>. The values are given to that command alone and hidden in its output. Write no value into the conversation, a file or a commit; the user adds what is missing in the Vault of the dashboard.`
  );
}
