import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Window } from "happy-dom";

// The page as a person uses it: every button is really clicked. (All the forms of the vault once stood
// still, because the listener for the buttons also stopped the click on "submit"; tests of the html saw nothing.)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const site = fs.mkdtempSync(path.join(os.tmpdir(), "ab-page-"));
for (const f of fs.readdirSync(path.join(root, "src")).filter((f) => /\.(js|html)$/.test(f))) fs.copyFileSync(path.join(root, "src", f), path.join(site, f));
fs.copyFileSync(path.join(root, "../shared/dist/vault.js"), path.join(site, "seal.js"));
fs.writeFileSync(path.join(site, "package.json"), '{"type":"module"}');

let vault;
let asked;
let copied;
let answers;
let window;
let loads = 0;

const reply = (json, status = 200) => ({ ok: status < 400, status, json: async () => json });
async function brain(url, { method, headers, body }) {
  const route = `${method} ${url.replace(/^\/api\/harbor\//, "")}`;
  const sent = body ? JSON.parse(body) : {};
  asked.push(route);
  if (route === "GET config") return reply({ config: { requiredEnv: ["MAIL_KEY"] } });
  if (route === "GET vault") return reply({ vault: vault && { salt: vault.salt, items: [...vault.items.keys()].map((name) => ({ name, updated_at: 1, changed_by: "dashboard" })) } });
  if (route === "POST vault") {
    vault = { ...sent, items: new Map() };
    return reply({ ok: true });
  }
  if (route === "DELETE vault") {
    vault = null;
    return reply({ ok: true });
  }
  if (headers["X-Vault-Access"] !== vault?.access) return reply({ error: "wrong key" }, 403);
  if (route === "GET vault/values") return reply({ items: [...vault.items].map(([name, sealed]) => ({ name, sealed })) });
  if (route === "PUT vault/items") {
    for (const i of sent.items) vault.items.set(i.name, i.sealed);
    return reply({ ok: true });
  }
  return reply({ error: route }, 404);
}

