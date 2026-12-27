import { drawHerd } from "./herd.js";
import { backoffDelayMs, createCoalescedRunner, shouldReconnect } from "./live.js";
import { detailView, drawGraph, graphOf } from "./map.js";
import { brainLine, proposalPrompt, sha256Hex } from "./review.js";
import { VAULT_ACCESS_HEADER, VAULT_KEY_ENV, VAULT_MAX_VALUE_BYTES, isVaultKey, newVaultKey, newVaultSalt, openVault, parseEnv, vaultRefuses } from "./seal.js";
import { firstLine, keyView, listView, sideView, stateOf } from "./vault.js";
import * as views from "./views.js";
import { LANGUAGE_NAMES, keepLang, locale, pageLang, say, translatePage } from "./words.js";

const $ = (id) => document.getElementById(id);
const LS_PROJECT = "agent_brain_project_id";
const LS_TOKEN = "agent_brain_dashboard_token";

/** Extension texts as last drawn, by key: an approval is for the text on the screen. */
let shownBodies = new Map();
let ws = null;
let reconnectTimer = null;
let reconnectAttempt = 0;
let current = null;
let searchResults = null;
let nodes = new Map();

translatePage(document);

const creds = () => ({ projectId: $("project-input").value.trim(), token: $("token-input").value.trim() });

