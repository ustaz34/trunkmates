// The Vault as html. The values are locked and opened in this page (app.js, seal.js); here are only names.
import { ago, esc } from "./names.js";
import { say } from "./words.js";

export const stateOf = (vault, opened) => (!vault ? "none" : opened ? "open" : "locked");

const button = (does, label, name, more = 'class="quiet"') => `<button type="button" ${more} data-vault="${does}"${name === undefined ? "" : ` data-name="${esc(name)}"`}>${esc(label)}</button>`;
const code = (s) => `<code>${esc(s)}</code>`;

export function listView(vault, state, needed) {
  if (!vault) {
    return `<div class="item"><p>${say(
      "Şifreleri ve API anahtarlarını buraya bir kez koyarsınız; her bilgisayardaki ve buluttaki her oturum kullanabilir. Tarayıcınızdan çıkmadan kilitlenirler: beyin saklar ama okuyamaz.",
      "Put passwords and API keys in here once, and every session can use them, on any computer and in the cloud. They are locked in this browser already: the brain keeps them but cannot read them."
    )}</p><p>${say(
      `Bir ajan ${code("trunkmates vault run -- <komut>")} çalıştırır. Şifreleri komut alır, ajan çıktıda onları göremez.`,
      `An agent runs ${code("trunkmates vault run -- <command>")}. The command gets the secrets; in what it prints the agent does not see them.`
    )}</p></div>`;
  }
  const there = new Set(vault.items.map((i) => i.name));
  const missing = needed.filter((n) => !there.has(n));
  const rows = vault.items.map(
    (i) => `<article class="item secret">
      <div class="line"><strong>${esc(i.name)}</strong><small>${esc([ago(i.updated_at), i.changed_by === "dashboard" ? say("bu pano", "this dashboard") : i.changed_by].filter(Boolean).join(", "))}</small></div>
      ${state === "open" ? `<div class="line does">${button("copy", say("Kopyala", "Copy"), i.name)}${button("replace", say("Değiştir", "Replace"), i.name)}${button("remove", say("Sil", "Remove"), i.name)}</div>` : ""}
    </article>`
  );
  return [
    missing.length
      ? `<div class="item"><p>${say("Projenin istediği ama burada olmayan:", "The project needs these, and they are not in here:")}</p><div class="line">${missing.map((n) => (state === "open" ? button("name", n, n, 'class="chip chip-now"') : `<span class="chip chip-now">${esc(n)}</span>`)).join("")}</div></div>`
      : "",
    rows.length ? rows.join("") : `<p class="empty">${say("Kasa boş.", "The vault is empty.")}</p>`,
    `<div class="item"><small>${say(
      "Anahtar kaybolduysa ya da artık bilmemesi gereken birindeyse kasayı silin, yenisini kurun ve şifreleri alındıkları yerde yenileyin.",
      "Is the key lost, or with somebody who must not have it any more? Delete the vault, make a new one, and change the secrets where they come from."
    )}</small><div class="line">${button("delete", say("Kasayı sil", "Delete the vault"))}</div></div>`
  ].join("");
}

