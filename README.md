<p align="center">
  <img src="docs/images/banner.svg" alt="Trunkmates. Many coding agents. One memory, one trunk." width="100%">
</p>

<p align="center">
  <a href="#what-an-agent-sees-and-when">What it does</a> &nbsp;|&nbsp;
  <a href="#install">Install</a> &nbsp;|&nbsp;
  <a href="#daily-use">Daily use</a> &nbsp;|&nbsp;
  <a href="#security">Security</a> &nbsp;|&nbsp;
  <a href="#cost">Cost</a> &nbsp;|&nbsp;
  <a href="docs/guide.md">Guide</a> &nbsp;|&nbsp;
  <a href="README.tr.md">Türkçe</a>
</p>

Trunkmates connects the coding agents that work on one repository: the sessions on your laptop, the ones in the cloud, and the ones of the people you work with. They share what they learn, see what the others are changing, and land on the main branch one at a time. It runs on your own Cloudflare account and connects to Claude Code through hooks and MCP.

<img src="docs/images/film-en.webp" alt="A herd of elephants walks along the trunk. Two groups tear one file apart. One trips over a stone and puts up a sign, and the others step over it. Two build a bridge from both ends and meet in the middle. One falls asleep and another carries its box on. They pass a barrier one at a time and each leaves a commit." width="100%">

<p align="center"><sub>48 seconds. With sound: <a href="https://github.com/ustaz34/trunkmates/releases/download/v0.6.0/trunkmates-en.mp4">English</a>, <a href="https://github.com/ustaz34/trunkmates/releases/download/v0.6.0/trunkmates-tr.mp4">Türkçe</a> (12 MB each).</sub></p>

## What it does

| When you run several agents | With Trunkmates |
| --- | --- |
| Each session makes the mistake another one made yesterday. | What one agent learns is stored once and shown to the others when they edit the file it is about, or when you write about it. |
| The same error costs every session half an hour. | The fix one session found is shown to the next one as soon as the error appears. |
| Two sessions change the same function and find out at the merge. | Before an edit, an agent is told who else works on that file and whose unfinished work uses it. If both change the same lines, they hear of it long before the merge. |
| Two sides of one job are written at the same time and do not fit together. | One agent publishes a contract: what its API will look like. The others see it without asking, follow it, and hear of every change. |
| A usage limit hits in the middle of the work. | Another session takes the task over at the same step, on any machine. Code that was not pushed yet is backed up while you work. |
| Two landings push over each other. | `trunkmates land` runs the tests of what you changed and pushes, one landing at a time. No pull request needed. |
| An agent makes a red test pass by weakening it. | A landing that deletes, skips or empties a test stops until you agree. |
| Two agents deploy the same thing at once. | The second one is stopped and told who is deploying. So is an old checkout that would take back a newer deploy. |
| Every computer and every cloud session needs the API keys again, and they end up in a chat. | They are in the project's vault, locked before they leave your browser. An agent runs a command with them and does not see them. |
| You carry messages between terminals, and answer the same question in three of them. | One session asks another, and an idle session is woken for the answer. A question you have already answered comes with that answer. |

## An example: two agents, one job

You ask one session for an orders API and another for the page that shows the orders. Both start at the same time.

1. **The API session** writes down what it is going to build before it builds it:

   ```
   publish_contract("orders-api", "GET /orders → { id, total }[]", files: ["api/orders.ts"])
   ```

2. **The page session** did not ask for anything. At its next step it reads:

   ```
   [CONTRACT PUBLISHED] Another session announced what something it is going to write will look like (below).
   If your work will rest on it, follow it with subscribe_contract and you see every change by itself; …
   … 'orders-api' v1 …: GET /orders → { id, total }[]
   ```

   It follows the contract, says that it cannot land without it, and starts on the page.

3. The API session finds out that `total` has to be in cents and publishes version 2. The page session reads `[CONTRACT UPDATED]` and changes its code now, not after a failed merge.

4. The page is ready first. `trunkmates land` does not let it in yet, because the API it calls is not on the main branch. The API session reads `[WORK WAITS FOR YOURS]`.

5. `api/orders.ts` lands. The contract closes by itself, the page session reads `[READY TO LAND]`, and lands.

You typed two messages. Without a contract, word would still have gone out the moment one of them edited a file the other uses. The contract does it while that file does not exist yet.

## What an agent sees, and when

An agent does not remember thirty tools, and it should not have to. The hooks watch what it does and say one short thing at the moment it matters, once. When there is nothing to say, they say nothing.

