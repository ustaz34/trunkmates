import { type ContractRecord, type MissingDependency, type TaskRecord, normalizeRepoPath, say } from "@agent-brain/shared";
import { evaluateMissingDependencies } from "../landing/lanes.js";
import { callerTasks, currentReceiver, familyOf } from "./inbox.js";
import { BrainMemory } from "./memory.js";

/**
 * What waits for what. A task or a contract is finished in one of several ways (its commit lands, the
 * task is closed with save_handoff, the owner says so with publish_contract): whoever waits for it
 * hears of it the same way each time.
 */

export type PendingWake = {
  event_type: string;
  task_id?: string;
  summary: string;
  payload?: Record<string, unknown>;
};

export type StoredContract = ContractRecord & { files_left_json: string | null; asked_version: number; published_by: string | null };

export const fileList = (json: string | null | undefined): string[] => {
  try {
    const parsed = JSON.parse(json ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((f): f is string => typeof f === "string") : [];
  } catch {
    return [];
  }
};

export class BrainDependents extends BrainMemory {
  /** The outbox and its alarm live further up (BrainWake); nothing waits for the network here. */
  protected async startWakes(_wakes: PendingWake[]): Promise<void> {}

  /** The session wrote this contract, or has the task that owns it. To name that task in a call is neither. */
  protected isContractOf(contract: Pick<StoredContract, "owner_task_id" | "published_by">, sessionId: string): boolean {
    const me = familyOf(sessionId);
    return contract.published_by === me || callerTasks(this.ctx.storage.sql, me, null).includes(contract.owner_task_id);
  }

  /** The contract, when it is open and this session's. */
  protected openContractOf(contractId: string, sessionId: string): StoredContract | null {
    const c = this.ctx.storage.sql.exec<StoredContract>("SELECT * FROM contracts WHERE contract_id = ? AND status != 'landed'", contractId).toArray()[0];
    return c && this.isContractOf(c, sessionId) ? c : null;
  }

  protected getTaskMissingDependencies(taskId: string | null | undefined): MissingDependency[] {
    if (!taskId) return [];
    const row = this.ctx.storage.sql.exec<{ depends_on_json: string | null }>("SELECT depends_on_json FROM tasks WHERE task_id = ?", taskId).toArray()[0];
    const dependsOn = fileList(row?.depends_on_json);
    if (dependsOn.length === 0) return [];
    const status = (table: "tasks" | "contracts", key: string) =>
      new Map(this.ctx.storage.sql.exec<{ id: string; status: string }>(`SELECT ${key} AS id, status FROM ${table}`).toArray().map((r) => [r.id, r.status]));
    return evaluateMissingDependencies({ dependsOn, taskStatusById: status("tasks", "task_id"), contractStatusById: status("contracts", "contract_id") });
  }

  /** Tasks for which `done` was the last thing missing become ready_to_land, and their sessions are told. */
  protected async unlockDependents(input: { projectId: string; done: string[]; from_session: string; payload: Record<string, unknown>; now: number }): Promise<{ tasks: string[]; wakes: PendingWake[] }> {
    const done = new Set(input.done);
    const tasks: string[] = [];
    const wakes: PendingWake[] = [];
    const waiting = this.ctx.storage.sql.exec<TaskRecord>("SELECT * FROM tasks WHERE status != 'landed' AND depends_on_json IS NOT NULL").toArray();
    for (const t of waiting) {
      if (!fileList(t.depends_on_json).some((d) => done.has(d)) || this.getTaskMissingDependencies(t.task_id).length > 0) continue;
      this.ctx.storage.sql.exec("UPDATE tasks SET status = 'ready_to_land', updated_at = ? WHERE task_id = ?", input.now, t.task_id);
      tasks.push(t.task_id);
      const payload = { task_id: t.task_id, ...input.payload, notice: "dependency_ready" };
      await this.postEvent({
        projectId: input.projectId,
        from_session: input.from_session,
        event_type: "DEPENDENCY_READY",
        target_scope: t.task_id,
        summary: say(
          `Görev '${t.task_id}' için tüm bağımlılıklar main'e indi ('ready_to_land').`,
          `Every dependency of task '${t.task_id}' has landed on main ('ready_to_land').`
        ),
        payload
      });
      wakes.push({
        event_type: "DEPENDENCY_READY",
        task_id: t.task_id,
        summary: say(`Görev '${t.task_id}' için bağımlılıklar tamamlandı (ready_to_land).`, `The dependencies of task '${t.task_id}' are done (ready_to_land).`),
        payload
      });
    }
    return { tasks, wakes };
  }

  /**
   * The contracts of a task, and of the session that does its work, after
   * - `closed`: the task was closed by hand, and its contracts with it;
   * - `unit`: a commit landed that is the whole of the task, and with it a contract that names no files;
   * - `commit`: a commit landed and the work goes on.
   * A contract that names its files lands once they all have, in commits of those who do its work. What
   * cannot be counted is asked, once per version, of the one who knows: a contract without files, a
   * folder something landed in, a contract its writer wrote for another task and landed a file of, one
   * whose files all came with its skeleton, and what is still open when the task is not.
   */
  protected landContracts(input: { task_id: string; how: "closed" | "unit" | "commit"; by?: string | null; files: string[]; now: number }): {
    landed: string[];
    unsaid: Array<{ contract_id: string; left: string[] }>;
  } {
    const sql = this.ctx.storage.sql;
    const landed: string[] = [];
    const unsaid: Array<{ contract_id: string; left: string[] }> = [];
    const files = new Set(input.files.map(normalizeRepoPath));
    const by = input.by ? familyOf(input.by) : null;
    const tasks = new Set([input.task_id, ...callerTasks(sql, by, null)]);
    for (const c of sql
      .exec<StoredContract>(
        "SELECT * FROM contracts WHERE status != 'landed' AND (owner_task_id IN (SELECT value FROM json_each(?)) OR published_by = ?)",
        JSON.stringify([...tasks]),
        by
      )
      .toArray()) {
      const ofTask = c.owner_task_id === input.task_id;
      const own = tasks.has(c.owner_task_id);
      const named = fileList(c.files_json);
      const left = own ? fileList(c.files_left_json).filter((f) => !files.has(f)) : fileList(c.files_left_json);
      if (input.how === "closed" ? ofTask : named.length > 0 ? own && left.length === 0 : ofTask && input.how === "unit") {
        sql.exec("UPDATE contracts SET status = 'landed', files_left_json = NULL, updated_at = ? WHERE contract_id = ?", input.now, c.contract_id);
        landed.push(c.contract_id);
        continue;
      }
      if (input.how === "closed") continue;
      const inFolder = named.some((n) => [...files].some((f) => f.startsWith(`${n.replace(/\/+$/, "")}/`)));
      const touched = inFolder || named.some((n) => files.has(n));
      const unknown = own ? inFolder || named.length === 0 || (ofTask && input.how === "unit") || (touched && c.skeleton_landed === 1) : touched;
      const ask = unknown && c.asked_version < c.version;
      sql.exec("UPDATE contracts SET files_left_json = ?, asked_version = ? WHERE contract_id = ?", left.length > 0 ? JSON.stringify(left) : null, ask ? c.version : c.asked_version, c.contract_id);
      if (ask) unsaid.push({ contract_id: c.contract_id, left });
    }
    return { landed, unsaid };
  }

  /** Only types landed. That finishes nothing, but they need not land again, unless they are all the contract names. */
  protected landSkeleton(contractId: string, sessionId: string, changedFiles: string[]): void {
    const c = this.openContractOf(contractId, sessionId);
    if (!c) return;
    const files = new Set(changedFiles.map(normalizeRepoPath));
    const rest = fileList(c.files_left_json).filter((f) => !files.has(f));
    if (rest.length > 0) this.ctx.storage.sql.exec("UPDATE contracts SET files_left_json = ? WHERE contract_id = ?", JSON.stringify(rest), contractId);
  }

  /** Who follows a contract learns that it is on main now; a task that waited for it hears so itself. */
  protected async tellContractsLanded(input: { projectId: string; contracts: string[]; unlocked: string[]; from_session: string; sha?: string }): Promise<void> {
    for (const id of input.contracts) {
      const subscribers = this.ctx.storage.sql.exec<{ task_id: string }>("SELECT task_id FROM contract_subscribers WHERE contract_id = ?", id).toArray();
      for (const { task_id } of subscribers) {
        if (input.unlocked.includes(task_id)) continue;
        const at = input.sha ? ` (${input.sha.slice(0, 8)})` : "";
        await this.postEvent({
          projectId: input.projectId,
          from_session: input.from_session,
          event_type: "INFO",
          target_scope: task_id,
          summary: say(
            `'${id}' sözleşmesinin işi ana dala indi${at}.`,
            `The work of contract '${id}' has landed on the main branch${at}.`
          ),
          payload: { notice: "contract_landed", contract_id: id }
        });
      }
    }
  }

  /** A landing stopped because something has not landed: whoever has that work learns, once, that it is waited for. */
  protected async tellAwaited(input: { projectId: string; task_id: string; from_session: string; missing: MissingDependency[] }): Promise<void> {
    const sql = this.ctx.storage.sql;
    for (const m of input.missing) {
      let owner: string | undefined;
      if (m.kind === "contract") {
        const c = sql.exec<{ owner_task_id: string; published_by: string | null }>("SELECT owner_task_id, published_by FROM contracts WHERE contract_id = ?", m.id).toArray()[0];
        // A contract may belong to a task nobody has joined: then to the session that wrote it.
        owner = c && !this.liveSessionOn(c.owner_task_id, "", Date.now()) && c.published_by ? currentReceiver(sql, c.published_by) : c?.owner_task_id;
      } else owner = sql.exec<{ id: string }>("SELECT task_id AS id FROM tasks WHERE task_id = ?", m.id).toArray()[0]?.id;
      const key = `${input.task_id}|${m.kind}|${m.id}`;
      if (!owner || sql.exec("SELECT 1 FROM events WHERE target_scope = ? AND json_extract(payload_json, '$.awaited') = ? LIMIT 1", owner, key).toArray().length > 0) continue;
      await this.postEvent({
        projectId: input.projectId,
        from_session: input.from_session,
        event_type: "INFO",
        target_scope: owner,
        summary:
          m.kind === "contract"
            ? say(
                `'${input.task_id}' görevi inmek için senin '${m.id}' sözleşmeni bekliyor.`,
                `Task '${input.task_id}' waits for your contract '${m.id}' before it can land.`
              )
            : say(
                `'${input.task_id}' görevi inmek için senin '${m.id}' görevini bekliyor.`,
                `Task '${input.task_id}' waits for your task '${m.id}' before it can land.`
              ),
        payload: { notice: "contract_awaited", awaited: key }
      });
    }
  }
}
