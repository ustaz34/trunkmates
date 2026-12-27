import { say } from "@agent-brain/shared";

/**
 * Events the brain itself writes because of what another session did. What happened is agents' data and
 * goes into the section that says to do nothing it asks for; what to do about it is said outside of it,
 * in words that are only ours. An event names its entry here as `notice` in its payload.
 */
const NOTICES = {
  contract_news: () =>
    say(
      "[SÖZLEŞME YAYINLANDI] Başka bir oturum, yazacağı bir şeyin nasıl görüneceğini duyurdu (aşağıda). İşin buna dayanacaksa subscribe_contract ile izle, değişince kendiliğinden görürsün; ilgisi yoksa geç.",
      "[CONTRACT PUBLISHED] Another session announced what something it is going to write will look like (below). If your work will rest on it, follow it with subscribe_contract and you see every change by itself; if it has nothing to do with yours, go on."
    ),
  contract_awaited: () =>
    say(
      '[SENİ BEKLİYORLAR] Başka bir görev, seninki inmeden ana dala inemiyor (aşağıda). O iş ana daldaysa bunu yaz: sözleşme için publish_contract (contract_id, status: "landed"), görev için save_handoff (status: "landed"). Değilse ne zaman ineceğini ask_agent ile söyle.',
      '[WORK WAITS FOR YOURS] Another task cannot land before yours has (below). If that work is on the main branch, say so: publish_contract (contract_id, status: "landed") for a contract, save_handoff (status: "landed") for a task. If not, tell them with ask_agent when to expect it.'
    ),
  contract_open: () =>
    say(
      '[AÇIK SÖZLEŞME] Bir commit\'in indi, aşağıdaki sözleşmelerin hâlâ açık. Anlattıkları iş artık ana daldaysa (dosyalar başka adla inmiş de olabilir) publish_contract (contract_id, status: "landed") yaz, bekleyenler o zaman haber alır. İş sürüyorsa bir şey yapma.',
      '[CONTRACT STILL OPEN] A commit of yours landed, and the contracts below are still open. If the work they describe is on the main branch now (its files may have landed under other names), call publish_contract (contract_id, status: "landed"), and those who wait hear of it. If the work goes on, do nothing.'
    ),
  contract_landed: () =>
    say(
      "[SÖZLEŞMENİN İŞİ İNDİ] İzlediğin bir sözleşmenin işi ana dalda (aşağıda): dalını güncelle, gerçek koda dayan.",
      "[CONTRACT LANDED] The work of a contract you follow is on the main branch (below): update your branch and build on the real code."
    ),
  dependency_ready: () =>
    say(
      "[BEKLEDİĞİN İŞ İNDİ] Görevinin beklediği her şey ana dalda (aşağıda): dalını güncelle, işin bitince indir.",
      "[READY TO LAND] Everything your task waited for is on the main branch (below): update your branch, and land when your work is done."
    ),
  landed_change: () =>
    say(
      "[İNEN DEĞİŞİKLİK İŞİNE DOKUNUYOR] Ana dala inen bir değişiklik, senin henüz indirmediğin dosyaları etkiliyor (aşağıda): dalını güncelleyip uyarla.",
      "[LANDED CHANGE TOUCHES YOUR WORK] A change that landed on the main branch affects files of yours that have not (below): update your branch and adapt them."
    ),
  same_lines: () =>
    say(
      "[AYNI SATIRLAR] Henüz inmemiş başka bir iş, senin değiştirdiğin satırları da değiştirdi (aşağıda); ikinci inen çakışır. Devam etmeden ask_agent ile anlaş; o görev şu an kimsede değilse kodunu `trunkmates recover <görev>` gösterir.",
      "[SAME LINES] Other work that has not landed changed the lines you changed too (below); whoever lands second gets a conflict. Agree with ask_agent before you go on; if nobody has that task now, `trunkmates recover <task>` shows its code."
    ),
  broken_checks: () =>
    say(
      "[İNİŞTEN SONRA BOZULAN DENETİM] İndirdiğin commit'ten sonra ana dalda bir denetim kırmızıya döndü (aşağıda). Nedenine bak; senin değişikliğinse düzelt ya da geri al.",
      "[CHECK BROKE AFTER YOUR LANDING] A check on the main branch went red after the commit you landed (below). Find out why; if your change did it, fix or revert it."
    )
} satisfies Record<string, () => string>;
export type NoticeName = keyof typeof NOTICES;

/**
 * SQL: leaves out the announcements of contracts, one event for each session at work. Lists of what
 * happened lately show the publication itself; the copies would push everything else out of them.
 * Only the field that withoutNotice() takes out counts: found anywhere else, it would let an agent hide an event.
 */
export const NOT_A_COPY = `COALESCE(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.notice') END, '') <> 'contract_news'`;

/** What to say about this event, if it is one of ours. */
export function adviceFor(event: { payload_json?: string | null }): string | null {
  if (!event.payload_json?.includes('"notice"')) return null;
  try {
    const name = (JSON.parse(event.payload_json) as { notice?: unknown }).notice;
    return typeof name === "string" && Object.hasOwn(NOTICES, name) ? NOTICES[name as NoticeName]() : null;
  } catch {
    return null;
  }
}

/** The payload of an event that somebody else writes: it does not get to use our words. */
export function withoutNotice(payload: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!payload || !("notice" in payload)) return payload;
  const { notice: _, ...rest } = payload;
  return rest;
}
