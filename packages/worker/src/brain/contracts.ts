import { normalizeRepoPath, redactSecrets, say } from "@agent-brain/shared";
import { BrainHandoff } from "./handoff.js";
import { truncateUtf8Bytes } from "./codec.js";
import { type StoredContract, fileList } from "./dependents.js";
import { callerTasks, familyOf, joinTaskIfNone } from "./inbox.js";
import { TOUCH_DAYS } from "./interface-notices.js";
import { DAY_MS } from "./retention.js";
import type {
  ContractRecord,
  ContractStatus,
  ContractSubscriber,
  ContractUpdateNotice,
  TaskRecord
} from "@agent-brain/shared";

/** The rest is in get_contracts. */
const CONTRACT_NEWS_BYTES = 600;

export type PublishContractResult =
  | { ok: true; contract: ContractRecord; notified_tasks: string[]; status_reset?: boolean; note?: string }
  | {
      ok: false;
      error: string;
      /** incomplete: a new contract without its text or its owner. */
      code: "not_owner" | "version_conflict" | "incomplete";
      current_version: number;
      owner_task_id: string;
    };

export class BrainContracts extends BrainHandoff {
  /** A subagent has no task of its own: it speaks for its main session. That one gets its task here if this is its first turn. */
  private async taskOf(projectId: string, sessionId: string | undefined): Promise<string | null> {
    return sessionId?.trim() ? this.ownSessionTask({ projectId, session_id: familyOf(sessionId.trim()) }) : null;
  }

