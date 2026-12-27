import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Transform, type Writable } from "node:stream";
import { say } from "@agent-brain/shared";
import { SHELL_DRAIN_MS, tryRunGit } from "./git.js";
import { Masker, type Secret } from "./vault-mask.js";

interface Program {
  file: string;
  args: string[];
  shell?: boolean | string;
  windowsVerbatimArguments?: boolean;
}

const META = /[()\][%!^"`<>&|;, *?]/g;

/**
 * One argument for cmd.exe, which is what runs a .cmd file. In quotes and with every special character
 * escaped; twice where a quote is in it, because the file hands its arguments on through cmd.exe again (%*).
 */
function forCmd(arg: string): string {
  const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
  const once = quoted.replace(META, "^$&");
  return arg.includes('"') ? once.replace(META, "^$&") : once;
}

/** Where Windows finds a program; it looks for the endings of PATHEXT, and npm, npx and pnpm are .cmd files. */
function windowsFile(name: string, cwd: string, env: NodeJS.ProcessEnv): string | null {
  const endings = (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  const tries = endings.some((e) => name.toLowerCase().endsWith(e.toLowerCase())) ? [""] : endings;
  const dirs = /[\\/]/.test(name) ? [""] : (Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? "").split(";").filter(Boolean);
  for (const dir of dirs) {
    for (const end of tries) {
      const file = path.resolve(cwd, dir, name + end);
      if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
    }
  }
  return null;
}

/** In PowerShell the `bash` of the PATH is often the one of WSL, another system: the one that came with git is meant. */
function windowsShell(cwd: string, env: NodeJS.ProcessEnv): string | null {
  const own = env.SHELL ?? "";
  if (/sh(?:\.exe)?$/i.test(own) && fs.existsSync(own)) return own;
  const core = tryRunGit(["--exec-path"], cwd)?.trim();
  const bash = core ? path.resolve(core, "../../../bin/bash.exe") : "";
  return bash && fs.existsSync(bash) ? bash : null;
}

/** What the first line of a script (`#!/usr/bin/env node`) starts it with; Windows does not read that line itself. */
function scriptStarter(file: string): string[] | null {
  const fd = fs.openSync(file, "r");
  try {
    const head = Buffer.alloc(256);
    const line = /^#![ \t]*(\S+)[ \t]*([^\r\n]*)/.exec(head.toString("utf8", 0, fs.readSync(fd, head)));
    if (!line) return null;
    const words = line[2]!.split(/\s+/).filter(Boolean);
    const name = path.posix.basename(line[1]!);
    if (name !== "env") return [name, ...words];
    const real = words.filter((w, i) => !(i === 0 && w === "-S"));
    return real.length > 0 ? real : null;
  } finally {
    fs.closeSync(fd);
  }
}

function program(command: string[], cwd: string, env: NodeJS.ProcessEnv): Program | null {
  const [name, ...args] = command as [string, ...string[]];
  // `vault run -- "npm test && npm run e2e"`: one text that is no single word is a line for the shell.
  if (args.length === 0 && /[\s&|;<>$%]/.test(name) && !fs.existsSync(path.resolve(cwd, name))) {
    // In Git Bash on Windows the line is written for bash ($NAME), not for cmd.exe (%NAME%).
    const own = env.SHELL ?? "";
    const bash = process.platform === "win32" && /sh(?:\.exe)?$/i.test(own) && fs.existsSync(own);
    return { file: name, args: [], shell: bash ? own : true };
  }
  if (process.platform !== "win32") return { file: name, args };
  const written = path.resolve(cwd, name);
  const file = windowsFile(name, cwd, env) ?? (/[\\/]/.test(name) && fs.statSync(written, { throwIfNoEntry: false })?.isFile() ? written : null);
  if (!file) return null;
  if (/\.(?:exe|com)$/i.test(file)) return { file, args };
  if (!/\.(?:cmd|bat)$/i.test(file)) {
    const [starter, ...words] = scriptStarter(file) ?? [];
    if (!starter) throw new Error(say(
      `Windows ${name} dosyasını kendisi başlatamaz; başına onu çalıştıran programı yaz: trunkmates vault run -- <program> ${name}`,
      `Windows cannot start ${name} by itself; write the program that runs it in front: trunkmates vault run -- <program> ${name}`
    ));
    const shell = /^(?:ba|da)?sh$/.test(starter) ? windowsShell(cwd, env) : null;
    return shell ? { file: shell, args: [...words, file, ...args] } : program([starter, ...words, file, ...args], cwd, env);
  }
  if (args.some((a) => /[\r\n]/.test(a))) throw new Error(say(
    `${name} bir .cmd dosyası ve Windows satır sonu içeren bir argümanı orada keser. Hiçbir şey çalıştırılmadı.`,
    `${name} is a .cmd file, where Windows cuts an argument off at a line break. Nothing was run.`
  ));
  const line = [path.normalize(file).replace(META, "^$&"), ...args.map(forCmd)].join(" ");
  return { file: env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], windowsVerbatimArguments: true };
}

/**
 * Runs a command with the secrets in its environment and crosses them out of what it prints. Gives back the
 * exit code a shell would: the command's own, 127 when there is no such command, 128+n after a signal.
 */
export function runWithSecrets(command: string[], secrets: Secret[], options: { cwd: string; hide?: Secret[]; leaveOut?: string[]; extra?: Record<string, string> }): Promise<number> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const drop = (name: string) => {
    for (const k of Object.keys(env)) if (k === name || (process.platform === "win32" && k.toUpperCase() === name.toUpperCase())) delete env[k];
  };
  for (const name of options.leaveOut ?? []) drop(name);
  Object.assign(env, options.extra);
  for (const { name, value } of secrets) {
    drop(name);
    env[name] = value;
  }
  const what = program(command, options.cwd, env);
  const notFound = () => {
    console.error(say(`[trunkmates] Komut bulunamadı: ${command[0]}`, `[trunkmates] Command not found: ${command[0]}`));
    return 127;
  };
  if (!what) return Promise.resolve(notFound());
  return new Promise((resolve) => {
    const child = spawn(what.file, what.args, {
      cwd: options.cwd,
      env,
      stdio: ["inherit", "pipe", "pipe"],
      shell: what.shell ?? false,
      windowsVerbatimArguments: what.windowsVerbatimArguments,
      windowsHide: ![process.stdin, process.stdout, process.stderr].some((s) => s.isTTY)
    });
    const stop = (signal: NodeJS.Signals) => () => {
      if (process.platform === "win32" && child.pid) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      else child.kill(signal);
    };
    // Ctrl+C reaches the command by itself; this process stays until the command has said its last words.
    const signals: Array<[NodeJS.Signals, () => void]> = [["SIGINT", () => {}], ["SIGTERM", stop("SIGTERM")], ["SIGHUP", stop("SIGHUP")]];
    for (const [name, does] of signals) process.on(name, does);

    const hidden = [...secrets, ...(options.hide ?? [])];
    const through = (from: NodeJS.ReadableStream, to: Writable): Promise<void> =>
      new Promise((done) => {
        const mask = new Masker(hidden);
        const cross = new Transform({
          transform: (chunk: Buffer, _enc, next) => next(null, mask.push(chunk)),
          flush: (next) => next(null, mask.end())
        });
        // Whoever read the output is gone (`| head`): the command has nobody to talk to any more.
        to.on("error", stop("SIGTERM"));
        cross.on("end", done);
        from.pipe(cross).pipe(to, { end: false });
      });
    const printed = Promise.all([through(child.stdout, process.stdout), through(child.stderr, process.stderr)]);

    let failed: NodeJS.ErrnoException | null = null;
    child.on("error", (err) => {
      failed = err;
      if (!child.pid) end(null, null);
    });
    child.on("exit", (code, signal) => end(code, signal));
    let ended = false;
    const end = (code: number | null, signal: NodeJS.Signals | null) => {
      if (ended) return;
      ended = true;
      // A server the command left behind keeps the output open: it is not waited for.
      const drain = setTimeout(() => finish(), SHELL_DRAIN_MS);
      const finish = () => {
        clearTimeout(drain);
        for (const [name, does] of signals) process.off(name, does);
        child.stdout.destroy();
        child.stderr.destroy();
        if (failed?.code === "ENOENT") return resolve(notFound());
        if (failed) console.error(`[trunkmates] ${failed.message}`);
        resolve(code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 126));
      };
      if (failed) finish();
      else void printed.then(finish);
    };
  });
}
