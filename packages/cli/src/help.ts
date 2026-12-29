import { lang, say } from "@agent-brain/shared";

const HELP_TR = `Trunkmates CLI — Çoklu-Ajan Merkezi Beyin ve PR'sız Paralel İniş Aracı

Kullanım:
  trunkmates setup [--url <worker-url>] [--api-key <key>] [--routine-url <url>] [--routine-token <token>] [--deploy] [--no-persist-key] [--yes]
  trunkmates init [--project <id>] [--url <worker-url>] [--routine-url <url>] [--skip-migrate] [--redetect-lanes] [--redetect-flows] [--open-http-hooks] [--branch <dal>] [--lang tr|en] [--no-starter] [--yes]
  trunkmates init --remove               (kurulumu bu depodan çıkar; senin ayarlarına dokunmaz)
  trunkmates doctor [--url <worker-url>]
  trunkmates rules                       (ajanların önüne her oturumda kendiliğinden gelenler: kurallar, skill tanıtımları, kancalar; ne eskimiş, ne iki kez yazılmış, nasıl toparlanır)
  trunkmates rules --save | --compare    (toparlamadan önce kopya al; sonra neyin nereye taşındığını ve neyin hiçbir yerde kalmadığını gör)
  trunkmates trust <worker-url>          (ikinci bir beynin adresine anahtar gönderilmesine izin ver)
  trunkmates vault                       (projenin şifre kasası: içindeki adlar, eksikler)
  trunkmates vault run [--only AD,AD] -- <komut>   (komuta şifreleri verir, çıktısında gizler)
  trunkmates vault set AD | --from .env [AD …] [--replace]
  trunkmates vault pull [--to .env] [--only AD,AD] [--replace]   (eksikleri git'in yok saydığı bir dosyaya yazar)
  trunkmates vault create | key [--show] | remove AD …
  trunkmates worktree <task-id> [--base <branch>]
  trunkmates status [--scope <path>]
  trunkmates handoff <task-id> [--goal <metin>] [--next <adım>] [--dead-end <not>] [--clear-patch] [--takeover] [--allow-secrets] [--profile <dir>]
  trunkmates resume <task-id> [--apply-patch] [--takeover]
  trunkmates report [--days 7] [--json]       # Hangi uyarı kaç kez işe karıştı, hangi araç hiç kullanılmadı
  trunkmates recover <task-id> [yedek]        # Oturumun origin'e gitmemiş kodunu yedekten yeni bir çalışma kopyasına açar
  trunkmates land [--session <id>] [--task <id>] [--override-reason <metin>] [--dry-run] [--all-tests] [--fresh-baseline] [--accept-test-change] [--chunk-files 25]
  trunkmates index [--full] [--since-brain] [--files a.ts,b.ts] [--chunk-files 25]
  trunkmates publish-skeleton <contract-id> <dosya1> [dosya2...] [--typecheck <komut> | --skip-typecheck] [--no-push]
  trunkmates daemon [--task <id>]
  trunkmates channel [--task <id>]
  trunkmates wake-register --kind <claude_routine|webhook|daemon_ws> --url <endpoint> [--task <id>] [--secret-env <NAME>]
  trunkmates migrate-memory [--from <dosya|klasör>] [--from-beyin [<beyin.db|klasör>]] [--claude-config-dir <dizin>] [--dry-run] [--yes]
  trunkmates migrate-tasks [--from-beyin <beyin.db|klasör>] [--max-age-days 30] [--dry-run] [--yes]
  trunkmates config-sync
  Proje sahibi (DASHBOARD_TOKEN ister):
  trunkmates export [<dosya.jsonl>]      (yedek; kod haritası hariç her şey)
  trunkmates import <dosya.jsonl>        (yalnız boş bir projeye)
  trunkmates restore --at <zaman> | --bookmark <işaret> [--confirm <proje>]   (son 30 gün)
  trunkmates delete <tür> <kimlik>  |  trunkmates delete project --confirm <proje>

Ortam Değişkenleri:
  BRAIN_API_KEY          Worker Bearer API anahtarı (zorunlu)
  BRAIN_VAULT_KEY        Kasanın anahtarı (bulut ortamında; bilgisayarda 'trunkmates vault key' kaydeder)
  DASHBOARD_TOKEN        Proje sahibinin anahtarı (pano girişi, kasayı silme; komutlarda yalnız export/import/restore/delete)
  AGENT_BRAIN_URL        Worker URL (.agent-brain.json içindeki workerUrl değerini ezer)
  AGENT_BRAIN_SESSION_ID Oturum kimliği
  AGENT_BRAIN_LANG       tr | en: iletilerin dili (yoksa .agent-brain.json içindeki language, o da yoksa sistemin dili)
`;