  /**
   * Publishes a new contract version (#40):
   * - While its owner task or the session that wrote it is at work, only they publish a new version. Anybody else must pass
   *   `takeover_reason`; the takeover is logged (contracts.takeover_log_json + an INFO event).
   * - `expected_version` (optimistic concurrency): when given and the stored version differs, the
   *   write is refused with code version_conflict instead of last-writer-wins.
   * - Changing the spec of a 'landed' contract puts it back to 'locked' (or the explicit non-landed
   *   status given) and clears skeleton_landed: the landed code no longer matches the spec.
   * - What is left out stays as it is: `contract_id` and `status: "landed"` are enough to say that it landed.
   * - Everybody at work hears of a new contract, once: one that has to be looked for is not found. Its later
   *   versions go to those who follow it.
   */
  async publishContract(call: {
    projectId: string;
    contract_id: string;
    /** Default: who owns it now, if `session_id` wrote it or has that task; else the task of `session_id`. */
    owner_task_id?: string;
    spec_json?: string;
    status?: ContractStatus;
    /** Where the work will be; the contract lands by itself once all of them have. */
    files?: string[];
    session_id?: string;
    expected_version?: number;
    takeover_reason?: string;
  }): Promise<PublishContractResult> {
    const projectId = this.ensureProjectId(call.projectId);
    const now = Date.now();
    const existing = this.ctx.storage.sql
      .exec<StoredContract & { takeover_log_json: string | null }>(
        "SELECT * FROM contracts WHERE contract_id = ?",
        call.contract_id
      )
      .toArray()[0];
    const me = call.session_id?.trim() ? familyOf(call.session_id.trim()) : null;
    const isMine = !!existing && !!me && (existing.published_by === me || callerTasks(this.ctx.storage.sql, me, null).includes(existing.owner_task_id));
    const owner_task_id = call.owner_task_id?.trim() || (isMine ? existing.owner_task_id : await this.taskOf(projectId, call.session_id)) || existing?.owner_task_id;
    const spec_json = call.spec_json === undefined ? existing?.spec_json : redactSecrets(call.spec_json);
    if (!owner_task_id || spec_json === undefined) {
      return {
        ok: false,
        code: "incomplete",
        error: say(
          `'${call.contract_id}' yeni bir sözleşme: ${[spec_json === undefined ? "spec_json (neyin nasıl görüneceği)" : "", owner_task_id ? "" : "owner_task_id (bu oturumun bir görevi yok)"].filter(Boolean).join(" ve ")} ver.`,
          `'${call.contract_id}' is a new contract: give ${[spec_json === undefined ? "spec_json (what will look how)" : "", owner_task_id ? "" : "owner_task_id (this session has no task)"].filter(Boolean).join(" and ")}.`
        ),
        current_version: existing?.version ?? 0,
        owner_task_id: owner_task_id ?? ""
      };
    }
    const input = { ...call, owner_task_id, spec_json };

    if (existing && input.expected_version !== undefined && existing.version !== input.expected_version) {
      return {
        ok: false,
        code: "version_conflict",
        error: say(
          `Sözleşme '${input.contract_id}' şu an v${existing.version}; siz v${input.expected_version} üzerine yazmaya çalıştınız. Güncel spec'i okuyup expected_version=${existing.version} ile tekrar deneyin.`,
          `Contract '${input.contract_id}' is at v${existing.version}; you tried to write on top of v${input.expected_version}. Read the current spec and try again with expected_version=${existing.version}.`
        ),
        current_version: existing.version,
        owner_task_id: existing.owner_task_id
      };
    }
    const takeoverReason = input.takeover_reason?.trim() || "";
    // Naming the task that owns it is not owning it: somebody else may be at work on that task, or have written it for that task.
    const owner = existing ? this.liveSessionOn(existing.owner_task_id, input.session_id?.trim() || "", now) : null;
    const writer = existing?.published_by && me && !isMine && this.isLive(existing.published_by, now) ? existing.published_by : null;
    const isTakeover = !!existing && (existing.owner_task_id !== input.owner_task_id || owner !== null || writer !== null);
    if (isTakeover && !takeoverReason) {
      return {
        ok: false,
        code: "not_owner",
        error: say(
          `Sözleşme '${input.contract_id}' '${existing.owner_task_id}' görevine ait${owner ? ` ve o görevde '${owner}' oturumu çalışıyor` : writer ? ` ve onu '${writer}' oturumu yazdı` : ""}. ${owner && !input.session_id ? "O oturum sizseniz session_id verin. " : ""}Sahipliği devralmak için takeover_reason verin (kayda geçer).`,
          `Contract '${input.contract_id}' belongs to task '${existing.owner_task_id}'${owner ? ` and session '${owner}' is working on that task` : writer ? ` and session '${writer}' wrote it` : ""}. ${owner && !input.session_id ? "If that session is you, pass session_id." : ""}To take it over, give takeover_reason (it is recorded).`
        ),
        current_version: existing.version,
        owner_task_id: existing.owner_task_id
      };
    }

    const nextVersion = existing ? existing.version + 1 : 1;
    const specChanged = !!existing && existing.spec_json !== input.spec_json;
    const statusReset = !!existing && existing.status === "landed" && specChanged;
    const nextStatus: ContractStatus = statusReset
      ? input.status && input.status !== "landed"
        ? input.status
        : "locked"
      : (input.status ?? existing?.status ?? "proposed");
    let takeoverLog: unknown[] = [];
    if (existing?.takeover_log_json) {
      try {
        const parsed = JSON.parse(existing.takeover_log_json) as unknown;
        if (Array.isArray(parsed)) takeoverLog = parsed;
      } catch {
        takeoverLog = [];
      }
    }
    if (isTakeover) {
      takeoverLog.push({
        at: now,
        from_owner: existing.owner_task_id,
        to_owner: input.owner_task_id,
        by_session: input.session_id ?? null,
        reason: takeoverReason,
        version: nextVersion
      });
    }

    const knownFiles = fileList(existing?.files_json);
    const files = input.files ? [...new Set(input.files.map(normalizeRepoPath).filter(Boolean))] : knownFiles;
    // Work that has landed for this contract stays landed, unless the contract now asks for something else or is opened again.
    const startsOver = specChanged || (existing?.status === "landed" && nextStatus !== "landed");
    const openFiles = startsOver ? files : files.filter((f) => !knownFiles.includes(f) || fileList(existing?.files_left_json).includes(f));

    this.ctx.storage.sql.exec(
      `INSERT INTO contracts (contract_id, owner_task_id, version, status, spec_json, updated_at, takeover_log_json, files_json, files_left_json, published_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(contract_id) DO UPDATE SET
         owner_task_id = excluded.owner_task_id,
         version = excluded.version,
         status = excluded.status,
         spec_json = excluded.spec_json,
         updated_at = excluded.updated_at,
         takeover_log_json = excluded.takeover_log_json,
         files_json = excluded.files_json,
         files_left_json = excluded.files_left_json,
         published_by = COALESCE(excluded.published_by, published_by),
         skeleton_landed = CASE WHEN ? THEN 0 ELSE skeleton_landed END`,
      input.contract_id,
      input.owner_task_id,
      nextVersion,
      nextStatus,
      input.spec_json,
      now,
      takeoverLog.length > 0 ? JSON.stringify(takeoverLog) : null,
      files.length > 0 ? JSON.stringify(files) : null,
      nextStatus !== "landed" && openFiles.length > 0 ? JSON.stringify(openFiles) : null,
      me,
      statusReset ? 1 : 0
    );
    if (isTakeover) {
      await this.postEvent({
        projectId,
        from_session: input.session_id ?? input.owner_task_id,
        event_type: "INFO",
        target_scope: existing.owner_task_id,
        summary: say(
          `Sözleşme '${input.contract_id}' sahipliği '${existing.owner_task_id}' → '${input.owner_task_id}' devralındı: ${takeoverReason}`,
          `Contract '${input.contract_id}' was taken over, '${existing.owner_task_id}' → '${input.owner_task_id}': ${takeoverReason}`
        ),
        payload: {
          kind: "contract_takeover",
          contract_id: input.contract_id,
          from_owner: existing.owner_task_id,
          to_owner: input.owner_task_id,
          reason: takeoverReason
        }
      });
    }

    const contract = this.ctx.storage.sql
      .exec<ContractRecord>("SELECT * FROM contracts WHERE contract_id = ?", input.contract_id)
      .one();

    const subscribers = this.ctx.storage.sql
      .exec<ContractSubscriber>(
        "SELECT * FROM contract_subscribers WHERE contract_id = ?",
        input.contract_id
      )
      .toArray();

    const notifiedTasks: string[] = [];
    const fromSession = input.session_id ?? input.owner_task_id;

    if (subscribers.length > 0) {
      for (const sub of subscribers) {
        notifiedTasks.push(sub.task_id);
        await this.postEvent({
          projectId,
          from_session: fromSession,
          event_type: "CONTRACT_UPDATED",
          target_scope: sub.task_id,
          summary: say(
            `Sözleşme '${input.contract_id}' v${nextVersion} olarak güncellendi (sahip: ${input.owner_task_id}, durum: ${nextStatus}).`,
            `Contract '${input.contract_id}' is now v${nextVersion} (owner: ${input.owner_task_id}, status: ${nextStatus}).`
          ),
          payload: {
            priority: "high",
            contract_id: input.contract_id,
            owner_task_id: input.owner_task_id,
            version: nextVersion,
            previous_version: existing?.version ?? 0,
            status: nextStatus,
            spec_json: input.spec_json
          }
        });
      }
    } else {
      await this.postEvent({
        projectId,
        from_session: fromSession,
        event_type: "CONTRACT_UPDATED",
        target_scope: "all",
        summary: say(
          `Sözleşme '${input.contract_id}' v${nextVersion} yayınlandı (sahip: ${input.owner_task_id}, durum: ${nextStatus}).`,
          `Contract '${input.contract_id}' v${nextVersion} was published (owner: ${input.owner_task_id}, status: ${nextStatus}).`
        ),
        payload: {
          priority: "high",
          contract_id: input.contract_id,
          owner_task_id: input.owner_task_id,
          version: nextVersion,
          status: nextStatus
        }
      });
      if (!existing) await this.announceContract(projectId, contract, fromSession, now);
    }
    if (nextStatus === "landed" && existing?.status !== "landed") {
      const unlocked = await this.unlockDependents({ projectId, done: [input.contract_id], from_session: fromSession, payload: { unlocked_by_task: input.owner_task_id, landed_contracts: [input.contract_id] }, now });
      await this.startWakes(unlocked.wakes);
    }

    this.broadcastWs({
      type: "STATE_CHANGED",
      reason: "contract_published",
      timestamp: now
    });

    let note: string | undefined;
    try {
      JSON.parse(input.spec_json);
    } catch {
      note = say(
        "spec_json geçerli JSON değil; olduğu gibi kaydedildi. Aboneler onu okuyacak: düz metin değilse düzeltip yeniden yayınla.",
        "spec_json is not valid JSON; it was saved as it is. Subscribers will read it: unless it is meant to be plain text, fix it and publish again."
      );
    }
    return { ok: true, contract, notified_tasks: notifiedTasks, ...(statusReset ? { status_reset: true } : {}), ...(note ? { note } : {}) };
  }