async function api(method, path, body, headers = {}) {
  const { projectId, token } = creds();
  if (!projectId || !token) throw new Error(say("Önce bir projeye bağlanın.", "Connect to a project first."));
  const res = await fetch(`/api/${encodeURIComponent(projectId)}/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "X-Agent-Brain-Lang": pageLang(),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

let noticeTimer = null;
function notice(text, bad = false) {
  const box = $("notice");
  box.textContent = text;
  box.classList.toggle("bad", bad);
  box.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (box.hidden = true), bad ? 12_000 : 5_000);
}
const failed = (err) => notice(err.message, true);
/** Runs what a button is for; what goes wrong is said on the page. */
const act = (run) => async (event) => {
  // A form is not sent away. A click is left alone: stopped here, the button that sends a form would send nothing.
  if (event.type === "submit") event.preventDefault();
  try {
    await run(event);
  } catch (err) {
    failed(err);
  }
};

// --- The scene ---------------------------------------------------------------------------------------

function drawScene() {
  if (!current) return;
  const herd = views.herdOf(current);
  const [first, second] = views.headline(herd);
  $("headline").textContent = first;
  $("subline").textContent = second;
  const svg = $("herd-svg");
  const { width, height } = svg.getBoundingClientRect();
  if (!width) return; // another tab is open
  // Who does not land stands a little behind the commit.
  const { svg: drawn, rest, left } = drawHerd(herd.members, width - (herd.landing ? 0 : 44), height, Math.min(0.78, (height - 26) / 176));
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.innerHTML = drawn + (rest ? `<text class="rest" x="${Math.max(0, left - 44)}" y="${height - 12}">+${rest}</text>` : "");
}

function drawTrunk(snap) {
  const sha = snap.latest_main_sha?.slice(0, 7) ?? "";
  const before = $("main-sha").textContent;
  $("main-sha").textContent = sha;
  const commit = $("commit");
  commit.classList.remove("new");
  // Something has landed while the page was open: the one moment that moves by itself.
  if (before && sha && before !== sha) requestAnimationFrame(() => commit.classList.add("new"));
}

const lone = () => {
  const svg = $("lone-svg");
  const { width, height } = svg.getBoundingClientRect();
  if (!width) return;
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const scale = Math.min(height / 176, width / 262);
  svg.innerHTML = drawHerd([{ id: "", name: "", calf: false }], width - 10 * scale, height, scale).svg;
};

/** The form instead of the herd. */
function askForConnection(open) {
  $("connect-form").hidden = !open;
  $("scene").hidden = open;
  $("connect-close-btn").hidden = !current;
  document.body.classList.toggle("connecting", open);
  if (open) lone();
  else drawScene();
}

new ResizeObserver(() => ($("scene").hidden ? lone() : drawScene())).observe(document.body);

// --- The views ---------------------------------------------------------------------------------------

function render(snap) {
  current = snap;
  document.body.dataset.connection = "live";
  drawTrunk(snap);
  drawScene();

  const count = (id, n) => ($(id).textContent = n ? String(n) : "");
  count("nav-memory", (snap.memories ?? []).filter((m) => m.status === "active").length);
  count("nav-coordination", (snap.tasks ?? []).filter((t) => t.status !== "landed").length + (snap.contracts ?? []).length);
  count("nav-evolution", views.waitingFor(snap));

  $("sessions").innerHTML = views.sessionsView(snap);
  $("landings").innerHTML = views.landingsView(snap);
  $("events").innerHTML = views.eventsView(snap);
  $("memories").innerHTML = views.memoriesView(searchResults ?? snap.memories);
  $("tasks").innerHTML = views.tasksView(snap);
  $("claims").innerHTML = views.claimsView(snap);
  $("contracts").innerHTML = views.contractsView(snap);
  $("proposals").innerHTML = views.proposalsView(snap);
  $("extensions").innerHTML = views.extensionsView(snap);
  $("messages").innerHTML = views.messagesView(snap);
  $("dead-ends").innerHTML = views.deadEndsView(snap);
  shownBodies = new Map((snap.dynamic_extensions ?? []).map((x) => [x.key, x.schema_or_body]));

  const graph = graphOf(snap);
  const drawn = drawGraph(graph);
  nodes = graph.nodes;
  $("live-graph-svg").setAttribute("viewBox", `0 0 ${drawn.width} ${drawn.height}`);
  $("live-graph-svg").innerHTML = drawn.svg;

  const at = new Date(snap.timestamp || Date.now()).toLocaleTimeString(locale());
  $("brain-status").textContent = [brainLine(snap.brain), say(`${at} itibarıyla`, `as of ${at}`)].filter(Boolean).join(", ");
}

const refresh = async () => render(await api("GET", "snapshot"));
// Many agents produce bursts of STATE_CHANGED; refresh the snapshot once per burst (#49).
const refreshSoon = createCoalescedRunner(refresh, { waitMs: 400 });

document.querySelector("[role=tablist]").addEventListener("click", (e) => {
  const chosen = e.target.closest("[data-tab]");
  if (!chosen) return;
  document.body.dataset.view = chosen.dataset.tab;
  for (const tab of document.querySelectorAll("[data-tab]")) {
    tab.setAttribute("aria-selected", String(tab === chosen));
    $(`tab-${tab.dataset.tab}`).hidden = tab !== chosen;
  }
  chosen.scrollIntoView({ block: "nearest", inline: "nearest" });
  drawScene();
  if (chosen.dataset.tab === "vault") loadVault().catch(failed);
});

$("herd-svg").addEventListener("click", (e) => {
  const mate = e.target.closest("[data-session]");
  const row = mate && document.querySelector(`[data-row="${CSS.escape(mate.dataset.session)}"]`);
  if (!row) return;
  row.scrollIntoView({ block: "center", behavior: "smooth" });
  row.classList.remove("found");
  requestAnimationFrame(() => row.classList.add("found"));
});

function showNode(e) {
  const box = e.target.closest("[data-node-id]");
  const node = box && nodes.get(box.dataset.nodeId);
  if (!node) return;
  for (const n of document.querySelectorAll(".node.chosen")) n.classList.remove("chosen");
  box.classList.add("chosen");
  $("graph-detail").innerHTML = detailView(node);
}
$("live-graph-svg").addEventListener("click", showNode);
$("live-graph-svg").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  showNode(e);
});

// --- The connection ----------------------------------------------------------------------------------

function connection(online, label) {
  $("ws-dot").dataset.state = online ? "online" : "offline";
  $("ws-status").textContent = label;
  $("project-name").textContent = creds().projectId;
}

function scheduleReconnect() {
  if (reconnectTimer !== null) return;
  const delay = backoffDelayMs(reconnectAttempt);
  reconnectAttempt += 1;
  connection(false, say(`${Math.round(delay / 1000)} sn sonra yeniden denenecek`, `trying again in ${Math.round(delay / 1000)} s`));
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect({ manual: false });
  }, delay);
}

function connect({ manual = true } = {}) {
  const { projectId, token } = creds();
  if (!projectId || !token) return;
  localStorage.setItem(LS_PROJECT, projectId);
  localStorage.setItem(LS_TOKEN, token);
  if (manual) reconnectAttempt = 0;
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws) {
    const old = ws;
    ws = null; // its close event must not schedule a reconnect
    try {
      old.close(1000, "reconnect");
    } catch {
      // already closed
    }
  }

  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  // Never pass token in URL query string (avoids leaking secrets in Cloudflare Logs / Traces).
  const sock = new WebSocket(`${proto}//${location.host}/ws/${encodeURIComponent(projectId)}`);
  connection(false, say("bağlanıyor", "connecting"));
  ws = sock;
  sock.addEventListener("open", () => sock.send(JSON.stringify({ type: "AUTH", token })));
  sock.addEventListener("message", (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return; // not for this page
    }
    if (msg.type === "SNAPSHOT") {
      reconnectAttempt = 0;
      connection(true, say("canlı", "live"));
      render(msg.data);
      if (!$("connect-form").hidden) askForConnection(false);
      loadVault().catch(failed);
    } else if (msg.type === "STATE_CHANGED" || msg.type === "EVENT") {
      if (msg.reason === "vault_changed") loadVault().catch(failed);
      else refreshSoon();
    }
  });
  sock.addEventListener("close", (ev) => {
    if (ws !== sock) return; // replaced by a newer connection
    ws = null;
    if (shouldReconnect(ev.code)) return scheduleReconnect();
    connection(false, say("bağlı değil", "not connected"));
    failed(new Error(say("Bu projenin beyni anahtarı kabul etmedi. Proje kimliğini ve DASHBOARD_TOKEN'ı kontrol edin.", "The brain of this project did not accept the key. Check the project id and the DASHBOARD_TOKEN.")));
    askForConnection(true);
  });
}