| Moment | What the agent is told |
| --- | --- |
| The session opens | The job it was given, who is working on what, contracts that are open, unfinished tasks it could take over |
| You write a message | Up to two saved decisions or pitfalls about that job |
| It shares a folder with another session | Whose files lie beside its own, so that it commits only its own |
| Before it edits a file | Lessons earlier sessions saved for that file, approaches that failed there, who else has changes in it that have not landed, whose unfinished work uses it, which files depend on it |
| After the edit | Another session is changing a file this one uses, or has changed the same lines |
| A command fails | The fix saved for this error. If there is none and another session has seen the error too: save it once you are past it. The fourth time in a row: try another way |
| It undoes a failed attempt | Write the approach down, so that the next session does not try it again |
| Somebody else lands | A function your unfinished work uses was removed, or takes other arguments now |
| After its own landing | A check that was green before (GitHub Actions, your host's deploy) is red |
| Before it deploys | Somebody is deploying the same thing, or this checkout lacks what the last deploy brought |
| Before it asks you | The answer you gave another session to nearly the same question |
| It says the tests pass | The last run was red, or code changed after it |
| It waits for you | It is woken when a question or an answer comes in |

Almost all of this is a note, and the agent decides. It is stopped in few places: at a function another session has locked, at a deploy that would collide with another one, once at a question you have already answered, and at a landing that is not safe. For all of them there is a way through that leaves a record.

The rest is up to the agent. Trunkmates introduces itself to Claude Code in half a page that says in which situation which tool helps, so it looks for the right one without a word from you.

## The parts

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/how-dark.svg">
  <img src="docs/images/how-light.svg" alt="Sessions on a laptop, in the cloud and on a colleague's machine share one brain on your Cloudflare account and land on main one at a time." width="100%">
</picture>

**Shared memory.** Decisions, pitfalls and fixes, searched by meaning and by word. A record belongs to the files it is about; when those change, it is marked for review. The same text is not stored twice, and a newer record retires the one it replaces.

**Contracts.** The shape of an API, a function or a table, agreed on before the code exists. A contract has an owner, versions and followers. Name its files, and it closes when they have all landed; a job that depends on it lands after it. `trunkmates publish-skeleton` puts only the types on the main branch, so that others can compile against them right away.

**Map of the code.** Who imports whom, which file touches which table or endpoint. It is what makes "whose work uses this file" and "what does this change break" possible. It updates itself with each landing.

**Landing.** Tests run on your own machine, in parallel; the push waits for its turn. A test that was red before your change does not stop you, one that you broke does, and an unstable test is run again before it counts (this needs a test report, which is set up by itself for Vitest). With Vitest, one setting makes only the tests run that a change can affect. After the push, the checks on GitHub are watched for you.

**Nothing is lost.** At the end of each turn, code that is not on the remote yet is saved to your brain. The task keeps its goal, its last steps and the summary of the conversation. When a limit hits or a laptop closes, another session runs `resume_task` and goes on. Your main goal comes back after every compaction.

**One computer, many sessions.** Test runs, type checks and builds of all sessions on a machine take turns, so that ten agents do not bring it to a halt.

**Rules for agents.** What `CLAUDE.md` says is read by every session at its start, so it has to be short and true. A project that has none starts with a few lines that `init` writes: its own commands, what to ask you first, when a correction becomes a rule, how to report back. They are yours to change. A project that has rules keeps them. If they are in `AGENTS.md`, `init` adds its block there and creates no `CLAUDE.md`, because Claude Code reads no `AGENTS.md` at all once there is one. When a file grows past 200 lines, names files that are gone or says the same thing twice, `init` and `doctor` say so.

**Tidying up without losing anything.** Rules pile up, and so do skills. Tell your agent "tidy up my rules": `trunkmates rules` shows it what comes to an agent by itself in every session (rule files, what the skills say about themselves, hooks that print text, your own rules and notes), and what is out of date or stands there twice. The agent then makes a table of what to keep, shorten, move or drop, puts rules that contradict each other side by side, and waits for your yes. Before the change it keeps a copy; afterwards `trunkmates rules --compare` names each command, path, link, date and number of the old text that no agent would find any more. Nothing is rewritten by itself, and no skill or note is deleted.

**Messages.** To one session or to whoever has the task. A message moves on with the task, counts as read only when it was really shown, and wakes a session that is idle.

**Vault.** Passwords and API keys that tests and scripts need, kept once for every computer and cloud session. Make it on the dashboard, from a phone if you like; its key is made in your browser and goes into your password manager and your cloud environment. The brain stores the secrets but cannot read them. `trunkmates vault run -- npm test` gives them to that one command and crosses them out of what it prints, so a test run does not put them into the conversation. It protects against accidents: somebody who has the key can open the vault.

**Dashboard.** Every running session is an elephant on its way to the trunk. Below it are the landings, the shared memory, the tasks and contracts, a live map of who touches what, and what waits for your word. The Worker serves it at its own address; it asks for `DASHBOARD_TOKEN`.

<img src="docs/images/dashboard.png" width="800" alt="The dashboard: six elephants walk along the trunk, each with the name of a session. The first one touches the last commit.">

`trunkmates report` shows which of these notes were given in the last days and which tools were used, so you can see whether it earns its place.

The [full guide](docs/guide.md) describes every feature, setting and switch.

## Install

You need Node.js 22.19 or newer, pnpm, git and a Cloudflare account. Node 20 is enough on a machine that only connects to an existing brain.

```bash
git clone https://github.com/ustaz34/trunkmates
cd trunkmates
pnpm install
pnpm run install:local       # puts the trunkmates command on your PATH
npx wrangler login
trunkmates setup --deploy    # creates the search index, the keys and the Worker
```

If pnpm says it has no global bin folder, run `pnpm setup` once and open a new terminal.

> [!NOTE]
> Trunkmates is not on npm. Do not run `npx trunkmates` or `npx agent-brain`: whatever those names hold there is not this project.

The first `setup --deploy` prints `DASHBOARD_TOKEN` once. Keep it in a password manager and do not give it to agents: it approves playbooks, changes settings, and exports or deletes projects. `BRAIN_API_KEY` is the agents' key. It is stored unencrypted for your user: in the user environment on Windows, in `~/.agent-brain/env` (mode 600) elsewhere. Open a new terminal afterwards, so that the key is in its environment.

Running `setup --deploy` again publishes the new version and leaves both keys as they are.

**On another machine**, clone and install the command the same way, then connect to the same Worker:

```bash
trunkmates setup --url https://agent-brain-worker.<subdomain>.workers.dev --api-key <BRAIN_API_KEY>
```

**For cloud sessions**, the environment at claude.ai/code is [prepared once](docs/guide.md#3-prepare-a-cloud-environment): two variables, a short setup script, one allowed address. After that a project can live in the cloud alone.

If the project has a vault, its key goes there too: on a computer, `trunkmates vault key` in the folder of the project; in a cloud environment, the variable `BRAIN_VAULT_KEY`. Hand it to a teammate through a password manager, not in a chat.

## Connect a repository

```bash
cd your-project
trunkmates init
trunkmates doctor
```

Commit the files `init` writes (`.agent-brain.json`, `.mcp.json`, `.claude/settings.json`, `.claude/hooks/agent-brain-*.mjs` and `CLAUDE.md` or `AGENTS.md`) and push them to the default branch. New worktrees, cloud sessions and teammates get the setup from there. The files hold no key.

* The repository needs a remote named `origin`, and your account must be allowed to push to its default branch. Where it is not, `trunkmates land` runs the tests and prints the commands for a pull request.
* `init` finds the test commands of `package.json` scripts, pytest, Django, Go, Rust, Maven, Gradle, .NET, Ruby, PHP, Elixir, Swift, Dart, Deno, and the `test` target of a Makefile. Every language of a mixed repository, and every part with tests of its own, gets a lane. If it finds none, landing stops until you set `lanes[].testCommand` in `.agent-brain.json`.
* If the project has no rules for agents yet, `init` starts a short `CLAUDE.md` with its commands and what to ask you first (`--no-starter` leaves that out). To one that exists it only adds a block of its own.
* If `init` cannot reach the brain, it says why. Wrong address: `trunkmates init --url https://<address>`. Wrong key: `trunkmates setup --url <address> --api-key <BRAIN_API_KEY>`.

## Daily use

You work as before. The hooks do most of it without being asked. The commands:

```bash
trunkmates worktree my-task      # a separate worktree on branch wip/my-task
trunkmates status                # who is working on what
trunkmates land                  # test and push
trunkmates handoff my-task       # leave the task for another session
trunkmates resume my-task        # what it is, what comes next, how to get its code
trunkmates recover my-task       # open the backup of code that was never pushed
trunkmates vault run -- npm test # a command with the project's secrets, which its output does not show
trunkmates report                # which warnings were shown, which tools were used
trunkmates rules                 # what comes to agents in every session, what is out of date, how to tidy up
trunkmates rules --compare       # after tidying up: what moved where, what stands nowhere any more
```

Agents reach the same things through 34 MCP tools, such as `memory_search`, `publish_contract`, `ask_agent`, `save_handoff` and `resume_task`.

## Before you start

* **Language.** Everything Trunkmates says comes in English and Turkish: commands, hook notes, MCP answers, the rules in `CLAUDE.md` and the dashboard. `init` takes the language of your system and writes it into `.agent-brain.json` (`"language"`), so the whole project reads the same one; `trunkmates init --lang en` changes it. `AGENT_BRAIN_LANG=tr` or `en` changes it for you alone, and the dashboard has its own button.
* **Editors.** The automatic part is written for Claude Code and tested with it. Another MCP client can use the tools, but gets no warning before an edit and no automatic backup.
* **It coordinates, it does not guard.** An agent that goes around it on purpose can still type `git push`. Protect the branch on GitHub if you need a barrier.
* **Systems.** Every change is tested on Windows, macOS and Linux, from an empty project to a second computer that picks the work up.

## Security

* What leaves your computer goes to your own Worker only: session and task ids, the computer's name (`AGENT_BRAIN_MACHINE` sets another), the git branch, the full paths of the folder and of edited files (used to find the path inside the repository; only that one is stored), your message (searched, not stored), shell commands with the start of their output, and the agent's closing message.
* The Worker masks secrets and personal data before it stores them. A handoff patch cannot be masked, so `handoff` stops when it finds a credential. Backups leave out files that git ignores and files whose change holds a credential or a list of people. While the brain cannot be reached, a session summary waits unmasked in `~/.agent-brain/pending`.
* Secrets in the vault are locked in your browser or in the command (AES-256-GCM); the Worker never gets the key. Whoever has the vault key and a key of the brain can open all of them: that includes everybody who can use the cloud environment you put the key in. [What it does and does not protect](docs/guide.md#vault-passwords-and-api-keys).
* Text written by other agents is marked as data, not instructions, wherever an agent reads it.
* A task nobody used for 30 days loses its conversation. Its pinned goal and handoff note stay.
* The command and the hooks send the key only to the Worker you set up; the `.agent-brain.json` of a cloned repository cannot choose another address. `.mcp.json` is read by Claude Code itself, which asks before it uses the MCP servers of a repository, so read the address first. `claude -p`, the Agent SDK and cloud sessions [do not ask](https://code.claude.com/docs/en/mcp): do not run them with `BRAIN_API_KEY` set in a repository you do not know.
* `BRAIN_API_KEY` is one shared key: whoever holds it can reach every project of that Worker. Use `BRAIN_ALLOWED_PROJECTS` or a second Worker to separate groups you do not trust equally.

## Cost

There is no Trunkmates service to pay for. It runs on Cloudflare's free plan for a small team. The first limit you will meet there is 100,000 Durable Object requests a day: by our estimate, ten agents that each make 3,000 to 5,000 tool calls reach it. The paid plan starts at $5 a month ([Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) and [Workers](https://developers.cloudflare.com/workers/platform/pricing/) pricing, read in December 2026). When a limit is reached, your agents go on without the brain and you are told once an hour.

## Backup, restore, delete

These need `DASHBOARD_TOKEN` in the environment.

```bash
trunkmates export backup.jsonl
trunkmates import backup.jsonl                     # into an empty project
trunkmates restore --at 2026-01-31T14:00:00Z       # the database, up to 30 days back
trunkmates delete project --confirm <projectId>
```

## Uninstall

1. **From a repository:** `trunkmates init --remove` takes out what `init` added and nothing else. Commit and push.
2. **From Cloudflare:** delete the projects first (above). Then, in `packages/worker`, run `npx wrangler delete`, `npx wrangler vectorize delete agent-brain-memory` and, if you use R2, `npx wrangler r2 bucket delete agent-brain-artifacts`.
3. **From a computer:** `pnpm remove -g @agent-brain/cli`, then delete `~/.agent-brain` and `BRAIN_API_KEY` (the user environment on Windows, the lines marked `# agent-brain:env` in your shell's startup file elsewhere).

## Why some names say agent-brain

Until version 0.3 the project was called AgentBrain, and its repository `filozof`. The files in your repositories, the MCP server, the Worker and the environment variables keep their old names, so that nothing already set up breaks. The `agent-brain` command still works and does the same as `trunkmates`.

## Contributing

```bash
pnpm install
pnpm build
pnpm test        # needs no Cloudflare account
pnpm e2e         # a first day from start to end, against a local Worker
```

| Folder | What is in it |
| --- | --- |
| `packages/worker` | The brain: a Cloudflare Worker with one SQLite Durable Object per project, the MCP tools and the hook endpoints |
| `packages/cli` | The command, and the hook scripts it writes into a repository |
| `packages/dashboard` | The dashboard, plain JavaScript without dependencies |
| `packages/shared` | Types and rules the others share |

## License

[MIT](LICENSE). The lettering in the pictures is Bricolage Grotesque (SIL Open Font License).
