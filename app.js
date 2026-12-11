/* L'Ardoise des cafés — version décentralisée
 *
 * Chaque téléphone garde toute l'ardoise de ses groupes (journal d'opérations).
 * Les opérations sont chiffrées avec la clé du groupe et échangées par le réseau
 * public Nostr (plusieurs relais indépendants). Aucun serveur à nous, aucun compte.
 * Fusion sans conflit : une tournée est un événement unique ; pour les présences
 * et les membres, la saisie la plus récente gagne.
 * Boissons (optionnel) : « drinks » = liste des boissons du groupe, « drink » = boisson
 * habituelle d'un membre ; la saisie la plus récente gagne. Les anciennes versions les ignorent.
 */
(function () {
"use strict";
const L = window.ArdoiseLib;
const RELAYS = JSON.parse(localStorage.getItem("ardoise-relays") || "null") || ["wss://relay.damus.io", "wss://nos.lol", "wss://relay.primal.net",
                "wss://nostr.mom", "wss://relay.nostr.net", "wss://offchain.pub"];
const KIND = 30078;                       // données d'application (NIP-78)

const $ = s => document.querySelector(s);
const pad = n => String(n).padStart(2, "0");
const enc = new TextEncoder(), dec = new TextDecoder();
const esc = t => String(t).replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const fmt = n => (n > 0 ? "+" : "") + n;
const byName = (a, b) => a.name.localeCompare(b.name, "fr");
const byOrder = (a, b) => (a.order ?? 99) - (b.order ?? 99) || byName(a, b);
const store = {
  get(k){ try { return localStorage.getItem(k); } catch(e){ return null; } },
  set(k, v){ try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch(e){} }
};
function todayStr(){ const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`; }
let TODAY = todayStr();
function showDate(){ $("#today").textContent = new Date().toLocaleDateString("fr-FR", {weekday:"long", day:"numeric", month:"long"}); }

/* ---------- petits outils crypto ---------- */
const b64u = u8 => { let s = ""; u8.forEach(b => s += String.fromCharCode(b)); return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,""); };
const unb64u = s => { s = s.replace(/-/g,"+").replace(/_/g,"/"); s += "===".slice((s.length + 3) % 4); return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
const rnd = n => crypto.getRandomValues(new Uint8Array(n));
const newId = () => b64u(rnd(9));
const sha = async s => new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const hex = u8 => Array.from(u8, b => b.toString(16).padStart(2, "0")).join("");

let DEV = store.get("ardoise-dev"); if (!DEV){ DEV = newId(); store.set("ardoise-dev", DEV); }

/* ---------- groupes ---------- */
let groups = [];          // {gid, secret, name, sk, pk, key, ops:{}, outbox:Set}
let cur = null;

async function derive(meta){
  const sk = await sha("ardoise/sk/" + meta.secret);
  const raw = await sha("ardoise/enc/" + meta.secret);
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  const gid = hex(await sha("ardoise/gid/" + meta.secret)).slice(0, 16);
  const saved = JSON.parse(store.get("ardoise:g:" + gid) || "null") || {};
  return { gid, secret: meta.secret, name: meta.name || saved.name || "Groupe", sk, pk: L.getPublicKey(sk), key,
           ops: saved.ops || {}, outbox: new Set(saved.outbox || []) };
}
function saveList(){ store.set("ardoise:groups", JSON.stringify(groups.map(g => ({secret: g.secret, name: g.name})))); }
function saveGroup(g){ store.set("ardoise:g:" + g.gid, JSON.stringify({name: g.name, ops: g.ops, outbox: [...g.outbox]})); }
async function loadGroups(){
  let list = []; try { list = JSON.parse(store.get("ardoise:groups") || "[]"); } catch(e){}
  groups = [];
  for (const m of list){ try { groups.push(await derive(m)); } catch(e){} }
  cur = groups.find(g => g.gid === store.get("ardoise:current")) || groups[0] || null;
}
function selectGroup(g){
  cur = g; store.set("ardoise:current", g ? g.gid : null);
  hereDraft = {}; pendingDel = null; refold(); showView();
}
async function addGroup(secret, name){
  const exist = groups.find(g => g.secret === secret);
  if (exist){ selectGroup(exist); return exist; }
  const g = await derive({secret, name});
  groups.push(g); saveList(); saveGroup(g);
  selectGroup(g); subscribe();
  return g;
}
const inviteLink = g => location.origin + location.pathname + "#rejoindre=" + g.secret + "." + b64u(enc.encode(g.name));
function parseInvite(text){
  const m = String(text || "").match(/rejoindre=([A-Za-z0-9_-]{16,})\.?([A-Za-z0-9_-]*)/);
  if (!m) return null;
  let name = ""; try { name = dec.decode(unb64u(m[2])); } catch(e){}
  return { secret: m[1], name };
}

/* ---------- journal d'opérations ---------- */
function addOp(g, op, local){
  if (!op || !op.id || g.ops[op.id]) return false;
  g.ops[op.id] = op;
  if (local){ g.outbox.add(op.id); send(g, op.id); saveGroup(g); if (g === cur) refold(); }
  else later(g);
  return true;
}
// réception en rafale (premier chargement) : on enregistre et on redessine une fois
const dirty = new Set(); let laterT = null;
function later(g){
  dirty.add(g);
  if (!laterT) laterT = setTimeout(() => { laterT = null; dirty.forEach(saveGroup); if (dirty.has(cur)) refold(); dirty.clear(); }, 120);
}
const mkOp = (t, data) => Object.assign({ id: newId(), t, at: Date.now(), dev: DEV }, data);
const newer = (a, b) => !b || a.at > b.at || (a.at === b.at && a.id > b.id);

const DEFAULT_DRINKS = ["Expresso", "Café allongé", "Cappuccino", "Déca", "Thé", "Chocolat"];
let people = [], rounds = [], presents = [], hereDraft = {}, pendingDel = null;
let drinkList = DEFAULT_DRINKS.slice(), drinkOf = {};
function refold(){
  const g = cur; if (!g){ render(); return; }
  const mem = {}, rs = {}, undone = new Set(), here = {}, dk = {}; let meta = null, dl = null;
  for (const op of Object.values(g.ops)){
    if (op.t === "member"){ if (newer(op, mem[op.mid])) mem[op.mid] = op; }
    else if (op.t === "round") rs[op.id] = op;
    else if (op.t === "undo") undone.add(op.ref);
    else if (op.t === "meta"){ if (newer(op, meta)) meta = op; }
    else if (op.t === "drinks"){ if (Array.isArray(op.list) && newer(op, dl)) dl = op; }
    else if (op.t === "drink"){ if (op.mid && newer(op, dk[op.mid])) dk[op.mid] = op; }
    else if (op.t === "here" && op.date === TODAY){
      for (const [m, v] of Object.entries(op.set || {})) if (!here[m] || newer(op, here[m].op)) here[m] = {op, v};
    }
  }
  if (meta && meta.name && meta.name !== g.name){ g.name = meta.name; saveList(); }
  drinkList = dl ? dl.list.filter(x => typeof x === "string" && x.trim()) : DEFAULT_DRINKS.slice();
  drinkOf = {};
  for (const [m, o] of Object.entries(dk)) if (typeof o.drink === "string" && o.drink.trim()) drinkOf[m] = o.drink;
  people = Object.values(mem).map(o => ({ id: o.mid, name: o.name, active: o.active !== false, order: o.order ?? 99 }));
  rounds = Object.values(rs).filter(r => !undone.has(r.id)).map(r => ({
    id: r.id, date: r.date, at: new Date(r.at).toISOString(), payer: r.payer, presents: r.presents || [], pending: g.outbox.has(r.id) }));
  const on = Object.fromEntries(Object.entries(here).map(([m, x]) => [m, !!x.v]));
  Object.assign(on, hereDraft);
  presents = Object.keys(on).filter(m => on[m] && mem[m] && mem[m].active !== false);
  render();
}

/* ---------- réseau Nostr ---------- */
const pool = new L.SimplePool({ enableReconnect: true });
let sub = null, synced = false, seen = new Set(), lastEvent = 0, subAt = 0;
const connected = () => { try { return [...pool.listConnectionStatus().values()].filter(Boolean).length; } catch(e){ return 0; } };

async function seal(g, op){
  const iv = rnd(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({name: "AES-GCM", iv}, g.key, enc.encode(JSON.stringify(op))));
  const all = new Uint8Array(12 + ct.length); all.set(iv); all.set(ct, 12);
  return b64u(all);
}
async function unseal(g, s){
  const b = unb64u(s);
  const pt = await crypto.subtle.decrypt({name: "AES-GCM", iv: b.slice(0, 12)}, g.key, b.slice(12));
  return JSON.parse(dec.decode(pt));
}
const okOp = op => op && typeof op.id === "string" && typeof op.t === "string" && typeof op.at === "number";

function subscribe(){
  if (sub){ try { sub.close(); } catch(e){} sub = null; }
  synced = false; subAt = Date.now(); status();
  const authors = groups.map(g => g.pk);
  if (!authors.length) return;
  sub = pool.subscribeMany(RELAYS, { kinds: [KIND], authors, limit: 5000 }, {
    onevent(ev){
      const g = groups.find(x => x.pk === ev.pubkey); if (!g) return;
      const d = (ev.tags.find(t => t[0] === "d") || [])[1];
      if (d) seen.add(g.gid + ":" + d);
      lastEvent = Date.now();
      unseal(g, ev.content).then(op => {
        if (!okOp(op) || op.id !== d) return;
        if (g.outbox.delete(op.id)) later(g);
        addOp(g, op, false);
      }).catch(() => {});
    },
    oneose(){ if (connected()){ synced = true; heal(); } status(); }
  });
}
// après la synchro : on renvoie ce que les relais n'ont pas (saisies hors ligne, relais qui ont oublié)
function heal(){
  for (const g of groups) for (const id of Object.keys(g.ops))
    if (!seen.has(g.gid + ":" + id)) { g.outbox.add(id); send(g, id); }
}

const sendQ = []; let sending = false;
function send(g, id){ if (!sendQ.some(x => x.g === g && x.id === id)) sendQ.push({g, id}); status(); pumpSend(); }
async function pumpSend(){
  if (sending) return;
  const job = sendQ.shift(); if (!job){ status(); return; }
  sending = true;
  try {
    const op = job.g.ops[job.id];
    if (op && job.g.outbox.has(job.id)){
      const ev = L.finalizeEvent({ kind: KIND, created_at: Math.floor(Date.now() / 1000),
        tags: [["d", op.id]], content: await seal(job.g, op) }, job.g.sk);
      const res = pool.publish(RELAYS, ev);
      const ok = await Promise.any(res.map(p => Promise.race([p, new Promise((_, r) => setTimeout(r, 8000))]))).then(() => true, () => false);
      if (ok){ job.g.outbox.delete(job.id); seen.add(job.g.gid + ":" + job.id); saveGroup(job.g); if (job.g === cur) refold(); }
    }
  } catch(e){}
  sending = false;
  setTimeout(pumpSend, 250);           // en douceur, pour ne pas saturer les relais
}
function retryOutbox(){ for (const g of groups) for (const id of g.outbox) send(g, id); }

function status(msg, err){
  const el = $("#sync"); if (!el) return;
  const waiting = groups.reduce((n, g) => n + g.outbox.size, 0);
  el.classList.toggle("err", !!err);
  if (msg){ el.textContent = msg; return; }
  if (!cur){ el.textContent = ""; return; }
  const later = waiting ? ` (${waiting} à envoyer)` : "";
  if (navigator.onLine === false) el.textContent = "Hors ligne · enregistré sur ce téléphone" + later;
  else if (!connected() && Date.now() - subAt > 6000) el.textContent = "Réseau injoignable · enregistré sur ce téléphone" + later;
  else if (waiting) el.textContent = `Envoi au groupe… (${waiting})`;
  else if (!synced) el.textContent = "Synchronisation…";
  else { const t = new Date(); el.textContent = `Synchronisé à ${pad(t.getHours())}h${pad(t.getMinutes())}`; }
}

/* ---------- calcul ---------- */
function stats(){
  const s = {};
  people.forEach(p => s[p.id] = {paid: 0, drank: 0, last: ""});
  rounds.forEach(r => {
    const n = r.presents.length;
    if (s[r.payer]){ s[r.payer].paid += n; if (r.at > s[r.payer].last) s[r.payer].last = r.at; }
    r.presents.forEach(id => { if (s[id]) s[id].drank += 1; });
  });
  Object.values(s).forEach(v => v.solde = v.paid - v.drank);
  return s;
}
const nameOf = id => (people.find(p => p.id === id) || {}).name || id;
function nextPayer(s){
  const here = presents.filter(id => s[id]);
  if (!here.length) return null;
  return here.slice().sort((a, b) =>
    s[a].solde - s[b].solde || (s[a].last || "").localeCompare(s[b].last || "") || nameOf(a).localeCompare(nameOf(b), "fr"))[0];
}

/* ---------- rendu ---------- */
let lastPaidShown = null;
function renderPaid(){
  const el = $("#paid");
  const r = rounds.filter(r => r.date === TODAY).sort((a, b) => b.at.localeCompare(a.at))[0];
  $("#whoLabel").textContent = r ? "Prochaine tournée pour" : "Aujourd'hui, les cafés sont pour";
  if (!r){ el.hidden = true; lastPaidShown = null; return; }
  const n = r.presents.length, d = new Date(r.at);
  el.innerHTML = `<span class="ok" aria-hidden="true">✓</span><span>${esc(nameOf(r.payer))} vient de payer ${n} café${n>1?"s":""}` +
    `<small>${r.pending ? "Envoi au groupe…" : `Merci · ${pad(d.getHours())}h${pad(d.getMinutes())}`}</small></span>`;
  el.hidden = false;
  const sig = r.id;
  if (lastPaidShown !== null && lastPaidShown !== sig){ el.classList.remove("pop"); void el.offsetWidth; el.classList.add("pop"); }
  lastPaidShown = sig;
}
function render(){
  status();
  if (!cur) return;
  $("#groupName").textContent = cur.name;
  const s = stats();
  renderPaid();
  const next = nextPayer(s), n = presents.length;
  $("#count").textContent = n ? `${n} présent${n>1?"s":""} · ${n} café${n>1?"s":""}` : "";
  if (!next){ $("#who").textContent = people.length ? "En attente" : "Aucun participant"; $("#why").textContent = people.length ? "Cochez qui est là ce midi." : "Ajoute les collègues en bas de « Qui est là ce midi ? »."; }
  else {
    const v = s[next];
    $("#who").textContent = nameOf(next);
    $("#why").textContent = `Solde de ${fmt(v.solde)} : ${v.paid} café${v.paid>1?"s":""} offert${v.paid>1?"s":""} pour ${v.drank} bu${v.drank>1?"s":""}. Tournée de ${n} café${n>1?"s":""}.`;
  }
  const pay = $("#pay");
  pay.disabled = !next;
  pay.textContent = next ? `${nameOf(next)} a payé ${n} café${n>1?"s":""}` : "A payé";
  pay.dataset.id = next || "";
  const sel = $("#other");
  sel.innerHTML = '<option value="">Quelqu\'un d\'autre a payé…</option>' +
    presents.filter(id => id !== next && s[id]).map(id => `<option value="${esc(id)}">${esc(nameOf(id))}</option>`).join("");
  sel.disabled = !next;

  // les boutons de présence ne sont reconstruits que si la liste change (aucun tapotement perdu)
  const shown = people.filter(p => p.active).sort(byOrder);
  const sig = shown.map(p => p.id + "|" + p.name + "|" + (drinkOf[p.id] || "")).join("\n"), chips = $("#chips");
  if (chips.dataset.sig !== sig){
    chips.dataset.sig = sig;
    chips.innerHTML = shown.map(p => `<button class="chip" data-id="${esc(p.id)}" aria-pressed="false"><span class="dot"></span>${esc(p.name)}` +
      (drinkOf[p.id] ? `<small class="drk">${esc(drinkOf[p.id])}</small>` : "") + `</button>`).join("");
  }
  chips.querySelectorAll(".chip").forEach(b => { const on = String(presents.includes(b.dataset.id)); if (b.getAttribute("aria-pressed") !== on) b.setAttribute("aria-pressed", on); });

  renderOrder();
  if (panel === "drinks") renderDrinks();

  const list = people.slice().sort((a, b) => s[a.id].solde - s[b.id].solde || byName(a, b));
  $("#board").innerHTML = `<div class="row head"><span>Nom</span><span class="n">Offerts</span><span class="n">Bus</span><span class="n">Solde</span></div>` +
    list.map(p => {
      const v = s[p.id], here = presents.includes(p.id);
      const tag = p.id === next ? '<span class="tag next">paie</span>' : here ? '<span class="tag">là</span>' : "";
      return `<div class="row ${p.active ? "" : "off"}">
        <div class="name"><span>${esc(p.name)}</span>${tag}${p.active ? "" : '<span class="tag">parti</span>'}
          <button class="x" data-toggle="${esc(p.id)}">${p.active ? "retirer" : "réactiver"}</button></div>
        <span class="n">${v.paid}</span><span class="n">${v.drank}</span>
        <span class="solde ${v.solde<0?"neg":v.solde>0?"pos":""}">${fmt(v.solde)}</span></div>`;
    }).join("");

  const hist = rounds.slice().sort((a, b) => b.at.localeCompare(a.at)).slice(0, 15);
  $("#hist").innerHTML = hist.map(r => {
    const dt = new Date(r.date + "T12:00").toLocaleDateString("fr-FR", {weekday: "short", day: "numeric", month: "short"});
    const ctrl = pendingDel === r.id
      ? `<span class="confirm"><button class="btn-del" data-del="${esc(r.id)}">Supprimer</button><button class="btn-ghost" data-cancel>Annuler</button></span>`
      : `<button class="x" data-ask="${esc(r.id)}">annuler</button>`;
    return `<div class="h"><div><strong>${esc(nameOf(r.payer))}</strong> a offert ${r.presents.length} café${r.presents.length>1?"s":""}
      <div class="meta">${dt} · ${r.presents.map(nameOf).map(esc).join(", ")}${r.pending ? " · envoi…" : ""}</div></div>${ctrl}</div>`;
  }).join("") || `<div class="empty">Aucune tournée enregistrée. La première se fait depuis le bandeau du haut.</div>`;
}

/* ---------- la commande (boissons des présents, regroupées) ---------- */
function orderLines(){
  const by = new Map(), none = [];
  presents.map(id => people.find(p => p.id === id)).filter(Boolean).sort(byOrder).forEach(p => {
    const d = drinkOf[p.id];
    if (!d){ none.push(p.name); return; }
    const k = d.toLowerCase();
    if (!by.has(k)) by.set(k, { drink: d, names: [] });
    by.get(k).names.push(p.name);
  });
  // ordre : la liste du groupe, puis les boissons qui n'y sont plus
  const rank = d => { const i = drinkList.findIndex(x => x.toLowerCase() === d.toLowerCase()); return i < 0 ? 999 : i; };
  const lines = [...by.values()].sort((a, b) => b.names.length - a.names.length || rank(a.drink) - rank(b.drink) || a.drink.localeCompare(b.drink, "fr"));
  return { lines, none };
}
const orderText = () => orderLines().lines.map(l => `${l.names.length} ${l.drink.toLowerCase()}`).join(", ");
function renderOrder(){
  const { lines, none } = orderLines();
  const sec = $("#orderSec");
  const any = Object.keys(drinkOf).length > 0;
  sec.hidden = !any;                       // rien tant que personne n'a de boisson habituelle
  if (!any) return;
  $("#orderCopy").hidden = !lines.length;
  $("#order").innerHTML = (lines.map(l => `<div class="ol"><span class="on">${l.names.length}</span><span><strong>${esc(l.drink)}</strong>` +
      `<small>${l.names.map(esc).join(", ")}</small></span></div>`).join("") +
    (none.length ? `<div class="ol none"><span class="on">${none.length}</span><span><strong>Sans boisson habituelle</strong><small>${none.map(esc).join(", ")}</small></span></div>` : ""))
    || `<div class="empty">Cochez qui est là pour préparer la commande.</div>`;
}
$("#orderCopy").addEventListener("click", async () => {
  const t = orderText(); if (!t) return;
  try { await navigator.clipboard.writeText(t); showMode("Commande copiée : " + t); } catch(e){ showMode(t); }
});

/* ---------- réglage des boissons ---------- */
let drinksSig = "";
function renderDrinks(force){
  const shown = people.filter(p => p.active).sort(byOrder);
  // on ne reconstruit que si la liste change ; sinon on met juste les choix à jour (pas de focus perdu)
  const sig = JSON.stringify([drinkList, shown.map(p => [p.id, p.name, drinkList.some(d => d.toLowerCase() === (drinkOf[p.id] || "").toLowerCase()) ? "" : drinkOf[p.id] || ""])]);
  if (!force && sig === drinksSig){
    $("#dPeople").querySelectorAll("select[data-drink]").forEach(sel => {
      const want = drinkOf[sel.dataset.drink] || "";
      const opt = [...sel.options].find(o => o.value.toLowerCase() === want.toLowerCase());
      if (opt && !opt.selected) opt.selected = true;
    });
    return;
  }
  drinksSig = sig;
  const opts = cur => `<option value="">—</option>` +
    drinkList.concat(cur && !drinkList.some(d => d.toLowerCase() === cur.toLowerCase()) ? [cur] : [])
      .map(d => `<option value="${esc(d)}"${cur && d.toLowerCase() === cur.toLowerCase() ? " selected" : ""}>${esc(d)}</option>`).join("");
  $("#dPeople").innerHTML = shown.map(p => `<label class="dp"><span>${esc(p.name)}</span>` +
    `<select data-drink="${esc(p.id)}">${opts(drinkOf[p.id])}</select></label>`).join("")
    || '<p>Aucun participant pour l\'instant.</p>';
  $("#dList").innerHTML = drinkList.map((d, i) => `<span class="dl">${esc(d)}<button type="button" class="x" data-rmdrink="${i}" aria-label="Retirer ${esc(d)}">✕</button></span>`).join("")
    || '<p>Aucune boisson dans la liste.</p>';
}
function setDrinkList(list){ if (cur) addOp(cur, mkOp("drinks", { list }), true); }
$("#dPeople").addEventListener("change", e => {
  const sel = e.target.closest("select[data-drink]"); if (!sel || !cur) return;
  addOp(cur, mkOp("drink", { mid: sel.dataset.drink, drink: sel.value }), true);
});
$("#dAdd").addEventListener("submit", e => {
  e.preventDefault();
  const v = $("#dNew").value.trim().slice(0, 30); $("#dNew").value = "";
  if (!v || drinkList.some(d => d.toLowerCase() === v.toLowerCase())) return;
  setDrinkList(drinkList.concat(v));
});

/* ---------- vues ---------- */
const PANELS = ["welcome", "create", "join", "invite", "groups", "drinks"];
let panel = null;
function showView(){
  const p = panel || (cur ? null : "welcome");
  PANELS.forEach(id => $("#" + id).hidden = id !== p);
  $("#main").hidden = !cur || (p && p !== "invite" && p !== "groups");
  $("#groupBtn").hidden = !cur;
  if (p !== "join") stopScan();
  render();
}
function openPanel(name){
  panel = name;
  if (name === "create"){
    $("#cMsg").textContent = "";
    $("#cImportWrap").hidden = !(window.ARDOISE_API || "").trim();
  }
  if (name === "join"){ $("#jMsg").textContent = ""; $("#pasteLink").value = ""; }
  if (name === "invite" && cur){
    const link = inviteLink(cur);
    $("#iName").textContent = cur.name; $("#iLink").textContent = link;
    const q = L.qrcode(0, "M"); q.addData(link); q.make();
    $("#qr").innerHTML = q.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
  }
  if (name === "groups") renderGroups();
  if (name === "drinks"){ $("#dNew").value = ""; renderDrinks(true); }
  showView();
  window.scrollTo({top: 0, behavior: "smooth"});
}
function closePanel(){ panel = null; showView(); }
function renderGroups(){
  $("#glist").innerHTML = groups.map(g => `<div class="g"><div><strong>${esc(g.name)}</strong>${g === cur ? ' <span class="cur">· en cours</span>' : ""}</div>
    <span class="btns">${g === cur ? "" : `<button type="button" class="btn2" data-switch="${g.gid}">Ouvrir</button>`}
    <button type="button" class="x" data-leave="${g.gid}">${leaveAsk === g.gid ? "Confirmer le retrait" : "retirer de ce téléphone"}</button></span></div>`).join("")
    || '<p>Aucun groupe sur ce téléphone.</p>';
}
let leaveAsk = null;

/* ---------- actions sur l'ardoise ---------- */
let hereTimer = null;
function toggleHere(changes){
  Object.assign(hereDraft, changes);
  refold();
  clearTimeout(hereTimer);
  hereTimer = setTimeout(flushHere, 700);          // une seule opération pour une rafale de coches
}
function flushHere(){
  clearTimeout(hereTimer); hereTimer = null;
  if (!cur || !Object.keys(hereDraft).length) return;
  const set = hereDraft; hereDraft = {};
  addOp(cur, mkOp("here", { date: TODAY, set }), true);
}
function payRound(payer){
  if (!payer || !cur || !presents.length) return;
  flushHere();
  addOp(cur, mkOp("round", { date: TODAY, payer, presents: presents.slice() }), true);
}
$("#chips").addEventListener("click", e => {
  const b = e.target.closest(".chip"); if (!b) return;
  const id = b.dataset.id;
  toggleHere({ [id]: !presents.includes(id) });
});
$("#all").addEventListener("click", () => toggleHere(Object.fromEntries(people.filter(p => p.active).map(p => [p.id, true]))));
$("#none").addEventListener("click", () => toggleHere(Object.fromEntries(people.map(p => [p.id, false]))));
$("#pay").addEventListener("click", e => payRound(e.currentTarget.dataset.id));
$("#other").addEventListener("change", e => { const v = e.target.value; e.target.value = ""; payRound(v); });
const slug = name => name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x";
function addMember(name, order){
  name = name.trim().slice(0, 30);
  if (!name || !cur) return;
  const same = people.find(p => p.name.toLowerCase() === name.toLowerCase());
  if (same){ if (!same.active) addOp(cur, mkOp("member", { mid: same.id, name: same.name, active: true, order: same.order }), true); return; }
  let mid = slug(name); if (people.some(p => p.id === mid)) mid += "-" + newId().slice(0, 4);
  addOp(cur, mkOp("member", { mid, name, active: true, order: order ?? (100 + people.length) }), true);
}
$("#addForm").addEventListener("submit", e => { e.preventDefault(); addMember($("#newName").value); $("#newName").value = ""; });

document.addEventListener("click", e => {
  const t = e.target.closest("button,[data-open]"); if (!t) return;
  const d = t.dataset;
  if (d.open){ openPanel(d.open); return; }
  if (t.hasAttribute("data-close")){ closePanel(); return; }
  if (d.ask){ pendingDel = d.ask; render(); }
  else if (t.hasAttribute("data-cancel")){ pendingDel = null; render(); }
  else if (d.del){ pendingDel = null; addOp(cur, mkOp("undo", { ref: d.del }), true); }
  else if (d.toggle){
    const p = people.find(x => x.id === d.toggle); if (!p) return;
    flushHere();
    addOp(cur, mkOp("member", { mid: p.id, name: p.name, active: !p.active, order: p.order }), true);
  }
  else if (d.rmdrink !== undefined){ setDrinkList(drinkList.filter((_, i) => i !== +d.rmdrink)); }
  else if (d.switch){ selectGroup(groups.find(g => g.gid === d.switch)); panel = null; showView(); }
  else if (d.leave){
    if (leaveAsk !== d.leave){ leaveAsk = d.leave; renderGroups(); return; }
    leaveAsk = null;
    const g = groups.find(x => x.gid === d.leave); if (!g) return;
    groups = groups.filter(x => x !== g); store.set("ardoise:g:" + g.gid, null); saveList();
    if (cur === g) selectGroup(groups[0] || null);
    subscribe(); renderGroups(); if (!groups.length){ panel = null; showView(); }
  }
});
$("#groupBtn").addEventListener("click", () => openPanel("groups"));

/* ---------- créer un groupe ---------- */
$("#create").addEventListener("submit", async e => {
  e.preventDefault();
  const name = $("#cName").value.trim(); if (!name) return;
  const names = $("#cMembers").value.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);
  const wantImport = !$("#cImportWrap").hidden && $("#cImport").checked;
  $("#cGo").disabled = true; $("#cMsg").textContent = wantImport ? "Lecture de l'ancienne ardoise…" : "";
  let old = null;
  if (wantImport){
    try { old = await fetchGoogle(); }
    catch(err){ $("#cMsg").textContent = "Impossible de lire l'ancienne ardoise Google. Décoche la case ou réessaie."; $("#cGo").disabled = false; return; }
  }
  const g = await addGroup(b64u(rnd(18)), name);
  addOp(g, mkOp("meta", { name }), true);
  if (old) importGoogle(g, old);
  names.forEach((n, i) => addMember(n, i));
  $("#cGo").disabled = false; $("#cName").value = ""; $("#cMembers").value = "";
  openPanel("invite");
});
function fetchGoogle(){
  const url = window.ARDOISE_API.trim() + "?action=getState&_=" + Date.now();
  return fetch(url, {redirect: "follow", cache: "no-store"}).then(r => r.json()).then(j => { if (!j.ok) throw new Error(j.error); return j.state; });
}
function importGoogle(g, st){
  const t0 = Date.parse("2026-01-01T00:00:00Z");
  const fixed = (st.fixed || []).map((name, i) => ({ id: name.toLowerCase(), name, active: true, order: i }));
  const extra = (st.membres || []).filter(m => !fixed.some(f => f.id === m.id)).map((m, i) => ({ id: m.id, name: m.name, active: m.active !== false, order: 50 + i }));
  const all = fixed.map(f => Object.assign(f, (st.membres || []).find(m => m.id === f.id) ? { active: (st.membres.find(m => m.id === f.id)).active !== false } : {})).concat(extra);
  (st.tournees || []).forEach(r => [r.payer, ...(r.presents || [])].forEach(id => {
    if (id && !all.some(p => p.id === id)) all.push({ id, name: id.charAt(0).toUpperCase() + id.slice(1), active: true, order: 90 });
  }));
  all.forEach(p => addOp(g, { id: "gm-" + p.id, t: "member", at: t0, dev: DEV, mid: p.id, name: p.name, active: p.active, order: p.order }, true));
  (st.tournees || []).forEach(r => {
    const at = Date.parse(r.at) || Date.parse(r.date + "T12:00:00");
    addOp(g, { id: "gr-" + r.id, t: "round", at, dev: DEV, date: r.date, payer: r.payer, presents: r.presents || [] }, true);
  });
}

/* ---------- rejoindre ---------- */
async function joinFrom(text){
  const inv = parseInvite(text);
  if (!inv){ $("#jMsg").textContent = "Ce n'est pas un lien d'invitation de l'ardoise."; return false; }
  stopScan();
  await addGroup(inv.secret, inv.name);
  panel = null; showView();
  showMode(`Tu as rejoint « ${cur.name} ». L'historique arrive en quelques secondes.`);
  return true;
}
$("#pasteForm").addEventListener("submit", e => { e.preventDefault(); joinFrom($("#pasteLink").value); });
let stream = null, scanTimer = null;
$("#scanBtn").addEventListener("click", async () => {
  $("#jMsg").textContent = "";
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
  } catch(e){ $("#jMsg").textContent = "Caméra inaccessible. Autorise la caméra, ou colle le lien d'invitation."; return; }
  const v = $("#video"); v.srcObject = stream; v.hidden = false; await v.play().catch(() => {});
  const c = document.createElement("canvas"), ctx = c.getContext("2d", { willReadFrequently: true });
  scanTimer = setInterval(() => {
    if (!v.videoWidth) return;
    const w = 480, h = Math.round(v.videoHeight * w / v.videoWidth);
    c.width = w; c.height = h; ctx.drawImage(v, 0, 0, w, h);
    const code = L.jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: "dontInvert" });
    if (code && code.data) joinFrom(code.data);
  }, 250);
});
function stopScan(){
  clearInterval(scanTimer); scanTimer = null;
  if (stream){ stream.getTracks().forEach(t => t.stop()); stream = null; }
  const v = $("#video"); if (v){ v.hidden = true; v.srcObject = null; }
}