  /** To the sessions at work, and those that were lately; one that starts later finds it on the radar. */
  private async announceContract(projectId: string, c: ContractRecord, from: string, now: number): Promise<void> {
    const me = familyOf(from);
    const sessions = this.ctx.storage.sql
      .exec<{ session_id: string }>(
        "SELECT session_id FROM sessions WHERE status IN ('active', 'idle') AND instr(session_id, '~') = 0 AND last_heartbeat > ? ORDER BY last_heartbeat DESC LIMIT 50",
        now - TOUCH_DAYS * DAY_MS
      )
      .toArray();
    for (const { session_id } of sessions) {
      if (session_id === me) continue;
      await this.postEvent({
        projectId,
        from_session: from,
        event_type: "INFO",
        target_scope: session_id,
        summary: say(
          `'${c.contract_id}' v${c.version} (görev: ${c.owner_task_id}): ${truncateUtf8Bytes(c.spec_json, CONTRACT_NEWS_BYTES)}`,
          `'${c.contract_id}' v${c.version} (task: ${c.owner_task_id}): ${truncateUtf8Bytes(c.spec_json, CONTRACT_NEWS_BYTES)}`
        ),
        payload: { notice: "contract_news", contract_id: c.contract_id, to_session_id: session_id }
      });
    }
  }