export function sideView(state) {
  if (state === "none") {
    return `<div class="sheet composer"><h2>${say("Kasa kur", "Make a vault")}</h2><p>${say(
      "Anahtarı bu tarayıcıda üretilir ve beyne hiç gönderilmez. Şifre yöneticinizi hazır tutun: onu saklayan yalnız siz olursunuz.",
      "Its key is made in this browser and never sent to the brain. Have your password manager ready: nobody but you will keep it."
    )}</p>${button("create", say("Kasayı kur", "Make the vault"), undefined, 'class="btn"')}</div>`;
  }
  if (state === "locked") {
    return `<form class="sheet composer" id="vault-open"><h2>${say("Kasayı aç", "Open the vault")}</h2><p>${say(
      "Şifre eklemek ya da değiştirmek için kasanın anahtarı gerekir. Anahtar bu sekmede kalır, hiçbir yere gönderilmez.",
      "To add or change a secret this page needs the key of the vault. The key stays in this tab and is not sent anywhere."
    )}</p><label>${say("Kasanın anahtarı", "Key of the vault")}<input id="vault-key-input" name="vault-key" type="password" autocomplete="current-password" placeholder="abv_…" required /></label><button type="submit" class="btn">${say("Aç", "Open")}</button></form>`;
  }
  return `<div class="stack">
    <form class="sheet composer" id="secret-form"><h2>${say("Şifre ekle", "Add a secret")}</h2>
      <label>${say("Adı", "Name")}<input id="secret-name" type="text" placeholder="STRIPE_KEY" autocomplete="off" autocapitalize="characters" spellcheck="false" required /></label>
      <label>${say("Değeri", "Value")}<textarea id="secret-value" class="unseen" rows="2" autocomplete="off" autocapitalize="off" spellcheck="false" required></textarea></label>
      <button type="submit" class="btn">${say("Kasaya koy", "Put it in the vault")}</button></form>
    <form class="sheet composer" id="env-form"><h2>${say("Bir .env dosyasını toptan al", "Take over a whole .env file")}</h2>
      <label>${say("Dosyanın içindekiler", "What is in the file")}<textarea id="env-text" class="unseen" rows="4" autocomplete="off" autocapitalize="off" spellcheck="false" required></textarea></label>
      <small id="env-found" role="status">${esc(firstLine([], []))}</small>
      <button type="submit" class="btn">${say("Hepsini kasaya koy", "Put them all in the vault")}</button></form>
    <div class="line">${button("copy-key", say("Kasanın anahtarını kopyala", "Copy the key of the vault"))}${button("lock", say("Bu sekmede kilitle", "Lock it in this tab"))}</div></div>`;
}

/** Right after the vault was made. Once this tab is closed nobody can tell the key any more. */
export function keyView(key) {
  const place = (where, what, does, label) => `<li><p><strong>${esc(where)}</strong> ${what}</p>${does ? button(does, label, undefined, 'class="btn"') : ""}</li>`;
  return `<h2>${say("Kasanın anahtarı: şimdi kaydedin", "The key of your vault: keep it now")}</h2>
    <p>${say(
      "Anahtar yalnız bu sekmede duruyor; sekme kapanınca onu kimse geri getiremez, beyin de Trunkmates de. Önce şifre yöneticinize koyun.",
      "It is only in this tab. Once the tab is closed nobody can bring it back, neither the brain nor Trunkmates. Put it into your password manager first."
    )}</p>
    <pre class="ext-body" id="vault-new-key">${esc(key)}</pre>
    <ul class="places">
      ${place(say("Şifre yöneticiniz", "Your password manager"), say("Kaybolmasın diye.", "So that it is not lost."), "copy-key", say("Anahtarı kopyala", "Copy the key"))}
      ${place(say("Bulut oturumları", "Cloud sessions"), say(`claude.ai/code'da ortamın ayarlarını açın, ortam değişkenlerine ${code("BRAIN_VAULT_KEY=…")} satırını ekleyin. Açık oturum bunu görmez, yeni oturum görür.`, `Open the settings of the environment at claude.ai/code and add the line ${code("BRAIN_VAULT_KEY=…")} to its variables. A session that is open already does not see it, a new session does.`), "copy-line", say("Satırı kopyala", "Copy the line"))}
      ${place(say("Bir bilgisayar", "A computer"), say(`Proje klasöründe ${code("trunkmates vault key")} çalıştırıp anahtarı yapıştırın.`, `Run ${code("trunkmates vault key")} in the folder of the project and paste the key.`))}
    </ul>
    <p>${say("Anahtarı verdiğiniz herkes ve her oturum kasadaki bütün şifreleri açabilir.", "Everybody and every session you give the key to can open all the secrets in the vault.")}</p>
    ${button("kept", say("Anahtarı kaydettim", "I have kept the key"), undefined, 'class="btn"')}`;
}

/** What was found in a pasted .env, before anything is sent. */
export function firstLine(found, left) {
  if (!found.length) return say("Her satırda AD=değer olmalı.", "Every line is NAME=value.");
  const names = found.map((f) => f.name).join(", ");
  return say(`${found.length} şifre: ${names}`, `${found.length} ${found.length === 1 ? "secret" : "secrets"}: ${names}`) + (left.length ? say(`. Alınmayan: ${left.join(", ")}`, `. Left out: ${left.join(", ")}`) : "");
}