// Network came back: reconnect now instead of waiting out the backoff.
window.addEventListener("online", () => {
  if (!ws) connect();
});

$("connect-form").addEventListener("submit", (e) => {
  e.preventDefault();
  searchResults = null;
  connect();
});
$("connect-toggle-btn").addEventListener("click", () => askForConnection($("connect-form").hidden));
$("connect-close-btn").addEventListener("click", () => askForConnection(false));

// --- What a person does here -------------------------------------------------------------------------

$("refresh-btn").addEventListener("click", act(() => {
  searchResults = null;
  return Promise.all([refresh(), loadVault()]);
}));

$("memory-form").addEventListener("submit", act(async () => {
  await api("POST", "memory", {
    category: $("mem-category").value,
    scope: $("mem-scope").value.trim() || "global",
    content: $("mem-content").value.trim(),
    created_by: "mission-control"
  });
  $("mem-content").value = "";
  searchResults = null;
  await refresh();
  notice(say("Kaydedildi. Ajanlar bunu artık görür.", "Saved. The agents see it from now on."));
}));

$("memories").addEventListener("click", act(async (e) => {
  const button = e.target.closest("[data-toggle-mem]");
  if (!button) return;
  await api("PATCH", `memory/${encodeURIComponent(button.dataset.toggleMem)}`, { status: button.dataset.nextStatus });
  searchResults = null;
  await refresh();
}));