  async subscribeContract(call: {
    projectId: string;
    contract_id: string;
    /** Default: the task of `session_id`. */
    task_id?: string;
    /** The subscribing session: joins the task when it has none, so the updates reach it. */
    session_id?: string;
    add_dependency?: boolean;
  }): Promise<
    | { ok: true; contract: ContractRecord; subscription: ContractSubscriber; note?: string }
    | { ok: false; error: string }
  > {
    const projectId = this.ensureProjectId(call.projectId);
    const task_id = call.task_id?.trim() || (await this.taskOf(projectId, call.session_id));
    if (!task_id) return { ok: false, error: say("task_id ver: bu oturumun bir görevi yok.", "Give task_id: this session has no task.") };
    const input = { ...call, task_id };
    const contract = this.ctx.storage.sql
      .exec<ContractRecord>("SELECT * FROM contracts WHERE contract_id = ?", input.contract_id)
      .toArray()[0];

    if (!contract) {
      return { ok: false, error: say(`Sözleşme bulunamadı: '${input.contract_id}'`, `Contract not found: '${input.contract_id}'`) };
    }

    let nextDepsToPersist: string[] | null = null;
    if (input.add_dependency) {
      const taskRow = this.ctx.storage.sql
        .exec<TaskRecord>("SELECT * FROM tasks WHERE task_id = ?", input.task_id)
        .toArray()[0];
      let deps: string[] = [];
      if (taskRow?.depends_on_json) {
        try {
          deps = JSON.parse(taskRow.depends_on_json) as string[];
        } catch {
          deps = [];
        }
      }
      if (!deps.includes(input.contract_id)) {
        deps.push(input.contract_id);
        // Validate cycle BEFORE mutating contract_subscribers or tasks
        try {
          this.assertNoDependencyCycle(input.task_id, deps);
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
        nextDepsToPersist = deps;
      }
    }

    if (input.session_id) joinTaskIfNone(this.ctx.storage.sql, input.session_id, input.task_id);
    const note = this.isKnownTask(input.task_id) ? undefined : say(
      `'${input.task_id}' adlı bir görev yok: biri bu adla görev açana kadar güncellemeleri kimse görmez.`,
      `There is no task named '${input.task_id}': nobody sees the updates until somebody opens a task with that name.`
    );
    this.ctx.storage.sql.exec(
      `INSERT INTO contract_subscribers (contract_id, task_id, seen_version)
       VALUES (?, ?, ?)
       ON CONFLICT(contract_id, task_id) DO UPDATE SET seen_version = excluded.seen_version`,
      input.contract_id,
      input.task_id,
      contract.version
    );

    if (nextDepsToPersist) {
      await this.setTaskDependencies({
        projectId,
        task_id: input.task_id,
        depends_on: nextDepsToPersist
      });
    }

    const subscription = this.ctx.storage.sql
      .exec<ContractSubscriber>(
        "SELECT * FROM contract_subscribers WHERE contract_id = ? AND task_id = ?",
        input.contract_id,
        input.task_id
      )
      .one();

    this.broadcastWs({
      type: "STATE_CHANGED",
      reason: "contract_subscribed",
      timestamp: Date.now()
    });

    return { ok: true, contract, subscription, ...(note ? { note } : {}) };
  }

  async getContracts(input?: {
    projectId?: string;
    status?: ContractStatus;
    owner_task_id?: string;
    task_id?: string;
  }): Promise<Array<ContractRecord & { subscribers: ContractSubscriber[] }>> {
    this.ensureProjectId(input?.projectId);

    let contracts = this.ctx.storage.sql
      .exec<ContractRecord>("SELECT * FROM contracts ORDER BY updated_at DESC")
      .toArray();

    if (input?.status) {
      contracts = contracts.filter((c) => c.status === input.status);
    }
    if (input?.owner_task_id) {
      contracts = contracts.filter((c) => c.owner_task_id === input.owner_task_id);
    }

    const allSubs = this.ctx.storage.sql
      .exec<ContractSubscriber>("SELECT * FROM contract_subscribers")
      .toArray();
    const subsByContract = new Map<string, ContractSubscriber[]>();
    for (const sub of allSubs) {
      const list = subsByContract.get(sub.contract_id) ?? [];
      list.push(sub);
      subsByContract.set(sub.contract_id, list);
    }

    let enriched = contracts.map((c) => ({
      ...c,
      subscribers: subsByContract.get(c.contract_id) ?? []
    }));

    if (input?.task_id) {
      enriched = enriched.filter((c) =>
        c.subscribers.some((s) => s.task_id === input.task_id)
      );
    }

    return enriched;
  }

  async markContractSkeletonLanded(input: {
    projectId: string;
    contract_id: string;
    skeleton_sha: string;
    files: string[];
    session_id?: string;
  }): Promise<{ ok: true; contract: ContractRecord; notified_tasks: string[] } | { ok: false; error: string }> {
    const projectId = this.ensureProjectId(input.projectId);
    const existing = this.ctx.storage.sql
      .exec<ContractRecord>("SELECT * FROM contracts WHERE contract_id = ?", input.contract_id)
      .toArray()[0];
    if (!existing) {
      return { ok: false, error: say(`Sözleşme bulunamadı: '${input.contract_id}'`, `Contract not found: '${input.contract_id}'`) };
    }

    const now = Date.now();
    this.ctx.storage.sql.exec(
      "UPDATE contracts SET skeleton_landed = 1, skeleton_sha = ?, updated_at = ? WHERE contract_id = ?",
      input.skeleton_sha,
      now,
      input.contract_id
    );

    const updated = this.ctx.storage.sql
      .exec<ContractRecord>("SELECT * FROM contracts WHERE contract_id = ?", input.contract_id)
      .one();

    const subs = this.ctx.storage.sql
      .exec<ContractSubscriber>(
        "SELECT * FROM contract_subscribers WHERE contract_id = ?",
        input.contract_id
      )
      .toArray();
    const notified = subs.map((s) => s.task_id);

    // One event per subscriber: an event for "all" is only on the radar and reaches nobody.
    for (const scope of notified.length > 0 ? notified : ["all"]) await this.postEvent({
      projectId,
      from_session: input.session_id ?? existing.owner_task_id,
      event_type: "SKELETON_LANDED",
      target_scope: scope,
      summary: say(
        `Sözleşme '${input.contract_id}' iskelet dosyaları main'e indi (${input.skeleton_sha.slice(0, 8)}): ${input.files.join(", ")}`,
        `The skeleton files of contract '${input.contract_id}' landed on main (${input.skeleton_sha.slice(0, 8)}): ${input.files.join(", ")}`
      ),
      payload: {
        contract_id: input.contract_id,
        skeleton_sha: input.skeleton_sha,
        files: input.files,
        notified_tasks: notified
      }
    });

    this.broadcastWs({
      type: "STATE_CHANGED",
      reason: "skeleton_landed",
      timestamp: now
    });

    return { ok: true, contract: updated, notified_tasks: notified };
  }
}