const $ = (id) => window.document.getElementById(id);
const settled = async (what, until) => {
  for (let i = 0; i < 200; i++) {
    if (until()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.fail(`${what}. The page says: ${$("notice").textContent}`);
};
const press = (selector) => {
  const button = window.document.querySelector(selector);
  assert.ok(button, selector);
  button.click();
};

async function open(kept = {}) {
  window = new Window({ url: "http://localhost:8787/?project=harbor" });
  const page = fs.readFileSync(path.join(site, "index.html"), "utf8").replace(/<script[\s\S]*?<\/script>|<link[^>]*>/g, "");
  window.document.write(page);
  for (const [k, v] of Object.entries(kept)) window.sessionStorage.setItem(k, v);
  window.localStorage.setItem("agent_brain_dashboard_token", "owner");
  window.localStorage.setItem("agent_brain_lang", "en");
  class Socket extends window.EventTarget {
    close() {}
    send() {}
  }
  class ClipboardItem {
    constructor(parts) {
      this.text = parts["text/plain"];
    }
  }
  const globals = {
    window, document: window.document, location: window.location, localStorage: window.localStorage, sessionStorage: window.sessionStorage,
    navigator: { language: "en", languages: ["en"], clipboard: { write: async ([item]) => void (copied = await (await item.text).text()) } },
    WebSocket: Socket, ClipboardItem, ResizeObserver: class { observe() {} }, matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: window.getComputedStyle.bind(window), requestAnimationFrame: () => 0, fetch: brain, confirm: (q) => answers.push(q) && answers.yes
  };
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  await import(`${pathToFileURL(path.join(site, "app.js")).href}?${++loads}`);
  press('[data-tab="vault"]');
  await settled("the vault was not asked for", () => $("vault-side").innerHTML !== "");
}
const type = (id, text) => {
  $(id).value = text;
  $(id).dispatchEvent(new window.Event("input", { bubbles: true }));
};
const kept = () => Object.fromEntries(Array.from({ length: window.sessionStorage.length }, (_, i) => window.sessionStorage.key(i)).map((k) => [k, window.sessionStorage.getItem(k)]));
const make = async () => {
  press('[data-vault="create"]');
  await settled("no vault was made", () => vault && !$("vault-new").hidden && $("secret-form"));
  return $("vault-new-key").textContent;
};

beforeEach(async () => {
  vault = null;
  asked = [];
  copied = null;
  answers = Object.assign([], { yes: true });
  await open();
});
after(() => fs.rmSync(site, { recursive: true, force: true }));

test("a secret typed in and a pasted .env go into the vault when their buttons are pressed", async () => {
  const key = await make();
  type("secret-name", "STRIPE_KEY");
  type("secret-value", "a-value-of-mine\n");
  press("#secret-form [type=submit]");
  await settled("the secret did not go in", () => vault.items.has("STRIPE_KEY"));
  type("env-text", "MAIL_KEY=m1\nMAPS_KEY='m 2'\nBRAIN_API_KEY=abk_x\nBAD-NAME=1\n");
  assert.match($("env-found").textContent, /2 secrets: MAIL_KEY, MAPS_KEY\. Left out: BRAIN_API_KEY, BAD-NAME/);
  press("#env-form [type=submit]");
  await settled("the file did not go in", () => vault.items.size === 3);
  const { openVault } = await import(pathToFileURL(path.join(site, "seal.js")).href);
  const opened = await openVault(key, vault.salt);
  assert.equal(await opened.open("STRIPE_KEY", vault.items.get("STRIPE_KEY")), "a-value-of-mine");
  assert.equal(await opened.open("MAPS_KEY", vault.items.get("MAPS_KEY")), "m 2");
  assert.ok(![...vault.items.values()].join().includes("a-value-of-mine"));
});

test("only a value that changes is asked about", async () => {
  await make();
  const put = async (text) => {
    type("env-text", text);
    press("#env-form [type=submit]");
    await settled("nothing was said about the file", () => $("env-text").value === "" || answers.length > 0);
  };
  await put("MAIL_KEY=m1\nMAPS_KEY=m2\n");
  await put("MAIL_KEY=m1\nMAPS_KEY=m2\nNEW_KEY=n1\n");
  assert.equal(vault.items.size, 3);
  assert.deepEqual([...answers], [], "the same values again");
  await put("MAIL_KEY=m1\nMAPS_KEY=other\n");
  assert.equal(answers.length, 1);
  assert.match(answers[0], /MAPS_KEY/);
  assert.doesNotMatch(answers[0], /MAIL_KEY/);
});

test("on another device the key opens the vault, a wrong one is told", async () => {
  const key = await make();
  await open();
  type("vault-key-input", `abv_${"0".repeat(64)}`);
  press("#vault-open [type=submit]");
  await settled("nothing was said", () => /wrong key/.test($("notice").textContent));
  assert.ok($("vault-open"));
  type("vault-key-input", ` ${key} `);
  press("#vault-open [type=submit]");
  await settled("it stayed locked", () => $("secret-form"));
});

test("a reload does not lose the key; locking forgets it, and asks first while the new key is on the screen", async () => {
  const key = await make();
  answers.yes = false;
  press('#vault-side [data-vault="lock"]');
  await settled("it was not asked", () => answers.length === 1);
  assert.ok($("secret-form"), "said no: still open");

  await open(kept());
  assert.equal($("vault-new").hidden, true);
  press('#vault-side [data-vault="copy-key"]');
  await settled("the key was not copied", () => copied === key);

  answers.length = 0;
  press('#vault-side [data-vault="lock"]');
  await settled("it was not locked", () => $("vault-open"));
  assert.equal(answers.length, 0);
  assert.deepEqual(kept(), {});
});

test("a key that was locked away is nowhere on the page any more", async () => {
  const key = await make();
  press('#vault-side [data-vault="lock"]');
  await settled("it was not locked", () => $("vault-open"));
  assert.equal($("vault-new").hidden, true);
  assert.ok(!window.document.body.innerHTML.includes(key));
});