const search = act(async () => {
  const q = $("mem-search-input").value.trim();
  searchResults = q ? ((await api("GET", `memory/search?q=${encodeURIComponent(q)}&limit=10`)).items ?? []) : null;
  if (current) $("memories").innerHTML = views.memoriesView(searchResults ?? current.memories);
});
$("memory-search").addEventListener("submit", search);
// The cross in the search field.
$("mem-search-input").addEventListener("search", (e) => e.target.value || search(e));

$("event-form").addEventListener("submit", act(async () => {
  await api("POST", "events", {
    from_session: "mission-control",
    event_type: $("evt-type").value,
    target_scope: $("evt-scope").value.trim() || "all",
    summary: $("evt-summary").value.trim()
  });
  $("evt-summary").value = "";
  await refresh();
}));

$("proposals").addEventListener("click", act(async (e) => {
  const copy = e.target.closest("[data-handoff-proposal]");
  const proposal = copy && (current?.upgrade_proposals ?? []).find((p) => p.id === copy.dataset.handoffProposal);
  if (proposal) {
    await navigator.clipboard.writeText(proposalPrompt(proposal));
    return notice(say("Metin panoya kopyalandı. Bir ajana yapıştırın; değişiklik yine testten ve onaydan geçer.", "Copied. Paste it to an agent; the change still goes through the tests and your approval."));
  }
  const button = e.target.closest("[data-proposal-status]");
  if (!button) return;
  await api("PATCH", `upgrades/${encodeURIComponent(button.dataset.proposalStatus)}`, { status: button.dataset.next });
  await refresh();
}));

$("extensions").addEventListener("click", act(async (e) => {
  const button = e.target.closest("[data-ext-review]");
  if (!button) return;
  const key = button.dataset.extReview;
  const next = button.dataset.next;
  if (next === "approved" && !confirm(say(`'${key}' uzantısı onaylanınca bütün ajanlara kural olarak gösterilecek. Metni okudunuz mu?`, `Once approved, the extension '${key}' is shown to all agents as a rule. Have you read its text?`))) return;
  try {
    // Requires DASHBOARD_TOKEN; BRAIN_API_KEY is refused so agents cannot approve their own playbooks.
    await api("PATCH", `extensions/${encodeURIComponent(key)}/review`, {
      review_status: next,
      // What this page shows, not what the brain holds now: a text replaced meanwhile is refused.
      body_sha256: await sha256Hex(shownBodies.get(key) ?? "")
    });
  } finally {
    await refresh();
  }
}));

// --- The vault ---------------------------------------------------------------------------------------

/** As the brain told it: null when there is none, undefined before it was asked. */
let vault;
/** The opened vault: this tab has the key. */
let opened = null;
let needed = [];
let sideShown = "";

/** A reload keeps it, closing the tab does not. */
const keySlot = () => `trunkmates_vault_key ${creds().projectId} ${vault?.salt}`;

async function loadVault() {
  const [answer, settings] = await Promise.all([api("GET", "vault"), api("GET", "config")]);
  if (answer.vault?.salt !== vault?.salt) opened = null;
  vault = answer.vault;
  needed = (settings.config?.requiredEnv ?? []).map((e) => (typeof e === "string" ? e : e.name));
  const kept = vault && !opened ? sessionStorage.getItem(keySlot()) : null;
  if (kept) opened = await openVault(kept, vault.salt);
  drawVault();
}

function drawVault() {
  const state = stateOf(vault, opened);
  $("nav-vault").textContent = vault?.items.length || "";
  $("vault-list").innerHTML = listView(vault, state, needed);
  // What somebody is typing in there must survive the news from the brain.
  if (state !== sideShown) $("vault-side").innerHTML = sideView(state);
  sideShown = state;
}

const withKey = (method, path, body) => api(method, path, body, { [VAULT_ACCESS_HEADER]: opened.access });

