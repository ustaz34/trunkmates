import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { firstLine, keyView, listView, sideView, stateOf } from "../src/vault.js";
import { speak } from "../src/words.js";

beforeEach(() => speak("en"));

const vault = { salt: "00", items: [{ name: "STRIPE_KEY", updated_at: Date.now(), changed_by: "studio-mac" }, { name: "MAPS_KEY", updated_at: Date.now(), changed_by: "dashboard" }] };
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

test("a vault is not there, locked or open, and the page offers what is possible then", () => {
  assert.equal(stateOf(null, null), "none");
  assert.equal(stateOf(vault, null), "locked");
  assert.equal(stateOf(vault, {}), "open");
  assert.match(sideView("none"), /data-vault="create"/);
  assert.match(sideView("locked"), /id="vault-key-input"[^>]*type="password"/);
  assert.doesNotMatch(sideView("locked"), /id="secret-value"/);
  assert.match(sideView("open"), /id="secret-value"/);
  // On a phone the page may be loaded again while the key is being put into the password manager.
  assert.match(sideView("open"), /data-vault="copy-key"/, "as long as the tab has the key, it can be copied");
  assert.doesNotMatch(sideView("locked"), /data-vault="copy-key"/);
  const buttons = (state) => [...listView(state === "none" ? null : vault, state, []).matchAll(/data-vault="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(buttons("locked"))], ["delete"], "lost the key: the way out does not need it");
  assert.deepEqual([...new Set(buttons("open"))], ["copy", "replace", "remove", "delete"]);
  assert.deepEqual(buttons("none"), []);
});

test("the list says who changed what, what the project still needs, and never lets a name be html", () => {
  const shown = text(listView(vault, "locked", ["MAPS_KEY", "MAIL_KEY"]));
  assert.match(shown, /STRIPE_KEY .*studio-mac/);
  assert.match(shown, /MAPS_KEY .*this dashboard/);
  assert.match(shown, /needs.* MAIL_KEY/);
  assert.equal(shown.match(/MAPS_KEY/g).length, 1, "it is in the vault: not needed any more");
  const evil = listView({ salt: "00", items: [{ name: '"><img src=x>', updated_at: 1, changed_by: "<b>x" }] }, "open", ["<i>"]);
  assert.doesNotMatch(evil, /<img|<b>|<i>/);
  assert.match(text(listView({ salt: "00", items: [] }, "open", [])), /empty/i);
});

test("the key is shown with every place it has to go to", () => {
  const key = "abv_" + "0".repeat(64);
  const shown = keyView(key);
  assert.ok(shown.includes(key));
  assert.match(shown, /BRAIN_VAULT_KEY/);
  assert.match(shown, /trunkmates vault key/);
  assert.match(shown, /claude\.ai\/code/);
  assert.match(text(shown), /new session/, "one that is open already does not see the variable");
  speak("tr");
  assert.match(text(keyView(key)), /yalnız bu sekmede/);
});

test("what a pasted .env holds is said by name, never by value", () => {
  assert.equal(firstLine([{ name: "A", value: "gizli" }, { name: "B", value: "x" }], ["BRAIN_API_KEY"]), "2 secrets: A, B. Left out: BRAIN_API_KEY");
  assert.equal(firstLine([{ name: "A", value: "x" }], []), "1 secret: A");
  assert.match(firstLine([], []), /NAME=value/);
});