/* ---------- partager l'invitation ---------- */
$("#shareInvite").addEventListener("click", async () => {
  const url = inviteLink(cur);
  try { if (navigator.share){ await navigator.share({ title: "L'Ardoise des cafés", text: `Rejoins « ${cur.name} » sur l'Ardoise des cafés`, url }); return; } } catch(e){ return; }
  copy(url);
});
$("#copyInvite").addEventListener("click", () => copy(inviteLink(cur)));
async function copy(t){ try { await navigator.clipboard.writeText(t); showMode("Lien d'invitation copié."); } catch(e){ showMode(t); } }

/* ---------- sauvegarde ---------- */
$("#exportBtn").addEventListener("click", () => {
  const data = { app: "ardoise-cafes", v: 1, exported: new Date().toISOString(),
                 groups: groups.map(g => ({ secret: g.secret, name: g.name, ops: g.ops })) };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
  a.download = `ardoise-cafes-${todayStr()}.json`; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});
$("#importFile").addEventListener("change", async e => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (data.app !== "ardoise-cafes") throw new Error();
    let n = 0;
    for (const x of data.groups || []){
      const g = await addGroup(x.secret, x.name);
      for (const op of Object.values(x.ops || {})) if (okOp(op) && addOp(g, op, false)) { g.outbox.add(op.id); send(g, op.id); n++; }
      saveGroup(g);
    }
    showMode(`Sauvegarde restaurée (${n} élément${n > 1 ? "s" : ""} ajouté${n > 1 ? "s" : ""}).`);
    panel = null; showView();
  } catch(err){ showMode("Ce fichier n'est pas une sauvegarde de l'ardoise."); }
});

function showMode(t){ const m = $("#mode"); m.textContent = t; m.hidden = false; clearTimeout(showMode.t); showMode.t = setTimeout(() => m.hidden = true, 8000); }

/* ---------- vie de l'appli ---------- */
function tick(){
  if (todayStr() !== TODAY){ TODAY = todayStr(); showDate(); hereDraft = {}; refold(); }
  status();
}
function wake(){
  if (document.visibilityState !== "visible") return;
  tick(); subscribe(); retryOutbox();
}
document.addEventListener("visibilitychange", wake);
window.addEventListener("online", wake);
window.addEventListener("offline", () => status());
window.addEventListener("pagehide", flushHere);
setInterval(tick, 30000);
setInterval(() => { if (!synced || !connected()) subscribe(); retryOutbox(); }, 45000);

(async function start(){
  showDate();
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch(e){}
  await loadGroups();
  const hash = location.hash;
  if (parseInvite(hash)) history.replaceState(null, "", location.pathname + location.search);
  refold(); showView(); subscribe(); retryOutbox();
  if (parseInvite(hash)) await joinFrom(hash);
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
})();