/** A browser lets a page copy only while the click is fresh: it gets the promise, not the text it will be. */
const copy = (text) => navigator.clipboard.write([new ClipboardItem({ "text/plain": Promise.resolve(text).then((t) => new Blob([t], { type: "text/plain" })) })]);

async function unlock(key) {
  const candidate = await openVault(key, vault.salt);
  await api("GET", "vault/values", undefined, { [VAULT_ACCESS_HEADER]: candidate.access }); // the wrong key is told here
  opened = candidate;
  sessionStorage.setItem(keySlot(), key);
}

async function putIn(secrets) {
  const known = new Set(vault.items.map((i) => i.name));
  const there = secrets.some((s) => known.has(s.name)) ? (await withKey("GET", "vault/values")).items : [];
  const now = new Map(await Promise.all(there.map(async ({ name, sealed }) => [name, await opened.open(name, sealed).catch(() => null)])));
  const changed = secrets.filter((s) => now.get(s.name) !== s.value);
  const over = changed.map((s) => s.name).filter((n) => known.has(n));
  if (over.length && !confirm(say(`Kasada zaten var: ${over.join(", ")}. Değerleri değişsin mi?`, `Already in the vault: ${over.join(", ")}. Replace their values?`))) return false;
  for (const { name, value } of changed) {
    if (new TextEncoder().encode(value).length > VAULT_MAX_VALUE_BYTES) throw new Error(say(`${name}: değer çok büyük (en çok ${VAULT_MAX_VALUE_BYTES / 1024} KB).`, `${name}: the value is too large (${VAULT_MAX_VALUE_BYTES / 1024} KB at most).`));
  }
  const items = await Promise.all(changed.map(async ({ name, value }) => ({ name, sealed: await opened.seal(name, value) })));
  if (items.length) await withKey("PUT", "vault/items", { items, by: "dashboard", ...(over.length ? { replace: true } : {}) });
  await loadVault();
  notice(say(`Kasada: ${secrets.map((s) => s.name).join(", ")}. Yeni bir oturum bunu hemen görür.`, `In the vault: ${secrets.map((s) => s.name).join(", ")}. A new session sees it at once.`));
  return true;
}

/** What a pasted file holds, and what of it does not go into the vault. */
function readEnv(text) {
  const all = parseEnv(text);
  const takes = (s) => s.value !== "" && !vaultRefuses(s.name);
  return { found: all.filter(takes), left: all.filter((s) => !takes(s)).map((s) => s.name) };
}

/** A reload while somebody is in their password manager must not lose the key: it is read from the tab, not from memory. */
const tabKey = () => sessionStorage.getItem(keySlot());
const VAULT_ACTIONS = {
  async create() {
    const key = newVaultKey();
    const salt = newVaultSalt();
    const made = await openVault(key, salt);
    await api("POST", "vault", { salt, access: made.access });
    $("vault-new").innerHTML = keyView(key);
    $("vault-new").hidden = false;
    vault = { salt, items: [] };
    opened = made;
    sessionStorage.setItem(keySlot(), key);
    await loadVault();
    $("vault-new").scrollIntoView({ block: "center", behavior: "smooth" });
  },
  async "copy-key"() {
    await copy(tabKey());
    notice(say("Anahtar kopyalandı.", "The key was copied."));
  },
  async "copy-line"() {
    await copy(`${VAULT_KEY_ENV}=${tabKey()}`);
    notice(say("Satır kopyalandı.", "The line was copied."));
  },
  kept() {
    $("vault-new").innerHTML = "";
    $("vault-new").hidden = true;
  },
  lock() {
    if (!$("vault-new").hidden && !confirm(say("Anahtarı şifre yöneticinize koydunuz mu? Kilitleyince bu sekmeden de silinir ve kimse geri getiremez.", "Is the key in your password manager? Locking takes it out of this tab too, and nobody can bring it back."))) return;
    VAULT_ACTIONS.kept();
    sessionStorage.removeItem(keySlot());
    opened = null;
    drawVault();
  },
  name(name) {
    $("secret-name").value = name;
    $("secret-value").focus();
  },
  replace(name) {
    VAULT_ACTIONS.name(name);
  },
  async copy(name) {
    await copy(withKey("GET", "vault/values").then(({ items }) => opened.open(name, items.find((i) => i.name === name).sealed)));
    notice(say(`${name} kopyalandı.`, `${name} was copied.`));
  },
  async remove(name) {
    if (!confirm(say(`${name} kasadan silinsin mi?`, `Remove ${name} from the vault?`))) return;
    await withKey("POST", "vault/remove", { names: [name] });
    await loadVault();
  },
  async delete() {
    const n = vault.items.length;
    if (!confirm(say(`Kasa ve içindeki ${n} şifre silinsin mi? Anahtarı bundan sonra hiçbir işe yaramaz.`, `Delete the vault and the ${n} ${n === 1 ? "secret" : "secrets"} in it? Its key opens nothing any more.`))) return;
    await api("DELETE", "vault");
    sessionStorage.removeItem(keySlot());
    VAULT_ACTIONS.kept();
    await loadVault();
  }
};