const HELP_EN = `Trunkmates CLI — shared brain for many coding agents, and parallel landing without pull requests

Usage:
  trunkmates setup [--url <worker-url>] [--api-key <key>] [--deploy] [--no-persist-key] [--yes]
                                          once per machine; --deploy also creates your Cloudflare Worker
  trunkmates init [--project <id>] [--branch <branch>] [--url <worker-url>] [--lang tr|en] [--skip-migrate]
                   [--redetect-lanes] [--redetect-flows] [--open-http-hooks] [--no-starter] [--yes]
                                          connect this repository
  trunkmates init --remove               take the setup out of this repository; your own settings stay
  trunkmates doctor [--url <worker-url>] check the setup
  trunkmates rules                       what comes to agents by itself in every session: rules, descriptions of skills, hooks; what is out of date or stands there twice, and how to tidy up
  trunkmates rules --save | --compare    keep a copy before tidying up; afterwards see what moved where and what stands nowhere any more
  trunkmates trust <worker-url>          allow the key to be sent to a second brain of yours
  trunkmates vault                       the project's vault: the names in it, and what is missing
  trunkmates vault run [--only NAME,NAME] -- <command>     gives the secrets to a command and hides them in its output
  trunkmates vault set NAME | --from .env [NAME ...] [--replace]
  trunkmates vault pull [--to .env] [--only NAME,NAME] [--replace]     writes what is missing to a file git ignores
  trunkmates vault create | key [--show] | remove NAME ...
  trunkmates worktree <task-id> [--base <branch>]
  trunkmates status [--scope <path>]
  trunkmates handoff <task-id> [--goal <text>] [--next <step>] [--dead-end <note>] [--clear-patch] [--takeover] [--allow-secrets]
  trunkmates resume <task-id> [--apply-patch] [--takeover]
  trunkmates report [--days 7] [--json]       # What the brain did for the agents, and which tools nobody calls
  trunkmates recover <task-id> [backup]       # Opens a session's work that never reached origin in a new work tree
  trunkmates land [--task <id>] [--session <id>] [--override-reason <text>] [--dry-run] [--all-tests] [--fresh-baseline] [--accept-test-change]
                                          test your lane, then push to the default branch, one at a time
  trunkmates index [--full] [--since-brain] [--files a.ts,b.ts]
  trunkmates publish-skeleton <contract-id> <file> [file...] [--typecheck <command> | --skip-typecheck] [--no-push]
  trunkmates daemon [--task <id>]
  trunkmates channel [--task <id>]
  trunkmates wake-register --kind <claude_routine|webhook|daemon_ws> --url <endpoint> [--task <id>] [--secret-env <NAME>]
  trunkmates migrate-memory [--from <file|folder>] [--claude-config-dir <folder>] [--dry-run] [--yes]
  trunkmates migrate-tasks [--from-beyin <db|folder>] [--max-age-days 30] [--dry-run] [--yes]
  trunkmates config-sync

  Project owner only (needs DASHBOARD_TOKEN):
  trunkmates export [<file.jsonl>]       backup; everything but the code map
  trunkmates import <file.jsonl>         into an empty project only
  trunkmates restore --at <time> | --bookmark <mark> [--confirm <project>]     the last 30 days
  trunkmates delete <kind> <id>  |  trunkmates delete project --confirm <project>

Environment:
  BRAIN_API_KEY           key of your Worker (required)
  BRAIN_VAULT_KEY         key of the vault (for cloud environments; on a computer 'trunkmates vault key' saves it)
  DASHBOARD_TOKEN         the owner's key (for the dashboard and to delete a vault; of the commands, only export/import/restore/delete)
  AGENT_BRAIN_URL         Worker URL, instead of the one in .agent-brain.json
  AGENT_BRAIN_SESSION_ID  session id
  AGENT_BRAIN_LANG        tr | en: what Trunkmates speaks (else language in .agent-brain.json, else the system's language)
`;

