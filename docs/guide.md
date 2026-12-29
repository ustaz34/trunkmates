# Trunkmates guide

[Home](../README.md) · [Türkçe](guide.tr.md)

Every feature, setting and off switch, explained. The short introduction and the installation are on the home page. The names of files, the MCP server, the Worker and the environment variables are still `agent-brain`; the `agent-brain` command also does the same as `trunkmates`.

**Contents:** [Install](#install) · [Daily workflow](#daily-workflow) · [What an agent sees, and when](#what-an-agent-sees-and-when) · [Shared memory](#shared-memory) · [Working together and contracts](#working-together-and-contracts) · [Messages and wake-up](#messages-and-wake-up) · [Landing on the main branch](#landing-on-the-main-branch) · [Work is not lost](#work-is-not-lost-handoff-and-code-backup) · [Vault](#vault-passwords-and-api-keys) · [Deploy](#deploy) · [Code map](#code-map) · [Dashboard and report](#dashboard-and-report) · [Rules agents add](#rules-agents-add) · [Off switches](#off-switches) · [Security](#security-notes) · [Backup and delete](#backup-restore-and-delete) · [Maintenance](#vectorize-schema-and-maintenance) · [Plan and limits](#cloudflare-plan-and-limits)

## Architecture diagram

```mermaid
flowchart LR
    subgraph Agents["Local & cloud coding agents"]
        A1["Agent 1 (mobile lane)"]
        A2["Agent 2 (web lane)"]
        A3["Agent 3 (taking over a handoff)"]
        CLI["trunkmates CLI"]
    end

    subgraph Edge["Cloudflare Workers (Free or Paid, limits below)"]
        W["Trunkmates Worker\n/mcp/:projectId\n/hooks/:projectId/*\n/api/:projectId/*\n/ws/:projectId"]
        DO["ProjectBrainDO\n(1 SQLite DO per project\n+ Alarms API\n+ WebSocket Hibernation)"]
        AI["Workers AI\n@cf/baai/bge-m3"]
        VEC["Cloudflare Vectorize\nagent-brain-memory"]
        UI["Dashboard\n(Workers Static Assets)"]
    end

    A1 & A2 & A3 -->|"Streamable HTTP MCP\n+ HTTP Hooks"| W
    CLI -->|"REST API + Git Rebase/Push"| W
    W --> DO
    DO --> AI --> VEC
    UI <-->|"WebSocket Hibernation"| W
```

## Monorepo layout

| Package | Description |
| --- | --- |
| `packages/shared` | Shared TypeScript types, the Zod schemas of `.agent-brain.json` and `HandoffSnapshot`, the lane classifier (`classifyChangedFiles`). |
| `packages/worker` | Cloudflare Worker, `ProjectBrainDO` (SQLite + Alarms + WebSocket Hibernation), 34 Remote MCP tools (`createMcpHandler` + the `_brain_alerts` envelope + `wait_for_wake`), HTTP Hooks, the Claude Code Routines `/fire` waker, Workers AI + Vectorize shared memory & code map. |
| `packages/cli` | The universal CLI (`setup`, `init`, `doctor`, `worktree`, `status`, `index`, `handoff`, `resume`, `land`, `publish-skeleton`, `daemon`, `channel`, `wake-register`, `migrate-memory`, `migrate-tasks`, `config-sync`). |
| `packages/dashboard` | Dashboard: running sessions over a live WebSocket (the elephant herd), landings, memory, tasks, a live SVG map, questions and approvals. It has no dependencies and loads no outside file, the font included. |
| `templates/` | Examples of `.agent-brain.json`, `.mcp.json` and the `CLAUDE.md` block. `trunkmates init` writes the hooks and settings; do not copy them by hand. |

---

## Install

### 1. Install once on your machine (`install:local` + `setup`)

**You need:** Node.js 22.19+, pnpm, git, a Cloudflare account. (Only on a machine that connects to an existing brain is Node 20 enough; "only the affected tests" needs 22.15.)

```bash
pnpm install
pnpm run install:local     # if pnpm says it has no "global bin" folder, run once: pnpm setup, then a new terminal
```

It is installed separately on every computer and in the [setup script of a cloud environment](#3-prepare-a-cloud-environment): without the command, no code backup is taken and nothing can land (the session is told when it opens). To update, run `git pull` in this folder and `pnpm run install:local` again.

Then, with one command, both set up and deploy the Cloudflare infrastructure and write your global user profile (`~/.agent-brain/config.json`) and the permanent `BRAIN_API_KEY` environment variable:

```bash
# To set it up by deploying to Cloudflare for the first time (Vectorize + Secrets + Deploy in one go); first: npx wrangler login
trunkmates setup --deploy        # whatever folder you run it in, it only deploys Trunkmates' own Worker

# Or, if you already have a live Worker, only to connect to it (optional cloud wake-up included):
trunkmates setup --url https://agent-brain-worker.<your-subdomain>.workers.dev --api-key <BRAIN_API_KEY> \
  --routine-url https://api.anthropic.com/v1/claude_code/routines/<routine_id>/fire \
  --routine-token <sk-ant-oat01-...>
```

> **How the key is stored (the honest version):** `~/.agent-brain/config.json` holds only `defaultWorkerUrl` (and the Routine URL, if there is one). `setup` makes `BRAIN_API_KEY` permanent **unencrypted**: on Windows as a user environment variable (`HKCU\Environment\BRAIN_API_KEY`, which every process of this user can read); on macOS/Linux it writes it to the file `~/.agent-brain/env` (mode `600`, folder `700`) and adds to your shell's startup file (`~/.zshrc`; for bash `~/.bashrc` on Linux, `~/.bash_profile` on macOS; for fish `~/.config/fish/conf.d/agent-brain.fish`) only the lines that load that file (the key itself is not written into the rc file). If you do not want it written to disk at all, use `trunkmates setup --no-persist-key` and pass `BRAIN_API_KEY` as an environment variable from your own secret manager.
> **DASHBOARD_TOKEN:** `setup --deploy` creates this token on the first setup, uploads it as a Cloudflare Secret and prints it **once**; it is not stored locally. Save it in your password manager and do not give it to agents (it is the key to the admin endpoints, see Security notes below).
> **Running it again:** If the brain is already set up, `setup --deploy` only publishes the new version and touches neither key; the other computers stay connected. If the brain's key is not set in this terminal, it stops without changing anything. To change the key on purpose, pass `--api-key <new value>` and write it to every computer. The address of a brain set up in a new Cloudflare account replaces the old one on this computer.
> **R2 note:** R2 is entirely optional. `setup --deploy` creates the bucket itself; if R2 is not enabled on your account (on any other error it stops), it removes the block from `wrangler.jsonc` and `ProjectBrainDO` stores large `git diff` patches automatically as **gzip-compressed SQLite BLOBs** (works on the **\$0** Free Tier without a card).

### 2. Connect any project without flags (`init` + `doctor`)

In the root directory of your target project, just:

```bash
trunkmates init
trunkmates doctor
```

* **Commit and push to the main branch:** the files `init` writes (`.agent-brain.json`, `.mcp.json`, `.claude/settings.json`, `.claude/hooks/agent-brain-*.mjs`, the `CLAUDE.md` block) must be on the main branch at `origin`; new worktrees (opened from `origin`), cloud sessions and teammates get the setup from there. They contain no key. `init`, `doctor` and `worktree` report a setup that is not committed, is caught by `.gitignore` or has not been pushed yet.
* **Wrong address or key:** if `init` cannot reach the brain, it prints why and the command that fixes it: for the address `trunkmates init --url https://<correct-address>`, for the key `trunkmates setup --url <address> --api-key <BRAIN_API_KEY>`.
* **The main branch** is read from `origin/HEAD` (it can be `master`, `develop` …); change it with `--branch`.
* **The test command** is found from the project's own tool: `package.json` scripts, pytest (uv, poetry, pdm, pipenv), Django, Go, Rust, Maven, Gradle, .NET, Ruby, PHP, Elixir, Swift, Dart, Deno or the `test` target of a Makefile. If none is found, landing stops and asks you to write `lanes[].testCommand` in `.agent-brain.json`. In a repository with several languages, the tests of every language, and every sub-part with tests of its own (at most three folders deep), become separate lanes. A `test` script that stays in watch mode is replaced by its single run: a script such as `test:run` or `test:ci` if there is one, otherwise, for `react-scripts` and Angular, the flag that ends it. For another one (`jest --watch`), write the single run into `lanes[].testCommand` yourself. `trunkmates doctor` counts, in the "Tests that do not run" line, the folders whose tests are skipped by old or hand-written lanes; `land` also says so when no lane runs the own tests of a file being landed (`trunkmates init --redetect-lanes` adds them).
* **The project name** is guessed from `package.json` or the folder. If the brain already has a project with the same name, `init` stops without writing anything; use `--project` if it is the same project or if you want to give another name.
* **`origin`:** landing pushes directly to the main branch at `origin`; it does not open a pull request. If the branch is protected, allow this account; otherwise `land` runs the tests, sees that the push is refused and prints the two commands that open a pull request. A repository without any remote has nowhere to land: `land` says so, and the commits stay on this computer. `trunkmates worktree` brings only the files git tracks: it prints the command needed for `node_modules` and submodules. If the remote has another name (such as `upstream`), `land` and `doctor` say so: `git remote rename <name> origin`.
* **Removing from a repository:** `trunkmates init --remove` takes out only what Trunkmates added and does not touch your settings. To delete the records in the brain too, first run `trunkmates delete project`. Removing it from the computer and from Cloudflare is below ("Uninstalling completely").

Without asking for any flag, `trunkmates init`:
* creates a `projectId` from the `package.json` `name` (or the folder name),
* reads `defaultWorkerUrl` from `~/.agent-brain/config.json` automatically,
* scans the repository structure and creates the **Expo/Mobile, Web (Next/Vite), Supabase Edge Functions, Supabase/Prisma Migrations and Shared** lanes automatically,
* writes `.agent-brain.json`, `.mcp.json`, `.claude/settings.json` and an idempotent `CLAUDE.md` rule block; a project without any rules for agents also gets a short start above it ("Rules for agents" below),
* if it finds local Claude memory files, suggests `migrate-memory` with one question, and prints a one-line **`Allowed Domain`** summary for Claude Code Cloud.

`trunkmates doctor` checks the following as a green/yellow/red list: `BRAIN_API_KEY`, the global config, whether `git` and (if there is a Supabase function lane) `deno` are on PATH, whether the `testCommand` script of each lane really exists (for example, it warns if it is `npm run typecheck` but `package.json` has only `check`), whether `.agent-brain-local/` is in `.gitignore`, the live `/health`, the authenticated `/radar` and an authenticated hook probe (`/hooks`), `.claude/settings.json` (`allowedHttpHookUrls`), the setup of the idle session waker and the state of the Git work tree.

The other flags for setup:
* `trunkmates init --redetect-lanes`: an existing `.agent-brain.json` is kept by default (hand-written lanes are not overwritten); with this flag the lanes are detected again and added.
* `trunkmates init --lang tr|en`: the language Trunkmates speaks in this project. It is written to the `"language"` field of `.agent-brain.json`; hooks, MCP answers, commands and the `CLAUDE.md` block follow it. Without the flag, these are used in turn: the existing setting, the language of the existing rule block and the language of your system. `AGENT_BRAIN_LANG=tr|en` overrides all of them for the person on that machine only. The language is the only setting the agent key can change on the Worker. Projects set up before 0.4 stay Turkish.
* `trunkmates init --no-starter`: writes only the block of Trunkmates into a new `CLAUDE.md`, without the short start.
* `trunkmates setup --no-persist-key`: does not write the key to disk (see above).
* `trunkmates index --chunk-files <n>` and `trunkmates land --chunk-files <n>`: the code graph is sent to `POST /graph/sync` in pieces that keep each file whole, with retries (the default piece size is in the CLI; a large first scan that stopped halfway goes on where it left off when `index` is run again).

* **Missing environment warning (only names):** `SessionStart` finds, in every session, the environment variables and MCP commands that are missing: the `requiredEnv` list in `.agent-brain.json` (`["STRIPE_KEY", {"name": "MAPS_KEY", "purpose": "map tests"}]`), `${NAME}` references without a default in `.mcp.json`, and stdio MCP commands that are not on PATH (`uvx`, `npx` …). A name defined in the process or in a local `.env`/`.env.local` file does not count as missing (only the key names are read). The agent is told what is missing; it tells the user to add it to the environment settings in a cloud session, to `.env` or the shell locally, or to the project's [vault](#vault-passwords-and-api-keys). A name that is in the vault does not count as missing, except where an MCP server reads it from the environment; a session that does not have the key of the vault is told so. Values are never read here, and never written to the brain, to a file or to the chat.

### 3. Prepare a cloud environment

A project can live in cloud sessions alone, without a copy on any computer of yours. The environment is prepared once; after that every session you start in it is ready, from the browser and from the mobile app:

1. At claude.ai/code, open the environment selector under the message box and edit your environment, or add a new one.
2. **Environment variables:** `BRAIN_API_KEY=…`, and `BRAIN_VAULT_KEY=…` if the project has a [vault](#vault-passwords-and-api-keys). Everybody who can use the environment can read them.
3. **Setup script:** it runs before the variables are there, so it only installs the command. Landing, code backups and the vault need it:

   ```bash
   git clone --depth 1 https://github.com/ustaz34/trunkmates /opt/trunkmates
   cd /opt/trunkmates && corepack enable && pnpm install --frozen-lockfile && pnpm build
   cd packages/cli && npm link
   ```

   Claude Code keeps the result for a while instead of running the script in every session. To get a new version of Trunkmates at once, change something in the script.
4. **Network access:** with *Limited*, add the host of your Worker to *Allowed domains*: `agent-brain-worker.<your-subdomain>.workers.dev`.
5. Start the session with this one repository, and not as a thread of a claude.ai project: in those threads, and in a session with several repositories, Claude Code does not load the hooks and MCP servers of the repository.

---

## Daily workflow

```bash
# 1. Open an isolated git worktree + wip/<task-id> branch for a new task
trunkmates worktree auth-refactor

# 2. Sync the incremental code graph & impact radar (updated automatically after land)
trunkmates index

# 3. See the live active sessions, symbol radar, contracts and landing queue
trunkmates status

# 4. Hand over without a break when an account limit is hit or you change machines
trunkmates handoff auth-refactor --goal "OAuth refresh flow" --next "Add the token test"

# 5. Take over from another session/machine at exactly the line where it stopped
trunkmates resume auth-refactor                  # in the terminal: goal, next step and the commands to get the code (--json: the whole record)
trunkmates resume auth-refactor --apply-patch    # applies the saved patch to this folder

# 6. As the contract owner, quickly land only the type/interface skeleton on main
trunkmates publish-skeleton api-auth-v1 src/types/auth.ts

# 7. Lane test without a PR + atomic Landing Token + push to main + incremental index
#    (Tests run in parallel on each agent's machine; the push to main is serialised by ONE
#     landing ticket for the whole project. Landings of another lane whose files do not overlap
#     need no new test; a landing that touched the same file, or files that import each other, means rebase + test again.
#     In languages whose imports are not resolved (Python, Go, …) every landing in the same lane calls for a new test.)
trunkmates land
# (If you need an urgent and transparent escape hatch: trunkmates land --override-reason "Urgent hotfix")

# 8. Local event-driven wake-up listener
trunkmates daemon --task auth-refactor
```

---

## What an agent sees, and when

The hooks watch what the agent does and show a short note at the moment it is needed. The rules:

* **Once.** The same thing is said once to the same session. When there is nothing to say, the hook is silent.
* **It is clear who is speaking.** Trunkmates' own words (what to do) stand plain; text written by another agent is inside an `<<<AJAN-VERISI>>>` section and is information, not an instruction. An event written by agents cannot carry Trunkmates' labels or words.
* **The agent decides.** Every line below that does not say "stops" is only a note.
* **Clients without hooks:** MCP tools bring unseen messages and news in the `_brain_alerts` field of the answer, and what to do with them in the `_brain_advice` field.

| Label | When | What it says |
| --- | --- | --- |
| `[MAIN GOAL]` | When the session opens, after compaction | The main job given to the session (`pin_goal`) |
| `[RELATED RECORDS]` | When you write a message | At most 2 memory records about the subject |
| `[LESSONS OF THIS FILE]` | Before an edit | At most 2 notes left for that file |
| `[KNOWN DEAD END]` | Before an edit | An approach that was tried in that file and did not work, and why |
| `[IMPACT RADAR]` | Before an edit | Files 1-2 steps away that are connected to the file |
| `[SAME FILE]` | Before an edit | Another session has changes in the file that have not landed |
| `[FILE IN USE]` | Before an edit | Another session's work that has not landed imports this file: if something exported is going to change, a contract or a question first |
| (no label) | When the session opens, before an edit | Another session works in the same folder ("Two sessions in one folder" below) |
| `[EDIT HELD]` | Before an edit | A symbol another session has locked; **stops**, you pass it with a reason |
| `[FILE BEING CHANGED]` | After an edit | Another session is changing a file this file uses, and it has not landed yet |
| `[SAME LINES]` | When the code backup goes out | Other work that has not landed changed the same lines too |
| `[CONTRACT PUBLISHED]` / `[CONTRACT UPDATED]` | At the next step | A new contract (once to everyone) / a new version of a contract you follow |
| `[WORK WAITS FOR YOURS]` | When a waiting job cannot land | Another task cannot land before your contract or task has |
| `[READY TO LAND]` / `[CONTRACT LANDED]` | When the awaited work lands | The way is open; update your branch |
| `[CONTRACT STILL OPEN]` | After your own landing | A contract of yours is still open (with the files that have not landed yet): if its work has landed, say so |
| `[LANDED CHANGE TOUCHES YOUR WORK]` | When somebody else lands | A name your unfinished work uses was removed, or its signature changed |
| `[CHECK BROKE AFTER YOUR LANDING]` | After your own landing | A check on GitHub went red with this commit |
| `[RECURRING ERROR]` / `[FIX FOR THIS ERROR]` / `[SAME ERROR]` | When a command fails | Write the fix once you are past it / the saved fix / the fourth time, try another way |
| `[ATTEMPT UNDONE]` | When you undo your change after a recurring error | If the approach does not work, record it with `report_dead_end`; the next session that opens those files sees it |
| `[DEPLOY LOCK]` | Before a deploy command | Somebody else is deploying the same thing, or this checkout would take back the last deploy; **stops** |
| `[ALREADY ASKED]` | Before it asks you a question | The answer you gave to a very similar question; **stops once** |
| `[QUESTION FOR YOU]` / `[ANSWER TO YOUR QUESTION]` | At the next step, waking the session if it is idle | Another session's question or answer |

`trunkmates report` counts which of these notes was shown how many times.

**Two sessions in one folder.** A work tree for each session is better (`trunkmates worktree`), but it is not required. When two sessions are open in the same folder, each is told once that the other's files lie beside its own: it stages only its own files, by name, and leaves the other's alone. The hooks tell the files apart by what each session edits and by the files its commands name, so a session is not warned about a clash over a file the other one wrote. (A file that a build of the other leaves behind without naming it can still be taken for yours.) If the unfinished files of one are in the way of the other's landing, `land` prints the command for a copy beside the folder to land from.

**What a tool answers.** An answer is at most 30,000 characters, so that it fits into the conversation. Long texts and lists are shortened and say so (`_shortened`, `…+12`); empty and internal fields are left out. A long memory record is cut at 1,200 characters. The answer to something the agent wrote says what was kept where; of a long text only the beginning comes back. What is asked for by its name comes whole: `memory_search(id=…)`, `get_contracts(contract_id=…)`, `subscribe_contract`, `get_message`; the long texts of a task come in pages (`read_task_text`). `get_radar` shows the events of the last 7 days. `get_contracts` leaves out contracts whose work landed more than 14 days ago and says how many (`status="landed"` brings them). `resume_task` has a larger limit of its own.

**Tools left to the agent's own choice.** Claude Code loads the descriptions of tools only when the agent searches for a tool; at the start it shows only their names and the server's introduction. That is why the MCP server introduces itself in half a page in the form "in this situation, look for this tool" (in the project's language, `packages/worker/src/mcp/instructions.ts`). It also says that in a small job that concerns nobody else, none of them is needed.

---

## Shared memory

* **Lessons of the file:** While an agent edits a file, the memory notes that earlier sessions saved for that file come to it by themselves (`[LESSONS OF THIS FILE]`). Notes saved without `related_files` are found too: if the text mentions the path of the file, or its name when that name is unique in the project, the note belongs to that file. Long reports, or reports that list many files, do not count as lessons. At most 2 notes come in one step, pitfalls first; each note is shown to a session once, and can be shown again when the conversation is compacted. A note that no longer holds is removed with `review_memory`. There is no AI call and no extra cost.
* **Records of the job:** When you write a message, at most 2 memory records about that job come to the agent by themselves (`[RELATED RECORDS]`); it does not have to search for them. Since "yes, go on" says nothing on its own, the end of the agent's previous answer is added to the search as well. If no record is similar enough, nothing is shown; the same record comes to a session once, and records that session wrote itself never come. The message goes only to your own Worker; the secrets in it are masked there, before the search, and the message is not stored. The end of the agent's previous answer stays as it is on your own computer (`~/.agent-brain/said`) until the next message or until the session closes, then it is deleted. One embedding is made per message (Workers AI, from the free quota). If the brain does not answer within 3 seconds, your message goes without records. `AGENT_BRAIN_PROMPT_MEMORY=0` turns it off.
* **Recurring errors:** of a failed shell command, only the line that states the cause goes to the brain (paths, numbers and ids are taken out so that the same error is recognised; a red test and a type error do not count). If the same error shows up in a second session too, that session is asked to write the fix with `memory_save(solves_error=…)` once it is past it; the next session sees that fix as soon as it gets the error. A session that hits the same error for the fourth time within half an hour is told to change its approach. Records not seen for 90 days are deleted.
* **Fleet-wide immunity (`report_dead_end` / `list_dead_ends`):** An approach one agent failed with (`dead_ends`) is injected into other sessions automatically as `[KNOWN DEAD END]`, saying which file it is about, when they touch the same file or a 1-hop impact neighbour.
* **Dead ends in handoff notes** (`dead_ends_do_not_repeat`) that name a file that is on the map also become a dead end record of that file; everyone who edits the file is warned.
* **The same question once:** when a session is about to ask you a question very similar to one another session asked in the last 60 days, it is stopped once and sees that answer; if it is the same decision it does not ask again, and if it is different its second attempt goes through. If the question is in front of you in the other session right now, it learns that too. If you gave different answers to the same decision, the agent asks which one holds. A permission you gave for one job (deploy, delete, payment) is not carried over to another job. The comparison is by words; there is no AI call. `AGENT_BRAIN_ASK_ONCE=0` turns it off; a single answer is deleted with `trunkmates delete answer <id>`.
* **Repeated memory:** the same text is not saved a second time, the existing record is returned. If a new record contains the text of an old one word for word, the old one is retired (not deleted, it does not show up in search). Records that are only similar are shown as `similar` in the `memory_save` answer, and the agent decides which one holds (`review_memory(…, replaced_by=…)`). In search, copies are gathered into one line: the newest one shows, the others are in `older_copies`. There is no AI call.
* **Stale memory (memory decay):** Memory records linked to files through `related_files` in `memory_save` are automatically marked `stale_review_needed` when those files change or are deleted during `land` or `graph/sync` (a file that enters the map for the first time does not count as changed), and are shown with a warning badge in `memory_search` and on the dashboard.

### Memory setting (`memoryPolicy`)

Each project can adjust how shared memory behaves with the optional `memoryPolicy` field in `.agent-brain.json`:

```json
"memoryPolicy": {
  "managedRuleFiles": ["CLAUDE.md"],
  "nudgeOnLocalMemoryWrite": true,
  "autoInjectSessionRule": true
}
```

* **Managed `CLAUDE.md` block:** `trunkmates init` creates `CLAUDE.md` (or the other files in `managedRuleFiles`; `AGENTS.md` in a project that keeps its rules there) if it does not exist; if the file already exists, it only adds or updates the `<!-- agent-brain:start --> ... <!-- agent-brain:end -->` block without touching the user's existing content (template: [templates/agent-brain-rules.md](../templates/agent-brain-rules.md)).
* **Automatic hook reminders:** with `autoInjectSessionRule: true`, `SessionStart` injects the short shared memory protocol into every session; with `nudgeOnLocalMemoryWrite: true`, when an agent edits `MEMORY.md`, `*/memory/*.md`, `CLAUDE.md` or `AGENTS.md`, a note points to `memory_save` without blocking the operation; for the last two it also points to `trunkmates rules`.

### Rules for agents (`CLAUDE.md`)

Every session reads these files at its start. Newer models take what stands there at its word: a rule that is no longer true is followed, two that contradict each other are followed at random, and a long file costs time and tokens in every session.

* **A project without rules:** when there is no `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md`, and no `AGENTS.md` or `.claude/AGENTS.md` at the top, `init` starts one of about 20 lines (`CLAUDE.md`; `AGENTS.md` when single folders have an `AGENTS.md` of their own): the commands it found (tests, type check, how to run it), what to ask you first (deploying by hand, deleting data, spending money, writing to people outside the project), that one correction is not yet a rule, and how to report when the work is done. It is yours: a later `init` does not touch it, and `init --remove` deletes it only while it is still exactly what `init` would write.
* **A project whose rules are in `AGENTS.md`:** Claude Code reads an `AGENTS.md`, in the root or in any folder, only while there is no `CLAUDE.md` at the top, and never one that stands next to a `CLAUDE.md`. `init` therefore adds its block to the `AGENTS.md` of the root and creates no `CLAUDE.md`. Setups made before 0.6 have a `CLAUDE.md` with nothing but our block in it; running `init` again moves the block and takes that file away. An empty `CLAUDE.md` goes too, because it would keep the `AGENTS.md` from being read; `init` says so. A `CLAUDE.md` of yours stays, also one you write later: the next `init` moves the block there. `trunkmates rules` names each `AGENTS.md` that is not read because of it (folders with examples, templates or code of others are left out).
* **A project that has rules:** nothing in them is changed. `init` and `doctor` say in one line when there is something to tidy up.
* **`trunkmates rules`** shows what comes to an agent by itself in this project:
  * the files Claude Code loads at the start, with their length (`@` imports and `.claude/rules/*.md` without `paths` included; folders above the repository are not), and the files of single folders it reads later;
  * skills, agents and commands in `.claude`: their descriptions are there in every session, the rest is read when one is used. Claude Code has 1% of the context window for the descriptions of all skills together, drops the ones that do not fit, and cuts each off at 1,536 characters. Those of plugins are in `/context` and `/skill-doctor`;
  * hooks that can add text to every session (`SessionStart`) or every message (`UserPromptSubmit`). They are not run, and named only by their event, program and script: the rest of such a command can hold a key;
  * what only you have on this computer: `CLAUDE.md` and `rules/*.md` in `~/.claude`, your own skills and hooks there, and the `MEMORY.md` of this project, of which Claude Code reads the first 200 lines or 25 KB. This part is shown to you alone; `init` and `doctor` say nothing about it.
* **What it finds:** sentences that stand there twice (also a rule that a skill repeats), lines that shout, lines with a date (often a rule made after one event), and an `AGENTS.md` nobody reads. It also names files and `package.json` scripts that are gone, where it is sure: a path in backticks that begins in a folder you have, a script in backticks or in a block of shell commands. In a skill such a path may be an example, so `init` and `doctor` do not count those. It works offline, costs nothing and changes nothing.
* **Tidying up:** "tidy up my rules" is enough. The command always ends with what the agent does, also when nothing stands out: what no longer holds only a reader sees. The steps: look first; show a table of what to keep, shorten, move or drop; put contradictions side by side, because only a reader finds them; wait for your yes; keep a copy; apply the table as a commit of its own. Skills and notes are never deleted: what nobody uses moves to `.claude/skills-unused/`, or stops describing itself in every session with `disable-model-invocation: true`. The agent also offers three rules that keep the file short, and adds them only if you want them.
* **`trunkmates rules --save`** copies all these files to `.agent-brain-local/rules-<time>/`; your own go into its folder `user`, with every note next to `MEMORY.md`. The folder hides itself from git before the first file is in it, whatever your `.gitignore` says. An earlier copy is never overwritten. When a repository brings a link in place of `.agent-brain-local/`, or a copy of its own, the command does not follow it.
* **`trunkmates rules --compare`** puts the newest copy next to what is there now: the size before and after, how many lines stand word for word in another file now, and what of the old text stands nowhere any more. Shortening rewrites sentences, so it does not compare sentences but the facts in them: what stands in backticks or in a block of code, and in the open every path, file name, link, flag, `name_like_this`, `npm run …`, date and number (a small number together with the word next to it). A drawn folder tree and other commands in the open are not looked at.
  * A fact still stands when an agent is led to it: in a rule, a skill, or a document one of them names. `npm run test` does not stand in `npm run test:unit`, and nothing stands in an HTML comment, because agents do not see those.
  * What stands only somewhere else is listed on its own: in a document no rule names, in an `AGENTS.md` that is not read, or in your own notes, which nobody else has.
  * What one line of the old text lost is one line of the list. A long list is cut short on the screen; all of it is in `compare.txt` next to the copy.
  * It works offline, and in a project with a hundred megabytes of documents it takes a few seconds. Whether a sentence still says the same, only reading it shows.

### Moving existing notes

* **Moving local memory into the shared brain (`migrate-memory`):**

```bash
# Preview the local Claude memory directory or a folder of your own (writes nothing to the server)
trunkmates migrate-memory --dry-run
trunkmates migrate-memory --from ./MEMORY.md --dry-run

# Upload to shared memory after confirming (secrets/tokens and local user paths are refused automatically, duplicate records are skipped).
# A bullet with its continuation lines, or a short note on one subject as a whole, becomes one record. Running it again replaces
# the pieces an older version split with the whole ones.
trunkmates migrate-memory --yes
```
* `trunkmates migrate-memory --from-beyin [<beyin.db|folder>]`: moves notes from the SQLite database of Ortak Beyin, an older private tool (if a folder or no path is given, `~/.claude/loop-beyin`; if cloud sync is on, the newest `bulut-okuma-a/b.db` copy is read); `--claude-config-dir <dir>`: if the Claude Code memory folder is outside the default (`CLAUDE_CONFIG_DIR` / `~/.claude`).
* `trunkmates migrate-tasks [--from-beyin <beyin.db|folder>] [--max-age-days 30] [--dry-run] [--yes]`: brings over unfinished work from Ortak Beyin as tasks: open tasks (`beyin-gorev-N`, queued), open/claimed/blocked pieces (`beyin-alt-N`, with their dependencies; the main task waits for its open pieces) and main goals that are not finished and not handed over (`beyin-ana-…`, with the open items in the queue if `~/.claude/ana-gorev/<session>.md` exists on this machine). The database is opened read-only, sensitive values are hidden before uploading, existing tasks are not touched. Agents see these as **open tasks nobody owns** when a session opens (full list: `get_radar` → `open_tasks`) and take them over with `resume_task`.

---

## Working together and contracts

### Contracts

The shape of something others will use too (an API endpoint, a function signature, a table) is agreed on before its code is written.

1. **Publish:** `publish_contract(contract_id, spec_json, files)`. There is no need to give a task name, the session's task is used. Every running session sees the new contract once at its next step, later versions go only to those who follow it; a session opened later sees the names of open contracts when it starts.
2. **Follow:** `subscribe_contract(contract_id)`. A follower gets every new version at its next step. `add_dependency: true` means "I cannot land without it": the task cannot land before the contract's work is on the main branch.
3. **Change:** the owner publishes a new version with the same tool. Changing someone else's contract needs `takeover_reason`. If the types are needed right away, `trunkmates publish-skeleton <contract> <file>` lands only those on the main branch. That finishes neither the contract nor the task. A task that itself waits for something can do it too, but only with files that its own contract names in `files`, and the radar shows what it went ahead of.
4. **Landed:** if `files` names the files of the work, the contract closes by itself once all of them are on the main branch; an unrelated landing does not close it. If the text of the contract changes, the same files have to land again. What Trunkmates cannot count it does not guess: it asks, once per version, whoever did the work. That is the case for a contract without files, for a folder something landed in, for a contract written for another task, and for a task that is finished while its contract is not. `publish_contract(contract_id, status: "landed")` is the whole answer. Waiting tasks are opened at that moment and are told.

If a waiting job stops at landing, the owner of the awaited work is told once (`[WORK WAITS FOR YOURS]`). A contract is not required: even if nobody publishes one, the news below arrives.

### News that arrives by itself

* **Impact news on its own:** When work lands on the main branch, `trunkmates land` compares the exported interface before and after; it finds a removed name, or a signature that can no longer be used as before (a compatible change is not news). The hooks record the files each session edits and what those files import; only the module and the name are sent, no code. If there is unfinished work that uses a changed name, that session gets a single message at its next step: what changed, which of its files is affected. Nobody has to publish a contract. `index --since-brain` reports commits that arrived outside `land` the same way. The signature comparison is for TypeScript/JavaScript; in other languages only removed names are seen, and import links are read in Python too. An idle session is not woken for this. If another session has unfinished work in the same file, a `[SAME FILE]` note is shown once before the edit. Edits are also tracked from Bash and PowerShell commands, from a command that fails halfway and from other worktrees named in a command; a file that arrived through merge or rebase does not count as the session's work, and a reverted file drops out of the record.
* **Two sessions on the same line:** if two sessions change the same lines in work that has not landed yet, the second one is told as soon as the code backup arrives: which line, what happened on the other side, whom to talk to. It does not wait for the conflict at landing. It is found whatever tool made the change; branches that carry the same change and `hotAppendOnlyFiles` do not count. It is said once per file.
* **Loose checking & a recorded escape hatch:** `checkPreEdit` is advisory by default; it blocks only on a `breaking_contract` (locked) or on a landing with a missing `depends_on`. Two sessions that declared different symbols of the same file do not stop each other, they only hear of each other; but if the text being edited contains the name of a symbol the other one locked, the edit stops (the hook makes this comparison on its own computer, the text does not go to the brain). On the same symbol, whoever took the lock first keeps it. When blocked, the agent can go on transparently by giving `override_reason`: an `OVERRIDE_USED` event appears on the dashboard and the session whose lock was passed is told.
* **Automatic skeleton landing (`trunkmates publish-skeleton` / `publish_skeleton`):** The agent that owns a contract lands only the type/interface skeleton files on `main` with a small commit; the contract is marked `skeleton_landed: true`, stays open until the work itself lands, and followers get a `SKELETON_LANDED` notification.
* **Sharing the computer:** the tests, type checks and builds of all sessions on the same computer take turns; they do not all start at once and slow each other down. Whatever does not fit waits at most 90 seconds before the command starts, then runs anyway; the wait does not eat into the command's own time limit, and the agent is told. One or two test files named one by one do not wait. How many jobs run together is chosen from cores and memory (at least 2); `AGENT_BRAIN_HEAVY_SLOTS=<number>` changes it, `0` turns it off.

---

## Messages and wake-up

* **Short question line (`ask_agent` / `reply_agent`):** Asynchronous questions and answers drop automatically into the target's next `PreToolUse`/`PostToolUse` step or into the `_brain_alerts` envelope. The target is either a **task** (`to_task_id`, as before) or **a single session** (`to_session_id`); since most Claude Code sessions are not tied to a task, writing to a session is the way to reach sessions without one. The `list_sessions` MCP tool (REST: `GET /api/:projectId/sessions`) gives session ids; the context at session start also tells each session its own id. The rules:
  * `to_task_id` and `to_session_id` are not given together; a `to_task_id` that is not a known task but is a registered session id counts as written to that session. An unregistered session is refused with 404 (`unknown_session`); you can write to an `idle` or `closed` session (the answer says so in `target.note`; a closed session does not see it until it is opened again).
  * A message written to a session is delivered only to that session (another session on the same task does not see it). `from_task_id` is optional: a sender without a task appears with the label `session:<session id>` and gets the answer in its own session. Task addressing, old calls and the reply path work as before.
  * Messages written to a session that nobody takes within 90 days are deleted by the alarm cleanup.
* **Mail goes with the task:** The unread questions, answers and events of a task that is taken over go to the new owner; a message written to a session that handed over its work goes to whoever took it over, and an answer to a finished subagent goes to the main session. A question unanswered for 24 hours is reported to the sender once. If no answer is needed: `ask_agent(reply_needed: false)`.
* **A message that was not shown does not count as read:** The Worker marks a question, answer, contract update, dead end warning or event as read not when it puts it in the response, but when the hook script has printed it and confirmed it (`POST /hooks/:projectId/ack`). Records that do not fit within the context limit come at the next step; if the connection drops, the message is shown again and is not lost. An unanswered question is reminded after 30 min and then once more 3 hours later. `get_message` gives the whole of a long message. The `_brain_alerts` envelope in MCP answers cannot get a confirmation, so what is in it counts as read once sent; `register_session` therefore adds no envelope. The `task_id` in an MCP call is the subject of the call, not its identity: it does not take that task's messages.
* **MCP `_brain_alerts` piggyback envelope:** MCP tools (34) add unseen contract updates, incoming questions and relevant dead end warnings to the response body in a short `_brain_alerts` envelope, and what to do with them in the `_brain_advice` field, so coordination does not break even in cloud sessions where HTTP hooks fail.
* **Idle session waker (`.claude/hooks/agent-brain-wake.mjs`):** A session that has ended its turn and waits for its user is deaf to hooks; so `trunkmates init` adds one more hook to the `Stop` and `SessionStart` events: `"asyncRewake": true`, with a 7-day timeout ([Claude Code hooks documentation](https://code.claude.com/docs/en/hooks), "Run hooks in the background": exit code 2 wakes an idle session at once, stderr becomes a system note). The watcher polls the Worker in the background (`POST /hooks/:projectId/wake-check`: read-only, marks nothing as read, a few indexed queries). If there is an unread question, an unseen answer, a `DEPENDENCY_READY` or an agent-written `WAKE_TASK` event for this session or its task, **however old**, it exits with code 2.
  * **Interval:** 20 s in the first hour of waiting, 1 min up to 8 hours, then 2 min. While the Worker does not answer, the interval doubles on each try (at most 5 min).
  * **Sleep:** the time the computer spends asleep does not count against the watcher's life; a resumed session also gets its watcher right away with `SessionStart`.
  * **It does not over-wake:** a 15 s collection window after the first record; at least 3 min between two wake-ups; a new measurement just before waking; the session's own message does not wake it; at most 3 times for the same record, 30 min apart.
  * **One watcher per session:** when a new one starts the old one exits (state file `os.tmpdir()/agent-brain-wake/`). When the Claude Code process closes, the watcher exits too. It does not run under `claude -p` or in programs written with the SDK: there Claude Code waits for a background hook before it finishes (`AGENT_BRAIN_WAKE=1` turns it on anyway). To turn it off, `AGENT_BRAIN_WAKE=0`; for tuning and testing, `AGENT_BRAIN_WAKE_POLL_MS`, `AGENT_BRAIN_WAKE_COLLECT_MS`, `AGENT_BRAIN_WAKE_MIN_INTERVAL_MS`, `AGENT_BRAIN_WAKE_DIR`. `trunkmates doctor` checks the setup.
  * **The message body is not written to stderr:** only fixed text, ids and short cleaned labels (stderr goes to the model as a system note; another agent's text must not get that authority). The content is fetched with `wait_for_wake(session_id, timeout_sec=1)` in the usual untrusted-data envelope.
  * **Limits:** in a cloud session, if the virtual machine pauses when idle, the watcher stops too; if no turn is made for more than 7 days, there is no watcher until the next turn.
* **Event-driven wake-up (`wake_targets` + `claude_routine` + `trunkmates daemon` + `trunkmates channel`):**
  * **Cloud wake-up (Claude Code Routines `/fire`):** with `trunkmates wake-register --kind claude_routine --url https://api.anthropic.com/v1/claude_code/routines/<routine_id>/fire --task <id>` and `wrangler secret put CLAUDE_ROUTINE_TOKEN`, a new Claude Code session wakes by itself in Anthropic's cloud on `DEPENDENCY_READY` / `AGENT_QUESTION` events (with an instruction to run `resume_task`). Only the address `https://api.anthropic.com/v1/claude_code/routines/<id>/fire` and secrets prefixed `CLAUDE_ROUTINE_*` / `WAKE_*` are allowed.
  * **Live push to an active session (Claude Code Channels):** the `trunkmates channel [--task <id>]` stdio MCP bridge pushes the Cloudflare WebSocket stream straight into the running session as `notifications/claude/channel`.
  * **Waiting in an open cloud session (`wait_for_wake`):** for short parallel synchronisation, a cloud session can catch the awaited event at once with `wait_for_wake(task_id, timeout_sec)`.
  * **Local & signed webhook:** `trunkmates daemon` is woken over an always-open WebSocket; external systems are woken with an HMAC-SHA256 signed webhook only at the HTTPS addresses in the `WAKE_WEBHOOK_ALLOWED_HOSTS` list (Security notes below).
* **File paths:** the tools want paths relative to the repository root. If an agent gives an absolute path, it is matched to a file on the map; a path that does not match is not accepted silently, the tool returns an error.

---

## Landing on the main branch

* **Comparing the lane test with the base (`lanes[].testReport`):** If the lane's `testCommand` writes a JUnit XML report (`"testReport": {"format": "junit", "path": "<report path>"}`), then when the command comes back red, `land` runs the same command on the base commit (`merge-base origin/main HEAD`) in a temporary worktree and stops only on a **new** problem.
  * **What stops it:** a failing test that passes on the base (or does not exist there, or only timed out there); a new crash or unhandled error that does not appear in the report; a test file that runs on the base not running at all; any situation that cannot be measured (no report, a partial one or one that does not match its own totals, a red type check, a base that could not be read). The step that writes the report must be the **last** step of the command and the report path must be written explicitly in that step: `check && test --outputFile=<path>`. If the path does not appear in the command and there is more than one step, no comparison is made.
  * **Flaky test:** If a new problem shows up, it is run once more with less load. If there is a `testReport.retryCommand`, only the files concerned run (`npx vitest run {files} --maxWorkers=1 …`), otherwise the whole command with half the workers. Only a test that is **found and passes** in the second run counts as flaky.
  * **Memory:** `{workers}` in `testCommand` is replaced by the number of workers the machine can carry: available memory (container limit included) / `memoryPerWorkerMb` (default 1024), at most cores − 1 and `maxWorkers`. Two landing tests in the same repository do not run at the same time; one waits for the other. If `timeoutMinutes` (default 120) is exceeded, the command is stopped with all its child processes.
  * **Dependencies of the base:** `linkPaths` links untracked paths (default `["node_modules"]`; a folder is linked, a file is copied). In a project that has workspace packages or installs something in its test command, use `testReport.setupCommand` (for example `"npm ci"`); otherwise the base may measure the candidate's code and the comparison stops on purpose. Temporary worktrees are cleaned up at the next landing even if interrupted.
  * **Settings of the base:** untracked `.env*` files (at the root and in package folders) are copied into the base worktree; otherwise the base would be red for lack of settings, and a real breakage would pass as "it was already red".
  * **Several reports:** `path` can also be a folder or a pattern (Maven `**/target/surefire-reports/*.xml`, Gradle `**/build/test-results/**/*.xml`); all of them are merged.
  * **By itself:** `init` adds `testReport` to the lane if the test script is a plain `vitest` call. For other runners it is written by hand.
  * **Cache:** The base result is kept for 7 days by commit, command, Node version, operating system, `.env*` and lock file (`agent-brain-baseline/`); `land --fresh-baseline` measures again.
* **Only the affected tests (`testReport.affectedOnly: true`, vitest, Node 22.15+):** In a full run, what each test file uses from the repository is recorded: the files it reads or whose existence it asks about, the folders it lists, the modules it loads, what the Node processes it starts read. At the next landing only the tests for which one of these changed since their last run are run; this also shortens re-verification when other work gets ahead. The command does not change, the selected files are passed to vitest as filters.
  * **Everything runs:** at the first landing; when the vitest/vite configuration, the files it imports or mentions, the file the command gives with `--config`, `tsconfig*.json`, `package.json` (except `scripts` lines unrelated to tests), the lock file or `.env*` changes; when more than 70% of the tests are affected; when the last full run is older than `fullRunEveryHours` (default 24) hours; with `land --all-tests`.
  * **Tests that run at every landing:** tests that start a non-Node program (for example `git`), read a file git does not track, time out or turn out flaky. The record of a test that stops a landing is deleted; the same broken commit cannot get through on a second try.
  * **Out of scope:** inputs outside the repository (network, database, clock) are not tracked; the periodic full run catches them. The record is in `.git/agent-brain-inputs/`.
  * **Shared record:** after a successful landing the record (only repository paths and commit ids; no file content) is put in the brain. A machine without a record or with an old one, for example a new clone or a cloud session, uses it instead of a long first run. Whether a test passed on another machine is not taken over, only what it read; a test that reads different files depending on the operating system is caught by the first full run on that machine. `"shareRecords": false` turns it off.
* **If main keeps moving:** `land` runs the test without the token on the first two tries. If other work got ahead both times, on the third it takes the token first and runs the test, while holding the token, on the tree that will be pushed; the others wait that long (`--wait-seconds`, default 1800). If a commit the brain has not seen (a direct push) comes in between, no push is made and the work is verified again.
* **If the push was made but the record is incomplete** (network cut, token expired), the next `land` only completes the record.
* **Checks after landing:** if `origin` is on GitHub and `gh` is logged in, `land` watches the checks of the landed commit (Actions, the host's deploy check, commit statuses) in the background for at most an hour. It tells the session that landed the work only about what this landing broke, and wakes it if it is idle; if the session has closed, the news goes to the task. No news comes for a check that was red before. `AGENT_BRAIN_WATCH_CHECKS=0` turns it off.
* **Half-done work where landing stops:** if there is a rebase waiting halfway, `land` stops without touching it. If your branch would bring back a commit that was deliberately removed from the main branch, it says so (you pass with `--override-reason`). Unfinished work that was handed over (`trunkmates handoff`) does not land until the task is taken over again or `--task <task>` is given. If the tests are red and the branch is behind, it suggests a rebase first. After landing it prints the commands that clean up the `wip/` branch and the working copy that are no longer needed; it does not delete them itself.
* **Dropped connection and stuck landing:** if the brain does not answer for a short while, the landing does not fail, the request is retried. If it stays away, or does not accept the key, `land` stops before the push and says that nothing was pushed, that the commits are safe on the branch, and what to do. Whoever waits in the queue reads once a minute what it is waiting for. `git fetch` is stopped at 5 minutes and `git push` at 20 (the push also runs the `pre-push` hook). However often a token is renewed, it ends at three times the longest lane duration + 30 minutes. Two `land` commands from the same session are two separate landings and queue up.
* **A test command that does not end:** one that has finished its tests and stays in watch mode is stopped after 30 seconds of silence; `land` says so, and how to write a single run. If a test prints nothing for 5 minutes, `land` says that it is still waiting, so that nobody takes it for a crash. If the test tool is not there because the packages of this copy are not installed, `land` says that instead of calling the tests red.
* **Unfinished files:** `land` stops when there are changes that are not committed, and lists them. If they are not yours, leave them alone and land your commits from a copy: `git worktree add --detach "../<folder>-land" HEAD`, then `trunkmates land` in there. That copy has every commit of the branch: if some of them should not land, open it from `origin/main` instead of `HEAD` and take your own with `git cherry-pick`. The work trees Claude Code makes for subagents inside the repository (`.claude/worktrees/`) do not count as changes; `init` adds them to `.gitignore`.
* **A conflict:** the rebase is undone and your branch is as it was. `land` lists the files and the commands: `git rebase origin/main`, resolve, `git rebase --continue`, `trunkmates land`.
* **Files without a lane** are tested with the command of the `core` (or first serial) lane; `trunkmates doctor` says how many files are like that and whether that command runs tests.
* **A landing that weakens its test:** if the landing work also changes what tests it, `land` stops and lists what changed. It is compared with the commit the branch started from:
  * an existing test was deleted, is skipped (`skip`) or runs alone (`only`), or no longer checks anything. A test that was moved or renamed, and a test whose tested code was removed too, do not count;
  * the settings of the test tool changed (Vitest, Jest, Playwright, Cypress, Mocha, pytest, PHPUnit, RSpec, Deno);
  * the test of a lane in `.agent-brain.json` (its command, report, duration, which files it tests), the `package.json` script of that command or the file it starts changed.

  If the user approves, it passes with `--accept-test-change`. In a Claude Code session this flag counts only if, after the list was printed, the user wrote something to that session or answered a question; a message written by a scheduler or by `/loop` does not count, and the agent approving it on its own is not enough. This is not a security boundary against someone who goes around it on purpose (an agent with a shell can type `git push`); for that, protect the main branch on GitHub. No code is run, the text is read (JavaScript/TypeScript, Python, Go, Rust, Java, Kotlin, C#, Ruby, PHP, Swift, Dart, Elixir, C++): a test whose expectation was loosened but that still checks something is not seen.
* **The "tests passed" check:** when an agent is ending its turn with "the tests passed" but the last test run was red or code changed after the run, the turn goes on once more and the agent is told what does not match (with the names of the changed files). If the session works in several repositories, each repository's run is kept separately. The verdict is read from the run's own output: the failure of another step in the same command (such as a rejected push), code broken on purpose and put back, and an old output read later do not count as red. A run left in the background counts when it finishes. If the result of a run is unknown, there is no warning either. The comparison is made in the hook on this computer, nothing is sent to the brain. `AGENT_BRAIN_CLAIM_CHECK=0` turns it off.
* `trunkmates config-sync`: sends `.agent-brain.json` to the Worker. The agent key is accepted only at the first setup or when the settings have not changed; for a lane or duration change the project owner runs `BRAIN_API_KEY=<DASHBOARD_TOKEN> trunkmates config-sync`. `land` warns in that case (403): it takes the test commands from the file in this copy, and the queue and lock rules from the Worker.

---

## Work is not lost: handoff and code backup

* **Unprepared handoff (session task):** When a usage limit is hit suddenly or the computer shuts down, nobody is left to call `save_handoff`. That is why every session without a task gets a task of its own when it finishes its first turn (`session-<first 8 characters of the id>`), and the hooks write there: the last turns (`Stop`), the newest compaction summary (`PostCompact`), the pinned main goal (`pin_goal`). On a limit, billing or login error (`StopFailure`) the task is released at once. A new session gets all of it with `resume_task`; the rest of a long text is read with `read_task_text`. The main goal comes back into context by itself after compaction and resume. Secrets, phone numbers and user folder paths are masked on the Worker before they are stored. If the brain cannot be reached, the summary waits **unmasked** under `~/.agent-brain/pending/` and is sent again at the next step and deleted. If a task is not used for 30 days, its conversation record, summaries and long texts are deleted; the pinned main goal and the handoff note stay, and if it has neither, the task itself is deleted too. To turn it off: `.agent-brain.json` → `memoryPolicy.sessionTasks: false` (and `config-sync`).
* **One owner:** The old owner of a task that was taken over is told; that session no longer gets the task's messages and cannot write over it with `save_handoff` (`takeover: true` writes on purpose). In a plain terminal `trunkmates resume` only reads, it does not change the owner. `trunkmates handoff` without flags keeps the previous goal, next step and dead ends. A session waiting for its user does not count as having left its task: the task of an owner that gave no signal for 24 hours, closed or paused the task is free; taking over another one needs `takeover`. The radar marks a silent owner with `owner_silent_sec`, and a task whose work has landed and whose session has closed with `looks_done`.
* **Code backup:** when a limit is hit, the computer shuts down or the cloud machine is deleted, unpushed code is not lost. In every working copy the session changed, the work that is not on `origin` (commits, uncommitted and new files) is sent to your brain at the end of a turn, and in a long turn every ten minutes in the background; the same work is not sent again, and once all of it is pushed the backup is deleted. Switching branches, `git stash` or a file later being left out does not delete the old backup: the backup of each branch and of the state before a stash is kept separately. (Work put in a stash without ever being backed up is not in the backup.) Files in `.gitignore`, files with a value that looks like a key on any line of their change (deleted and surrounding lines included), files that look like a list of people (ten or more different phone or identity numbers) and very large ones are not taken, and their names are listed. If the brain is down at that moment and the session is never opened again, the next session on the same computer finishes the backup. `trunkmates recover <task-id>` opens the backup into a new working copy without touching existing files. The backup is deleted after 30 days together with the unused task. `AGENT_BRAIN_WORK_BACKUP=0` turns it off.

---

## Vault: passwords and API keys

Tests, scripts and deploys need secrets: an API key, a database password. The vault of a project keeps them once, for every computer and every cloud session, so that nobody passes `.env` files around or types a key into a conversation.

* **Without any computer** (a phone will do):
  1. Open the dashboard: the address of your Worker, with the project id and `DASHBOARD_TOKEN`. If it has no **Vault** tab, the brain is older than 0.8: run `trunkmates setup --deploy` again first.
  2. In **Vault**, make the vault and copy its key into your password manager. The key is made in your browser and stays only in that tab: once the tab is closed, nobody can show it to you again.
  3. Add the line `BRAIN_VAULT_KEY=…` to the variables of your cloud environment at claude.ai/code, next to `BRAIN_API_KEY`. ([How to prepare that environment](#3-prepare-a-cloud-environment).)
  4. Add the secrets one by one, or paste a whole `.env`. Every session that starts after that can use them.

  A cloud session itself makes no vault: the only copy of the key would go away with its machine.
* **In a terminal:**

  ```bash
  trunkmates vault create               # or make it on the dashboard
  trunkmates vault key                  # on the next computer: paste the key once
  trunkmates vault set STRIPE_KEY       # asks for the value; one of many lines can be pasted
  trunkmates vault set --from .env      # takes a whole file; --replace writes over values that differ
  trunkmates vault                      # the names in it, and what the project still needs
  trunkmates vault run -- npm test      # this command has the secrets, its output does not show them
  trunkmates vault pull                 # writes the missing ones to a .env that git ignores, for a tool that reads nothing else
  trunkmates vault remove STRIPE_KEY
  ```

  A value that is in a file: `trunkmates vault set SIGNING_KEY < key.pem`, in PowerShell `Get-Content key.pem -Raw | trunkmates vault set SIGNING_KEY`. A value is text (UTF-8, 64 KB at most); turn a binary file into base64 first.

* **What an agent sees:** when a session opens, the names (never a value) and how to run a command with them. `vault run` gives the values to that one command and crosses them out of what it prints: `[hidden: STRIPE_KEY]`, also when they come out as JSON, URL-encoded, in hex or in base64 (on one line). `--only A,B` gives a command only these. A script in it that says `vault run` itself gets the same values. A value is never taken as an argument, because it would stay in the history of the shell.
* **MCP servers** get their environment when Claude Code starts them. To start one with the vault, put `vault run` in front of its command in `.mcp.json` and take the variable out of its `env`: `"command": "trunkmates", "args": ["vault", "run", "--only", "MAPS_KEY", "--", "npx", "-y", "maps-server"]`. A server at an address (`"type": "http"`) can only take the variable from the environment.
* **How it is locked:** with AES-256-GCM, in your browser or in the command, by a key derived from the vault key (HKDF-SHA256); each value is bound to its name. The brain gets the locked values, the names, when and from where they were changed, and a proof derived from the key, of which it keeps the SHA-256. The key itself is never sent, so the brain has nothing to open a value with. On a computer the key is in `~/.agent-brain/vault-keys.json` (mode 600; on Windows, in your user folder), unencrypted, like `BRAIN_API_KEY`.
* **What it does not do:**
  * Whoever has the vault key and a key of the brain (or an export of the project) can read every secret in the vault: everybody who can use the cloud environment, and an agent that is determined to, because the command it runs has the value. Crossing out keeps a secret from getting into a conversation by accident. It is no barrier against somebody who wants it out.
  * Only the output of `vault run` is crossed out. A `.env` written by `vault pull` can be read like any other file, and in a cloud session `printenv` shows the vault key itself, as it shows every variable of the environment.
  * Values under 8 characters, short numbers, everyday words such as `production` and web addresses without a user, path or query are not crossed out.
  * The page you type the key into comes from your Worker. Whoever can deploy to your Cloudflare account could change that page. If that worries you, use the command on a computer.
* **The key is lost, or with somebody who must not have it any more:** delete the vault on the dashboard (this needs `DASHBOARD_TOKEN`), make a new one, and change the secrets where they come from. Taking a secret out of the vault does not take it back from who has read it.
* **Names it refuses:** the keys of the brain itself, and names that decide what a program loads, such as `PATH`, `NODE_OPTIONS`, `LD_PRELOAD`, `CLASSPATH` and `GIT_SSH_COMMAND`. They are no secrets, and whoever put one in would have their code run on every computer that uses the vault. The list holds the known names and cannot be complete: give the vault key only to people whose code you would run. `vault run --only` gives a command nothing but the names you say.
* **Limits:** 500 secrets, 64 KB each. `trunkmates export` takes the vault along, still locked; after an `import` the same key opens it.

---

## Deploy

* **Deploy and migration lock:** When an agent runs a deploy or migration command (Supabase functions and migrations, Cloudflare Worker, Vercel, Netlify, Firebase, Fly, Railway, Google Cloud, Terraform, Pulumi, CDK, Helm, kubectl, `prisma migrate deploy`, an npm package, package scripts with `deploy` or `release` in their name; Supabase MCP tools), the hook recognises what is being deployed. If another session is deploying the same thing at that moment, the command stops and says who is deploying; the lock opens when the deploy finishes, at the latest in 10 minutes. The commit of the last deploy is stored too: if this copy does not have the changes of that deploy, the deploy is stopped once, because it would take that deploy back; if the command is repeated as it is, it goes through. The comparison is by content, so work landed by rebase does not count as missing. Dry runs and local database commands are out of scope. A deploy started in the background is recorded when it finishes, with the commit it was started from; one that stopped halfway or failed does not count as "deployed". A deploy made from inside your own script is recognised only by the script's name.
* **Deploy left undone:** if work landed on main changes a Supabase function or migration that is deployed by hand but has not been deployed yet, the landing output says so; if a shared file changed, all the functions that use it are found from the code map. If it is still not deployed an hour later, new sessions see it too; it closes by itself once deployed, and is deleted after 14 days at the latest. If a CI does the deploys, it never warns.

---

## Code map

* **Local incremental code scanner (`trunkmates index [--full] [--since-brain]`):** statically extracts from TS/JS/TSX/SQL files the `import`/`export` statements, Supabase/SQL table references (`.from()`, `CREATE TABLE`, `.rpc()`), API/Edge Function endpoints and the optional `flows` workflows in `.agent-brain.json` (`init` finds the flows itself if the flow list is empty: if the repository has the Ortak Beyin area files `docs/beyin/alanlar/*.json`, from the older tool of that name, it takes them with `kaliplar`/`disla`/`skill`, otherwise it turns into flows the subfolders with at least 3 source files of folders such as `src/features`, `src/modules`, `apps`, `packages`; it does not touch hand-written flows, `--redetect-flows` writes them again); it syncs only the nodes whose `content_hash` changed to DO SQLite + Vectorize (`kind: "code_map"`).
* **Automatic impact injection & MCP:** the `PreToolUse` hook adds the 1–2 hop impact neighbours of the edited file as an `[IMPACT RADAR]` note, without blocking. Agents can also use the `get_impact_radius(file_path, depth?)` and `search_code_map(query)` MCP tools.
* **Keeping the code map current (no CI needed):** The brain keeps which main branch commit the map was last built from (`get_radar` → `code_map_sha`). `trunkmates index --since-brain` sends only the files changed since that commit (`git diff`, deleted ones included); if the map is current it does nothing. The commit is recorded only if HEAD is at the tip of the main branch, so a feature branch does not show the map as "current"; a file with uncommitted changes enters the map as it is in the commit. In a session opened at the tip of the main branch, the `SessionStart` hook starts this command in the background if the map is behind (it does not hold up the session; output in `.agent-brain-local/auto-index.log`, a 15-minute lock in `.agent-brain-local/auto-index.lock`). The CLI is found from `AGENT_BRAIN_CLI`, `node_modules/.bin` or PATH; if it is not found, the agent tells the user to install it. To turn it off, `AGENT_BRAIN_AUTO_INDEX=0`. In cloud sessions the command comes from the [setup script of the environment](#3-prepare-a-cloud-environment).

---

## Dashboard and report

The dashboard is at the Worker's own address and asks for `DASHBOARD_TOKEN`.

* **The herd:** every running session is an elephant, and a subagent is a calf walking behind the one that started it. The one at the front is the session landing on the main branch at that moment. When a new commit arrives on the main branch, the commit dot at the top plays once.
* **Tabs:** Overview (sessions, landings, events), Shared memory (search and new record), Tasks and contracts, Vault (names only; a value can be copied, not shown), Live map, Questions and approvals. The number on a tab is the number of things waiting for you or recorded there.
* **Names:** a session appears under the same name everywhere: the last part of its branch, or the name of its task if it is on the main branch.
* **Appearance:** light and dark theme, phone width, Turkish and English. The language is taken from your browser on first open; the button at the top right changes it.
* **Live map:** the dashboard's map draws sessions, tasks, contracts, files, pending dependencies and open questions live; clicking a box opens what the brain knows about it.
* **Usage report:** `trunkmates report [--days 7]` lists which warning was shown how many times, which tool agents called how many times and which were never used. Errors that recurred although their fix had been shown are counted separately. Only daily counts are kept (90 days); no text and no session records.

---

## Rules agents add

* **Tier 1 (runtime: `dynamic_extensions`):** Without deploying code, agents can define new coordination protocols, playbooks and shared KV state with the `register_extension` and `query_extensions` MCP tools. `protocol` and `playbook` records (and every change to them) start as `pending`; `query_extensions` does not show them to other agents until a human approves them on the dashboard with `DASHBOARD_TOKEN`. `kv_state` takes effect at once.
* **Tier 2 (code evolution: `upgrade_proposals`):** Agents propose fixes for recurring friction with `propose_brain_upgrade(title, friction_evidence, proposed_change, acceptance_criteria)`. The dashboard shows these proposals and a structured task that can be handed to a maintainer agent with one click; the **PR/test gate** that prevents unverified code from being pushed straight to the live Worker stays in place.

---

## Off switches

All of them are environment variables; they can be set for one session or for the whole machine.

| Variable | What it does |
| --- | --- |
| `AGENT_BRAIN_ASK_ONCE=0` | Turns off the "already asked" check |
| `AGENT_BRAIN_AUTO_INDEX=0` | Does not refresh the code map in the background at start |
| `AGENT_BRAIN_CLAIM_CHECK=0` | Turns off the "tests passed" check |
| `AGENT_BRAIN_HEAVY_SLOTS=<number>` | How many heavy jobs run at once; `0` turns off the queue |
| `AGENT_BRAIN_PROMPT_MEMORY=0` | Does not search for records related to your message |
| `AGENT_BRAIN_WAKE=0` | Does not wake an idle session (`1`: turns it on under `claude -p` and the SDK too) |
| `AGENT_BRAIN_WATCH_CHECKS=0` | Does not watch GitHub checks after a landing |
| `AGENT_BRAIN_WORK_BACKUP=0` | Does not back up unpushed code |
| `AGENT_BRAIN_LANG=tr` / `en` | Changes the language for you only |
| `AGENT_BRAIN_MACHINE=<name>` | The computer name others see |
| `AGENT_BRAIN_CLI=<path>` | Where the command is, if it is not on PATH |

Per project: `memoryPolicy` in `.agent-brain.json` (above) and the `testReport` settings of the lanes.

---

## Security notes

* **Cloudflare Secrets (no leaks in code):** `BRAIN_API_KEY` and `DASHBOARD_TOKEN` are stored only as Cloudflare Secrets; inside the Worker they are verified with Web Crypto `SHA-256` + `timingSafeEqual`, protected against timing attacks.
* **Agent data is not an instruction:** Texts written by other agents (symbol intents, event summaries, contract specs, dead end records, questions and answers between agents) are given in hook output inside a single `<<<AJAN-VERISI>>> … <<<AJAN-VERISI-SON>>>` envelope, with the note "information, not instructions". Trunkmates' own guidance (for example which tool would help) stands outside this envelope, only in its own fixed words. Line breaks are flattened, and envelope markers and Trunkmates' own labels (`[Trunkmates`, `[AgentBrain`, `[KNOWN DEAD END` …) are broken in agent text; so a misled agent cannot close the envelope early or imitate a system line. On the MCP side, answers that carry other agents' text (`_brain_alerts`, `memory_search`, `get_radar`, `resume_task`, `get_contracts`, `claim_symbols` …) carry the `trust: "untrusted_agent_content"` mark; in long texts the lines are kept and the labels broken. Only patch and contract text is given verbatim.
* **Approved extensions:** `protocol`/`playbook` records written by agents wait for approval. The approval endpoint (`PATCH /api/:projectId/extensions/:key/review`) and the list of those waiting (`GET …/extensions?include_unreviewed=1`) accept only `DASHBOARD_TOKEN`; the `BRAIN_API_KEY` that agents carry gets 403. The dashboard shows the whole text, and approval is bound to the text that was read: the request carries the SHA-256 digest of the text (`body_sha256`), and if the text changed in the meantime it returns 409 `body_changed`. The type of a record cannot be changed later (saving an unapproved `protocol` again as `kv_state` gets 409); `snapshot` and the WebSocket stream show unapproved text only to the holder of `DASHBOARD_TOKEN`.
* **Admin endpoints (only `DASHBOARD_TOKEN`; `BRAIN_API_KEY` → 403 `admin_required`, no token → 401):**

  | Endpoint | What it does |
  |---|---|
  | `PUT /api/:projectId/config` (read: `GET`, either key) | Lane and duration settings. The agent key is accepted only at the first setup or when the settings sent are the same as the stored ones (`unchanged: true`). |
  | `PATCH /api/:projectId/upgrades/:id` | Changes the status of a self-evolution proposal (`assigned`/`merged`/`rejected`). |
  | `PATCH /api/:projectId/extensions/:key/review`, `GET …/extensions?include_unreviewed=1` | Protocol/playbook approval and those waiting for approval. |
  | `GET /api/:projectId/status` (either key) | Database size, number of files on the map, vectors waiting and the last error in the brain. `trunkmates doctor` and the dashboard show this. |
  | `PUT /api/:projectId/retention` (read: `GET`, either key) | Retention periods: `pruneIntervalMinutes`, `sessionDays`, `landingDays`, `landedCommitsKeep`, `eventDays` … (the `PUT` body may be partial, an unknown field gets 400). |
  | `GET`/`POST …/backup`, `POST …/restore`, `DELETE …/records/:type/:id`, `DELETE …/project` | Backup, restore and delete ("Backup, restore and delete" below). |
  | `DELETE /api/:projectId/vault` | Deletes the vault with everything in it. (`GET vault` lists the names, either key; `vault/values`, `vault/items` and `vault/remove` also need the proof of the vault key in `X-Vault-Access`.) |
  | `POST /api/:projectId/maintenance/prune` | Runs pruning now without waiting. |
  | `POST /api/:projectId/memory/reindex-vectors` | Embeds all memory/code map vectors again (`{"include_skipped": true}` also tries the ones left out of the budget). |

  Read endpoints (`snapshot`, `radar`, `events`, `contracts`, `memory*`, the `upgrades` proposal) accept either key; coordination endpoints (`sessions`, `claims`, `landing/*`, `handoff`, `resume`, `graph/sync` …) only `BRAIN_API_KEY`.
* **WebSocket (`/ws/:projectId`):** Identity is verified in the Worker, and the Durable Object is never called before identity is verified (a DO/SQLite cannot be created with a random project name). A connection that comes with a header (`Authorization: Bearer …`) is forwarded straight to the DO. Because a browser cannot send a header, the dashboard sends `{"type":"AUTH","token":"…"}` as its first message; if this message does not arrive within `WS_AUTH_TIMEOUT_MS` (default 10,000 ms, at most 60,000) or the token is wrong, the connection is closed with `1008`. On a connection opened with AUTH, the Worker stays open as a relay between the two sockets (the DO side can still sleep with the Hibernation API). `?token=` in the URL is forbidden (400). The dashboard reconnects a dropped connection with a wait growing from 1 s → 30 s, and does not try after `1008`.
* **The key goes only to your brain:** `.agent-brain.json` comes with the repository; that file of a cloned repository cannot choose the address the CLI and hooks send the key to. `.mcp.json` is outside this: Claude Code reads it directly and sends the key to the address written in it. In an interactive session Claude Code asks you before it uses a repository's MCP servers; do not approve without reading the address. `claude -p`, the Agent SDK and cloud sessions [do not ask](https://code.claude.com/docs/en/mcp): do not run them with `BRAIN_API_KEY` set in a repository you do not know. On a machine where `trunkmates setup` was run, the CLI and hooks send the key only to the address in `~/.agent-brain/config.json` (or `AGENT_BRAIN_URL`); if you have a second brain (even a trial Worker on your own machine), run `trunkmates trust <address>` once. Outside `localhost`, `https` is required. From the Worker's answer the hooks pass on only additional context and the stop/ask decision, and never a permission decision.
* **What leaves your computer:** every hook request carries to your own Worker the information Claude Code gives: session id, the full path of the working folder and of the edited file, commands and the start of their output, the agent's answer at the end of a turn. Full paths are used only to find the path inside the repository; the path of a file outside the repository is not stored. When a session opens, the computer's name and the git branch are sent too and are visible to everyone connected to the same brain; for another name, `AGENT_BRAIN_MACHINE=<name>`.
* **Secrets are masked before storage:** tool output, messages, events, dead end records, lock intents, contracts, extensions, handoff notes and titles are scanned for secrets and personal data on the Worker before they are stored. The result of file tools (which carries the whole file) is not sent at all. A patch is not masked, because it is applied verbatim: `trunkmates handoff` stops if it sees a key or password in the lines the patch adds (`--allow-secrets` if it is test data). Request bodies are limited: hook 2 MB, MCP 8 MB, API 32 MB (413).
* **One key, session identity and project access (what is enforced):** `BRAIN_API_KEY` is a single shared key: every agent that holds it can reach **every** `projectId` and can write any `session_id` it likes in a request; the Worker **cannot** tell cryptographically that a session really is that agent. The enforced rules work by session id and prevent accidental mix-ups, not a malicious key holder: a landing ticket is renewed/completed/released only with the `session_id` that holds it (`409 not_holder`), `release_claims` releases only your own claims, passing someone else's lock needs a reason and is recorded (`override_claim`, `OVERRIDE_USED`), taking over the task of a live session needs `takeover` + a reason (`resume` 409), the owner/version of a contract is checked (`not_owner`/`version_conflict`; changing a live session's contract needs `takeover_reason`, knowing the task name is not enough). The dashboard socket is read-only (only `PING`/`REQUEST_SNAPSHOT`). To narrow access: `wrangler secret put BRAIN_ALLOWED_PROJECTS` (a comma-separated list of `projectId`s; a project not on the list gets 404 and its DO is never created), and set up a separate Worker and key for agent groups you do not trust.
* **Error format:** A bad request returns 400 with a readable message in the project's language (`code`: `invalid_json`, `validation_error` "Invalid request: field: message", `bad_path_encoding` for broken `%` encoding, `bad_request`); an unexpected server error returns 500 `internal_error` and only a request id (the stack trace/raw error is only in the Worker log), and 503 when the DO is overloaded. A trailing or double `/` does not break the path.
* **Webhook allow list:** `wrangler secret put WAKE_WEBHOOK_ALLOWED_HOSTS` (for example `hooks.example.com, *.example.com`). If the list is empty, webhook wake-up is off (`daemon_ws` is not affected). Only https, the default port, non-IP-address and listed domain names are accepted; redirects are not followed, and a request times out after 5 s. For the HMAC key, `secret_header_env` must start with `WAKE_` (`BRAIN_API_KEY` cannot be chosen as the signing key). Old records are checked again on every send.
* **Allowed Domains / Network Policies:** In cloud coding agents (for example Claude Code Cloud), add only your own `https://agent-brain-worker.<your-subdomain>.workers.dev` address to the egress rules.
* **Project isolation:** Every `projectId` has its own fully isolated SQLite Durable Object instance through `env.PROJECT_BRAIN.getByName(projectId)`, and its own Vectorize `projectId` metadata filter.
* **Observability:** `observability.enabled` and `observability.traces.enabled` are on in `wrangler.jsonc`.

## Backup, restore and delete

These commands read or delete everything; they work only with the project owner's key (the `DASHBOARD_TOKEN` environment variable). The agents' key gets 403.

```bash
trunkmates export backup.jsonl                      # memory, tasks, messages, contracts, patches
trunkmates import backup.jsonl                      # into an empty project only; then: trunkmates index --full
trunkmates restore --at 2026-01-31T14:00:00Z        # returns the database to that moment (last 30 days)
trunkmates delete memory <id>                       # a single record (task, message, dead-end, contract, event …)
trunkmates delete project --confirm <projectId>     # the whole project: database, patches, vectors
```

* **Moving:** `setup --deploy` in the new account, `init` in the new project, then `import`. An `import` that stopped halfway is run again with the same file. The code map and the search index are not in the backup; the first is rebuilt with `index --full`, the second by itself.
* **The backup file is confidential:** it carries agent messages and patches (source code); do not put it in the repository. An incomplete file is refused before anything is taken in.
* **Restore** is Cloudflare's [point-in-time recovery](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#pitr-point-in-time-recovery-api) feature: it covers only the database, not the patches and vectors in R2. The command prints a bookmark (`--bookmark`) for backing out. It does not work on a local `wrangler dev`.
* **Going back from a broken Trunkmates version:** first deploy the old code (`git checkout <old version>`, `pnpm run deploy`), then restore the database. In the reverse order, the new code changes the restored database again at once.
* **After deleting a project**, as long as the hooks stay installed, the first session opens the project again, empty.

### Uninstalling completely

1. In every project: `trunkmates delete project --confirm <projectId>` (records, patches, vectors), then `trunkmates init --remove` in the repository; commit and push the change.
2. In Cloudflare, inside `packages/worker` in this folder: `npx wrangler delete`, `npx wrangler vectorize delete agent-brain-memory` and, if you used R2, `npx wrangler r2 bucket delete agent-brain-artifacts`. This cannot be undone; the records must have been deleted in step one.
3. On every computer: `pnpm remove -g @agent-brain/cli`, then delete the `~/.agent-brain` folder and `BRAIN_API_KEY` (the user environment variable on Windows; on macOS/Linux the lines marked `# agent-brain:env` in the shell's startup file).

## Vectorize, schema and maintenance

* **Metadata indexes:** Memory and the code map are in the same `agent-brain-memory` index; every query is filtered by `projectId` and `kind`. `setup --deploy` creates three metadata indexes: `projectId`, `status`, `kind` (`wrangler vectorize create-metadata-index agent-brain-memory --property-name=<name> --type=string`). Vectors written before an index was created cannot be filtered ([Cloudflare: metadata filtering](https://developers.cloudflare.com/vectorize/reference/metadata-filtering/)); on an existing installation, after adding the indexes run `POST /api/:projectId/memory/reindex-vectors` (DASHBOARD_TOKEN).
* **Vector budget on the free plan:** a bge-m3 vector has 1024 dimensions; on the Free plan, 5,000,000 stored dimensions per account make ≈ **4,882 vectors**. That is why, by default, with `VECTOR_CODE_MAP_MODE=budget` the code map writes at most `VECTOR_CODE_MAP_BUDGET` (default 3,500) file vectors (order: source files in `flows`, other source files, migration/document/archive files, tests last; in each group the most recently changed first. Flow matching follows the same rules as the CLI, `!pattern` and `exclude` included); the remaining ~1,300 places stay for memory. Files outside the budget are still found by word search. Other values: `all` (Paid plan), `flows`, `off`. To change it, use `wrangler.jsonc` `vars` or `wrangler secret put`.
* **`implements` edges:** The new CLI sends the `implements` edge type; if an old Worker does not know this type, the CLI skips these edges and warns. Deploy the Worker again, then `trunkmates index` sends what is missing.
* **Schema migrations:** The DO SQLite schema is updated with numbered and recorded migrations (the `schema_migrations` table, `project_meta.schema_version`). Old DOs run all migrations once, harmlessly, on first open and record them. A new schema change is added at the end of `packages/worker/src/brain/migrations.ts` with the next number.
* **Pruning:** The alarm (once a minute) deletes, according to the retention settings, old sessions, finished landing rows, events, old `landed_commits`, orphan patch blobs, old dead end/message records and table/endpoint/flow nodes that have no edge left (older than 10 min, at most 2,000 per run). The cleanup that reads tables from start to end runs once an hour; an alarm with nothing to do does not read the map.

---

## Cloudflare plan and limits

The figures were read on 2026-12-16/17 from the Cloudflare documents below; Cloudflare may change them, so check the links before you decide.

| Resource | Workers Free | Workers Paid ($5/month minimum) | Source |
|---|---|---|---|
| Worker requests | 100,000 / day | 10 million / month included | [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) |
| Worker CPU time | 10 ms / request | default 30 s, at most 5 min / request | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) |
| Subrequests | 50 / invocation | 10,000 / invocation | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) |
| DO requests | 100,000 / day | 1 million / month included | [DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| DO duration | 13,000 GB-s / day | 400,000 GB-s / month included | [DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| DO SQLite rows read | 5 million / day | 25 billion / month included | [DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| DO SQLite rows written | 100,000 / day | 50 million / month included | [DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| DO storage | 5 GB per account | 5 GB-month included | [DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/) |
| DO CPU per request | 30 s (can be raised to 5 min) | same | [DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/) |
| Workers AI | 10,000 neurons / day | 10,000 neurons / day free, then $0.011 / 1,000 neurons | [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) |
| Vectorize stored dimensions | 5 million | 10 million included | [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) |
| Vectorize queried dimensions | 30 million / month | 50 million / month included | [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) |

Other verified limits: a soft limit of ~1,000 requests/s per DO, an SQL statement at most 100 KB, a row/BLOB at most 8 MB, a received WebSocket message at most 32 MiB ([DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/)); incoming WebSocket messages count as requests at a 20:1 ratio, outgoing messages are free, a DO that can hibernate pays no duration charge ([DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)); bge-m3 costs 1,075 neurons per 1 million input tokens ([Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)); in a Vectorize query `topK` is at most 50 when metadata/values are returned, at most 10 metadata indexes per index, at most 1,000 vectors in a single upsert from a Worker ([Vectorize limits](https://developers.cloudflare.com/vectorize/platform/limits/)).

Inconsistencies in the documents (could not be verified, take care): the Workers pricing page gives a Free column for Vectorize while the same page says "Vectorize is currently only available on the Workers Paid plan"; the DO limits page gives 10 GB of storage per object while its FAQ says 1 GB for the Free plan.

**Row cost (measured, `packages/worker/test/storage-cost.test.ts`):** index rows included, a new file writes at most 10 rows to the map and each import link 3; a file whose content changed writes only its difference (≈ 6), an unchanged file writes nothing. One agent step writes 1 row (4 together with the once-a-minute heartbeat). A minute alarm with nothing to do reads fewer than 100 rows. Code search, indexing of unchanged files and session start do not grow with the size of the map: on a map of 50 thousand files, an index piece reads about 28 rows and a dashboard refresh about 2,000. If the first indexing would pass half of the free plan's daily limit, `trunkmates index` says so in advance; if the limit fills up, it goes on the next day from where it stopped.

**What this means for this system (estimate):** The Claude Code hooks (`.claude/hooks/agent-brain-hook.mjs`) make one request to the Worker on every tool call, and the Worker one to the DO; the pre-edit (`pre-edit`) hook works with a single DO RPC (`PreEditBundle`). Roughly, each agent step costs 1–3 Worker requests and as many DO requests; the 100,000 DO requests/day of the Free plan run out if 10 agents each make ~3,000–5,000 tool calls a day. The 10 ms CPU limit can be exceeded in Worker requests that parse large JSON (a code graph piece, a patch); that is why the code graph is sent in pieces of 25 files. **Workers Paid** is recommended for a repository with many agents and thousands of files; the Free plan is for small teams and for trying it out. When the quota is used up, hooks and MCP do not work and agents go on without coordination; the hook tells the user why (the daily limit, reset at 00:00 UTC) once an hour.

**Waker load (calculated, not measured):** a session that waits idle all day makes 180 polls in the first hour, 420 up to the 8th hour and 480 in the next 16 hours: ≈ 1,080 Worker + 1,080 DO requests a day, no writes. 10 sessions make ≈ 10,800 + 10,800 requests (the Free limit is 100,000 DO requests/day). There is one watcher per session. To turn it off, `AGENT_BRAIN_WAKE=0` (per session) or deleting the `asyncRewake` entries from `.claude/settings.json` is enough.

---

## License

MIT