$("tab-vault").addEventListener("click", act(async (e) => {
  const button = e.target.closest("[data-vault]");
  if (button) await VAULT_ACTIONS[button.dataset.vault](button.dataset.name);
}));

$("tab-vault").addEventListener("input", (e) => {
  if (e.target.id !== "env-text") return;
  const { found, left } = readEnv(e.target.value);
  $("env-found").textContent = firstLine(found, left);
});

$("tab-vault").addEventListener("submit", act(async (e) => {
  if (e.target.id === "vault-open") {
    const key = $("vault-key-input").value.trim();
    if (!isVaultKey(key)) throw new Error(say("Bu bir kasa anahtarı değil: abv_ ile başlar ve 68 karakterdir.", "This is not a vault key: it begins with abv_ and has 68 characters."));
    await unlock(key);
    drawVault();
  } else if (e.target.id === "secret-form") {
    const name = $("secret-name").value.trim();
    const why = vaultRefuses(name);
    if (why) throw new Error(why === "own_key" ? say(`${name} beynin kendi anahtarıdır, kasaya konmaz.`, `${name} is a key of the brain itself and does not go into the vault.`) : why === "steers" ? say(`${name} programların neyi yükleyeceğini belirler; kasaya konmaz.`, `${name} decides what programs load; it does not go into the vault.`) : say("Ad yalnız harf, rakam ve _ içerebilir, rakamla başlayamaz.", "A name has only letters, digits and _, and does not start with a digit."));
    // A line break at the end comes from copying, not from the secret.
    if (await putIn([{ name, value: $("secret-value").value.replace(/\r?\n$/, "") }])) e.target.reset();
  } else if (e.target.id === "env-form") {
    const { found, left } = readEnv($("env-text").value);
    if (!found.length) throw new Error(firstLine(found, left));
    if (await putIn(found)) {
      e.target.reset();
      $("env-found").textContent = firstLine([], []);
    }
  }
}));

const other = pageLang() === "tr" ? "en" : "tr";
$("lang-btn").textContent = LANGUAGE_NAMES[other];
for (const name of ["title", "aria-label"]) $("lang-btn").setAttribute(name, LANGUAGE_NAMES[other]);
$("lang-btn").lang = other;
$("lang-btn").addEventListener("click", () => {
  keepLang(other);
  location.reload();
});

// Auto-restore saved credentials (never read token from URL query string)
$("project-input").value = new URLSearchParams(location.search).get("project") || localStorage.getItem(LS_PROJECT) || "";
$("token-input").value = localStorage.getItem(LS_TOKEN) || "";
if (creds().projectId && creds().token) connect();
else askForConnection(true);