/** `land` is the command agents ask about: what it does, how long it takes and what to do when it stops, on one screen. */
const LAND_TR = `trunkmates land — bu dalın commit'lerini ana dala indirir

Önce commit et; hangi dalda olduğun önemli değil, ana dalda da olur. Değişen dosyaların şerit testini koşar, sırasını
bekler, güncel ana dalın üstüne rebase yapar, push eder ve kod haritasını yeniler. Testlerin kadar sürer: kabuğun uzun
komutları kesiyorsa arka planda çalıştır ve bitmesini bekle.

  --dry-run                    sıra ve push dışında her şey
  --task <id>                  inişin görevi (yoksa oturumun görevi)
  --session <id>               oturum (Claude Code oturumunda kendiliğinden bilinir)
  --all-tests                  yalnız etkilenen testleri değil hepsini koş
  --fresh-baseline             ana dalda hangi testlerin kırmızı olduğunu yeniden ölç
  --accept-test-change         zayıflayan ya da silinen testi kullanıcı gördü ve onayladı
  --override-reason <metin>    ana daldan bilerek çıkarılmış işi geri getir, sözleşme beklemeden in; nedeni herkese yazılır
  --wait-seconds <n>           sırada en çok bu kadar bekle (varsayılan 1800)
  --chunk-files <n>            kod haritasını bu kadar dosyalık parçalarla gönder

Durursa hiçbir şey push edilmemiştir, commit'lerin yerindedir: ileti nedenini ve sıradaki adımı söyler; düzeltince
yeniden 'trunkmates land'. Yerine 'git push' yapma: sırayı ve testleri atlar.
`;

const LAND_EN = `trunkmates land — lands the commits of this branch on the main branch

Commit first; any branch will do, the main branch too. It runs the test of the lane your files are in, waits its turn,
rebases on the current main branch, pushes and refreshes the code map. It takes as long as your tests: if your shell cuts
long commands off, run it in the background and wait for it to end.

  --dry-run                    everything but the queue and the push
  --task <id>                  the task of the landing (without it, the task of the session)
  --session <id>               the session (known by itself in a Claude Code session)
  --all-tests                  run all tests, not only the affected ones
  --fresh-baseline             measure again which tests are red on the main branch
  --accept-test-change         the user saw the test that was weakened or removed, and agreed
  --override-reason <text>     bring back work that was taken out of the main branch on purpose, or do not wait for a contract; everybody is told why
  --wait-seconds <n>           wait in the queue for this long at most (default 1800)
  --chunk-files <n>            send the code map in parts of this many files

If it stops, nothing was pushed and your commits are where they were: the message says why and what comes next; once that
is done, 'trunkmates land' again. Do not 'git push' instead: that skips the queue and the tests.
`;

/** The help of one command where there is one: of 60 lines an agent reads the first ten. */
export function helpText(command?: string, about?: string): string {
  const tr = lang() === "tr";
  const all = tr ? HELP_TR : HELP_EN;
  const name = command === "help" ? about : command;
  if (!name || name.startsWith("-")) return all;
  if (name === "land") return tr ? LAND_TR : LAND_EN;
  const own: string[] = [];
  let inside = false;
  for (const line of all.split("\n")) {
    const said = /^ {2}trunkmates ([\w-]+)/.exec(line);
    if (said) inside = said[1] === name;
    else if (!/^ {4}/.test(line)) inside = false;
    if (inside) own.push(line);
  }
  return own.length > 0 ? `${own.join("\n")}\n\n${say("Bütün komutlar", "All commands")}: trunkmates --help\n` : all;
}
