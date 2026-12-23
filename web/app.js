"use strict";

const APP_VERSION = (document.currentScript?.src.match(/[?&]v=(\d+)/) || [])[1] || null;  // versione di questa copia

// ================= utilità =================

const $ = (id) => document.getElementById(id);
const eur = (n) => (n ?? 0).toLocaleString(LOCALE, { style: "currency", currency: "EUR" });
const eur0 = (n) => (n ?? 0).toLocaleString(LOCALE, { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
// budget: senza centesimi se è una cifra tonda, con i centesimi se l'hai scritta con la virgola (es. 12,50)
const eurB = (n) => (Math.abs((n ?? 0) - Math.round(n ?? 0)) > 0.004 ? eur(n) : eur0(n));
const MONTHS = ["Gennaio","Febbraio","Marzo","Aprile","Maggio","Giugno","Luglio","Agosto","Settembre","Ottobre","Novembre","Dicembre"];
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const sign = (n) => (n < -0.004 ? "neg" : n > 0.004 ? "pos" : "");
const parseAmount = (s) => {
  let t = String(s ?? "").replace(/\s|€/g, "");
  if (t.includes(",") && t.includes(".")) t = t.lastIndexOf(",") > t.lastIndexOf(".") ? t.replace(/\./g, "") : t.replace(/,/g, "");
  return parseFloat(t.replace(/\.(?=\d{3}\b)/g, "").replace(",", "."));
};
const DEC = LANG === "en" ? "." : ",";  // separatore dei decimali nei campi
const numIn = (n) => (n ? String(Math.round(n * 100) / 100).replace(".", DEC) : "");
const amountIn = (n) => (n ? n.toFixed(2).replace(".", DEC) : "");
const isoDay = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
const today = () => isoDay(new Date());
const yesterday = () => isoDay(new Date(Date.now() - 864e5));
const fmtDay = (d) => (!d ? "" : d === today() ? tr("Oggi") : d === yesterday() ? tr("Ieri")
  : new Date(d).toLocaleDateString(LOCALE, { weekday: "short", day: "numeric", month: "short" }));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const EMOJI = [
  ["trasporto principale", "🚆"], ["alloggio", "🛏️"], ["cibo spesa", "🛒"], ["cibo", "🍝"], ["intratten", "🎟️"],
  ["attivit", "🎟️"], ["shopping", "🛍️"], ["imprevist", "⚠️"],
  ["affitto", "🏠"], ["spesa", "🛒"], ["mensa", "🍽️"], ["lavatric", "🧺"], ["abbigliamento", "👕"], ["abbonament", "🔁"],
  ["viagg", "✈️"], ["svago", "🎉"], ["varie", "📦"], ["trasport", "🚌"], ["cura", "💊"], ["casa", "🛋️"], ["fast food", "🍔"],
  ["ristorant", "🍔"], ["regal", "🎁"], ["commission", "🏦"], ["piccole", "🪙"], ["sport", "🏋️"], ["salute", "💊"],
];
const emoji = (cat) => (EMOJI.find(([k]) => String(cat || "").toLowerCase().includes(k)) || [, "💶"])[1];

// Un colore fisso per categoria (var --c1…--c15 in style.css), uguale in Home, Storico e Budget. Le categorie non in elenco
// prendono il primo colore libero, ricordato su questo dispositivo ("cat-colors") così non cambia più.
const CAT_COLOR = [["trasporto principale", 2], ["alloggio", 1], ["intratten", 4], ["attivit", 4], ["shopping", 9], ["imprevist", 3],
  ["affitto", 1], ["viagg", 2], ["varie", 3], ["svago", 4], ["abbonament", 5], ["spesa", 6], ["lavatric", 7], ["mensa", 8],
  ["abbigliamento", 9], ["trasport", 10], ["cura", 11], ["casa", 12], ["fast food", 13], ["ristora", 13], ["regal", 14], ["sport", 15]];
const CAT_COLORS = 15;
const fixedColor = (k) => CAT_COLOR.find(([q]) => k.includes(q))?.[1];
function catColor(cat) {
  const k = String(cat || "").toLowerCase();
  let n = fixedColor(k);
  if (!n) {
    const saved = store.get("cat-colors", {});
    n = saved[k];
    if (!n) {
      const used = new Set([...Object.values(saved), ...(data?.summary?.categories || []).map((c) => fixedColor(c.category.toLowerCase()))]);
      const free = Array.from({ length: CAT_COLORS }, (_, i) => CAT_COLORS - i).filter((i) => !used.has(i));
      n = free[0] || 1 + [...k].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % CAT_COLORS, 7);
      if (k) store.set("cat-colors", { ...saved, [k]: n });
    }
  }
  return `var(--c${n})`;
}
/** Quadratino con l'emoji nel colore della categoria. */
const catIcon = (cat) => `<span class="emoji cat" style="--c:${catColor(cat)}">${emoji(cat)}</span>`;

// ---------- grafico a torta ----------
// donuts[id] = { slices: [{ name, value, off, center }], rest, restName, center, label }; center = { top, num, of, state, tone }
const donuts = {};
const donutSel = {};
function arcPath(a, b) {
  b = Math.min(b, a + 2 * Math.PI - 0.0001);
  const pt = (r, t) => `${(130 + r * Math.sin(t)).toFixed(2)} ${(130 - r * Math.cos(t)).toFixed(2)}`;
  const big = b - a > Math.PI ? 1 : 0;
  return `M${pt(126, a)}A126 126 0 ${big} 1 ${pt(126, b)}L${pt(97, b)}A97 97 0 ${big} 0 ${pt(97, a)}Z`;
}
function drawDonut(id, cfg) {
  if (cfg) donuts[id] = cfg;
  const box = $(id), d = donuts[id];
  if (!box || !d) return;
  const slices = d.slices.filter((x) => x.value > 0);
  const keyOf = (x) => x.name + (x.pale ? "|da pagare" : "");
  const sel = slices.find((x) => keyOf(x) === donutSel[id]);
  const rest = Math.max(0, d.rest || 0);
  const full = slices.reduce((a, x) => a + x.value, 0) + rest;
  let t = 0;
  const parts = slices.map((x, i) => {
    const from = t; t += (x.value / full) * 2 * Math.PI;
    return `<path data-slice="${i}" d="${arcPath(from, t)}" class="${sel && sel !== x ? "dim" : ""}" style="${x.pale && !x.off ? "fill-opacity:.32;" : ""}fill:${x.off ? `url(#${id}-off)` : catColor(x.name)}"><title>${esc(x.name)}: ${eur(x.value)}</title></path>`;
  });
  if (rest > 0 || !full) parts.push(`<path d="${arcPath(t, 2 * Math.PI)}" class="rest"></path>`);
  const c = sel ? sel.center : d.center;
  box.innerHTML = `<svg viewBox="0 0 260 260" role="img" aria-label="${esc(d.label)}"><defs>
      <pattern id="${id}-off" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" class="off-bg"/><rect width="2.5" height="7" class="off-line"/></pattern></defs>${parts.join("")}</svg>`;
  if (d.mini) return;
  box.innerHTML += `<div class="donut-mid" aria-live="polite"><span>${esc(c.top)}</span><b class="${c.num.length > 10 ? "long" : ""}">${c.num}</b>${c.of ? `<span>${c.of}</span>` : ""}${c.state ? `<em class="${c.tone || ""}">${c.state}</em>` : ""}</div>`;
  box.onclick = (e) => {  // tocca una fetta: al centro quella categoria; ritocca (o tocca il centro) per tornare al totale
    const p = e.target.closest("[data-slice]");
    const name = p ? keyOf(slices[+p.dataset.slice]) : null;
    donutSel[id] = name === donutSel[id] ? null : name;
    drawDonut(id);
  };
}
/** Pagamenti fissi del mese in corso non ancora fatti: abbonamenti e ripetuti (dal server, `due`) + l'affitto se è ancora a zero. */
function dueItems(s0, list) {
  const waiting = queuedIn(s0.sheet).map((t) => lc(t.description));  // già scritti sul telefono, in attesa del Mac
  const out = (list || []).filter((d) => !waiting.some((w) => w.includes(lc(d.name))));
  s0.categories.forEach((c) => {
    if (lc(c.category).includes("affitto") && c.budget > 0 && !(c.total > 0) && !out.some((d) => lc(d.category) === lc(c.category)))
      out.push({ name: c.category, category: c.category, amount: c.budget });
  });
  return out.sort((a, b) => b.amount - a.amount);
}
const dueOf = (list, cat) => r2(list.filter((d) => lc(d.category) === lc(cat)).reduce((a, d) => a + d.amount, 0));

/** Grafico delle spese di un mese: s0 = tutte le categorie, s = solo quelle che conti, due = fissi ancora da pagare (fette chiare). */
function spendDonut(id, s0, s, { past = false, due = [], mini = false } = {}) {
  const left = r2(s.budget - s.total);
  const toPay = [...new Set(due.map((d) => d.category))].map((cat) => ({ name: cat, value: dueOf(due, cat), pale: true, off: isExcluded(cat),
    center: { top: cat, num: eur(dueOf(due, cat)), of: "", state: "Ancora da pagare", tone: "off" } }));
  const toPaySum = toPay.filter((x) => !x.off).reduce((a, x) => a + x.value, 0);
  drawDonut(id, {
    label: "Spese per categoria",
    mini,
    slices: [...s0.categories.filter((c) => c.total > 0).sort((a, b) => b.total - a.total).map((c) => {
      const off = isExcluded(c.category), d = r2(c.budget - c.total);
      return { name: c.category, value: c.total, off, center: { top: c.category, num: eur(c.total), of: c.budget ? `su ${eurB(c.budget)}` : "nessun budget",
        state: off ? "non contata" : !c.budget ? "" : d < 0 ? `Oltre di ${eur(-d)}` : `Restano ${eur(d)}`, tone: off ? "off" : d < 0 ? "neg" : "" } };
    }), ...toPay],
    rest: r2(left - toPaySum),
    center: { top: "Hai speso", num: eur(s.total), of: s.budget > 0 ? `su ${eurB(s.budget)}` : "",
      state: !(s.budget > 0) ? "" : left < 0 ? `Oltre di ${eur(-left)}` : past ? `Avanzati ${eur(left)}` : `Ti restano ${eur(left)}`, tone: left < 0 ? "neg" : "" },
  });
}

function toast(msg) {
  // modifica appena messa in coda a Mac spento: lo dico, così si sa che non è persa
  if (Date.now() - lastQueuedAt < 2000 && !/Mac/.test(msg)) msg += " · sul telefono, arriva al Mac appena si accende";
  const t = $("toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("show"), 2800);
}

// ---------- copia locale delle risposte (per vedere i dati con il Mac spento) ----------
// Ogni lettura riuscita (GET) viene salvata nel telefono; se il Mac non risponde si mostra l'ultima copia.
const OFF_MAX = 60;
const offKey = (path) => "api:" + path.replace(/([?&])day=[^&]*&?/, "$1").replace(/[?&]$/, "");
let staleSince = null;  // ora della copia più vecchia mostrata mentre il Mac non risponde
let onlyKey = null;     // mentre riapplico le modifiche in coda a una copia appena arrivata: tocco solo quella
function offSave(path, value) {
  try {
    const idx = store.get("api-index", []).filter((k) => k !== offKey(path));
    idx.push(offKey(path));
    while (idx.length > OFF_MAX) localStorage.removeItem(idx.shift());
    localStorage.setItem(offKey(path), JSON.stringify({ t: Date.now(), v: value }));
    store.set("api-index", idx);
    // la copia appena arrivata dal Mac non ha ancora le modifiche in coda: le riapplico solo a lei (onlyKey),
    // se no "tornerebbero com'erano"; le altre copie le hanno già
    if (!onlyKey && store.get("ops", []).length) {
      onlyKey = offKey(path);
      try { store.get("ops", []).forEach((op) => patchOffline(op)); } finally { onlyKey = null; }
    }
  } catch { /* telefono pieno: pazienza, si resta senza copia */ }
}
function offLoad(path) {
  const c = store.get(offKey(path), null);
  if (!c) return null;
  staleSince = Math.min(staleSince || Infinity, c.t);
  return c.v;
}

async function api(path, opts = {}) {
  const read = !opts.method || opts.method === "GET";
  // Mac spento: le letture mostrano subito la copia salvata (e intanto riprovo in sottofondo), senza aspettare
  if (read && !online && !opts.fresh) {
    const cached = offLoad(path);
    if (cached) { revalidate(path); return derive(path, rollCached(path, cached)); }
  }
  // con il Mac spento la richiesta può restare appesa a lungo: dopo un po' si rinuncia (letture: copia salvata, modifiche: coda)
  const hasCopy = read && !!store.get(offKey(path), null);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeout || (read ? (online ? (hasCopy ? 3000 : 8000) : 1500)
    : path.startsWith("/api/import") || path.startsWith("/api/advice") ? 120000 : online ? 12000 : 4000));
  let res;
  try {
    res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts, signal: ctl.signal,
      body: opts.body ? JSON.stringify(opts.body) : undefined });
  } catch (err) {
    clearTimeout(timer);
    err.network = true;  // solo questi errori vogliono dire "il Mac non risponde"
    const cached = read ? offLoad(path) : null;
    if (cached) { if (online) setOnline(false); revalidate(path); return derive(path, rollCached(path, cached)); }
    if (!read && !opts.noQueue && queueable(path)) {  // modifica a Mac spento: in coda, e la vedi già
      queueOp(path, opts.method, opts.body);
      if (online) setOnline(false);
      return { status: "ok", offline: true };
    }
    throw err;
  }
  clearTimeout(timer);
  if (!res.ok) { const e = new Error((await res.json().catch(() => ({}))).detail || res.statusText); e.status = res.status; throw e; }
  const value = await res.json();
  if (read) { offSave(path, value); if (!online || staleSince) { staleSince = null; setOnline(true); } }
  else afterWrite(path, opts.body || {}, value);
  return value;
}

// Dopo una spesa aggiunta, cambiata o tolta (arrivata al Mac) riscarico subito le copie salvate che cambiano:
// prima si aggiornava solo la pagina aperta e il mese in corso, quindi spegnendo il Mac una spesa di un viaggio
// o di un altro mese "spariva" (o una tolta ricompariva) finché non riaprivi quella pagina col Mac acceso.
const EXPENSE_WRITES = ["/api/expenses", "/api/trips/expense", "/api/trips/edit", "/api/trips/delete-expense",
  "/api/trips/delete", "/api/trips/rename", "/api/import/save"];
const dirtyCopies = new Set();
function afterWrite(path, b, r) {
  if (!EXPENSE_WRITES.some((p) => path === p || path.startsWith(p + "/"))) return;
  const month = (sh) => sh && dirtyCopies.add("/api/month?sheet=" + encodeURIComponent(sh));
  const monthsFrom = (iso, n = 1) => { if (!iso) return; const d = new Date(iso + "T12:00");
    for (let k = 0; k < n; k++) month(MONTHS[new Date(d.getFullYear(), d.getMonth() + k, 1).getMonth()]); };
  month(b.sheet); month(r?.sheet);
  monthsFrom(b.date, b.split || 1); monthsFrom(b.prev?.date);
  for (const t of [b.trip, b.to_trip, r?.trip, b.name && path.startsWith("/api/trips/") ? b.name : null]) {
    if (t) dirtyCopies.add("/api/trip?name=" + encodeURIComponent(t));
  }
  if (path === "/api/import/save" || path === "/api/trips/delete" || path === "/api/trips/rename") {
    // tocca tanti mesi: riscarico tutti quelli che il telefono ha già
    offAll().filter((k) => k.startsWith("api:/api/month?")).forEach((k) => dirtyCopies.add(k.slice(4)));
  }
  ["/api/year", "/api/insights", "/api/trips"].forEach((p) => dirtyCopies.add(p));
  clearTimeout(afterWrite.timer);
  afterWrite.timer = setTimeout(refreshCopies, 600);
}
async function refreshCopies() {
  if (refreshCopies.busy) return;
  refreshCopies.busy = true;
  try {
    while (dirtyCopies.size && online) {
      const p = dirtyCopies.values().next().value;
      dirtyCopies.delete(p);
      // un viaggio appena rinominato/eliminato non esiste più: niente copia nuova (e tolgo quella vecchia)
      try { await api(p); } catch (err) { if (err.status === 404 || err.status === 400) localStorage.removeItem(offKey(p)); }
    }
  } finally { refreshCopies.busy = false; }
  if (dirtyCopies.size && online) { clearTimeout(afterWrite.timer); afterWrite.timer = setTimeout(refreshCopies, 600); }
}

// Mac spento a cavallo di due mesi: le copie salvate dicono ancora "mese scorso" (Home, Storico, Piano restavano
// su Novembre il 1° dicembre). Le porto sul mese del calendario, con le copie di quel mese se ci sono.
function rollCached(path, v) {
  const cal = MONTHS[new Date().getMonth()];
  const copy = (p) => store.get(offKey(p), null)?.v;
  try {
    if (path === "/api/months" && v?.months && v.current && v.current !== cal) {
      const idx = v.months.findIndex((x) => x.sheet === cal);
      if (idx < 0 || idx < v.months.findIndex((x) => x.sheet === v.current)) return v;
      const d = new Date(), nx = new Date(d.getFullYear(), d.getMonth() + 1, 1, 12);
      return { ...v, current: cal, this: { label: cal, date: isoDay(new Date(d.getFullYear(), d.getMonth(), 1, 12)) },
        next: { sheet: v.months[idx + 1]?.sheet || null, label: MONTHS[nx.getMonth()], date: isoDay(nx) },
        months: v.months.map((x, i) => ({ ...x, future: i > idx })) };
    }
    if (path.startsWith("/api/state") && v?.summary?.sheet && v.summary.sheet !== cal && MONTHS.indexOf(v.summary.sheet) >= 0) {
      const m = copy("/api/month?sheet=" + encodeURIComponent(cal));
      const cats = copy("/api/categories?sheet=" + encodeURIComponent(cal));
      if (!m && !cats) {  // del mese nuovo non ho niente: categorie del mese scorso, a zero
        const list = v.summary.categories.map((c) => ({ category: c.category, budget: 0, total: 0, left: 0, weeks: [0, 0, 0, 0, 0] }));
        return { ...v, today: today(), week: weekOf(today()), recent: [], summary: { sheet: cal, editable: true, categories: list, budget: 0, total: 0 } };
      }
      const summary = m ? m.summary : { sheet: cal, editable: true, income: cats.income, total: 0,
        categories: cats.categories.map((c) => ({ category: c.category, budget: c.budget || 0, total: 0, left: c.budget || 0, weeks: [0, 0, 0, 0, 0] })),
        budget: r2(cats.categories.reduce((a, c) => a + (c.budget || 0), 0)) };
      return { ...v, today: today(), week: weekOf(today()), summary, recent: m ? m.transactions.slice(0, 30) : [], due: m?.due || [] };
    }
  } catch {}
  return v;
}

/** Riprova una lettura in sottofondo (una alla volta): appena il Mac risponde torno in linea e mando le modifiche. */
async function revalidate(path) {
  if (revalidate.busy || Date.now() - (revalidate.last || 0) < 8000) return;
  revalidate.busy = true; revalidate.last = Date.now();
  try {
    const r = await fetch(path, { signal: AbortSignal.timeout?.(10000) });
    if (r.ok) {
      offSave(path, await r.json());
      staleSince = null;
      setOnline(true);
      await flushOps(); flushQueue(); refresh();
    }
  } catch {} finally { revalidate.busy = false; }
}

// ---------- modifiche a Mac spento ----------
// Ogni modifica che non arriva al Mac (budget, piano, spese già salvate, categorie, abbonamenti, viaggi…) resta qui
// in ordine e parte appena il Mac risponde. Intanto correggo le copie salvate nel telefono (patchOffline), così la
// modifica si vede subito e non "torna com'era" rientrando. Le spese nuove hanno la loro coda (queue).
const NO_QUEUE_EXACT = new Set(["/api/expenses", "/api/trips/expense", "/api/expenses/move"]);
const NO_QUEUE_PREFIX = ["/api/months/add", "/api/trips/rename", "/api/file/", "/api/push/", "/api/suggest", "/api/diag", "/api/advice", "/api/import", "/api/update"];
const queueable = (path) => !NO_QUEUE_EXACT.has(path) && !NO_QUEUE_PREFIX.some((p) => path.startsWith(p));
const ops = () => store.get("ops", []);
const setOps = (q) => store.set("ops", q);
let lastQueuedAt = 0;  // per dire nel messaggio che la modifica è sul telefono

function queueOp(path, method, body) {
  const q = ops();
  // il piano salvato più volte di fila: basta l'ultima versione (contiene tutto)
  const last = q.at(-1);
  if (last && path === "/api/budgets" && last.path === path && body?.full && last.body?.full && last.body.sheet === body.sheet) q.pop();
  q.push({ id: uid(), path, method, body, t: Date.now() });
  setOps(q);
  lastQueuedAt = Date.now();
  patchOffline({ path, body });
  renderStatus();
}

async function flushOps() {
  if (flushOps.busy) return;
  const q = ops();
  if (!q.length) return;
  flushOps.busy = true;
  let sent = 0;
  try {
    while (ops().length) {
      const op = ops()[0];
      try { await api(op.path, { method: op.method, body: op.body, noQueue: true }); sent++; }
      catch (err) {
        if (err.network) break;                                         // Mac ancora spento: riprovo dopo
        if (err.status === 409 && /Excel/.test(err.message)) break;     // file aperto in Excel: riprovo dopo
        toast(`Una modifica fatta a Mac spento non è andata: ${err.message}`);
        window.__diag?.(`modifica offline scartata ${op.path}: ${err.message}`);
      }
      setOps(ops().filter((o) => o.id !== op.id));
    }
  } finally { flushOps.busy = false; }
  if (sent) {
    toast(`${sent} ${sent === 1 ? "modifica fatta a Mac spento inviata" : "modifiche fatte a Mac spento inviate"}`);
    renderStatus();
  }
}

// --- correzioni delle copie salvate ---
const lc = (x) => String(x || "").toLowerCase();
const K = {
  cats: (s) => offKey("/api/categories?sheet=" + encodeURIComponent(s)),
  month: (s) => offKey("/api/month?sheet=" + encodeURIComponent(s)),
  prop: (s) => offKey("/api/budget/proposal?" + new URLSearchParams({ save_rate: 0, sheet: s })),
  subs: (s) => offKey("/api/subscriptions?sheet=" + encodeURIComponent(s)),
  trip: (n) => offKey("/api/trip?name=" + encodeURIComponent(n)),
  state: offKey("/api/state"), profile: offKey("/api/profile"), year: offKey("/api/year"), trips: offKey("/api/trips"),
};
function offEdit(key, fn) {
  if (onlyKey && key !== onlyKey) return;
  const c = store.get(key, null);
  if (!c) return;
  fn(c.v);
  store.set(key, c);
}
const offAll = () => store.get("api-index", []);
const r2 = (x) => Math.round(x * 100) / 100;
const weekOf = (iso) => Math.min(5, Math.floor((new Date(iso + "T12:00").getDate() - 1) / 7) + 1);
const sheetOf = (iso) => MONTHS[new Date(iso + "T12:00").getMonth()];

/** Riepilogo del mese (categorie, settimane, totale): aggiungo/tolgo una spesa. */
function adjSummary(sum, category, week, amount) {
  if (!sum) return;
  let c = sum.categories.find((x) => lc(x.category) === lc(category));
  if (!c) { c = { category, budget: 0, weeks: [0, 0, 0, 0, 0], total: 0, left: 0 }; sum.categories.push(c); }
  if (c.weeks && week) c.weeks[week - 1] = r2((c.weeks[week - 1] || 0) + amount);
  c.total = r2((c.total || 0) + amount);
  c.left = r2((c.budget || 0) - c.total);
  sum.total = r2((sum.total || 0) + amount);
}
function setBudgetsIn(list, budgets, withLeft = true) {
  for (const [cat, val] of Object.entries(budgets)) {
    let c = list.find((x) => lc(x.category) === lc(cat));
    if (!c) { c = { category: cat, budget: 0, total: 0, weeks: [0, 0, 0, 0, 0] }; list.push(c); }
    c.budget = +val || 0;
    if (withLeft) c.left = r2(c.budget - (c.total || 0));
  }
}
function incomeWith(old, inc) {
  if (!inc) return old;
  const out = { ...old, ...inc };
  const base = Array.isArray(inc.items) ? inc.items.reduce((a, i) => a + (+i.amount || 0), 0)
    : ["borsa", "personale", "famiglia", "altro"].reduce((a, k) => a + (+out[k] || 0), 0);
  out.base = r2(base);
  out.riporto = inc.riporto != null ? +inc.riporto : 0;
  out.total = r2(base + (inc.riporto != null ? +inc.riporto : 0));
  return out;
}
function patchBudgets(sheet, budgets, income) {
  offEdit(K.cats(sheet), (v) => { setBudgetsIn(v.categories, budgets, false); if (income && v.income) v.income = incomeWith(v.income, income); });
  const sum = (v) => { setBudgetsIn(v.categories, budgets); v.budget = r2(v.categories.reduce((a, c) => a + (c.budget || 0), 0)); if (income && v.income) v.income = incomeWith(v.income, income); };
  offEdit(K.month(sheet), (v) => sum(v.summary));
  offEdit(K.state, (v) => { if (v.summary?.sheet === sheet) sum(v.summary); });
  offEdit(K.prop(sheet), (v) => {
    for (const [cat, val] of Object.entries(budgets)) { const r = v.rows.find((x) => lc(x.category) === lc(cat)); if (r) r.current = +val || 0; }
    if (income) { v.income = incomeWith(v.income, income); v.carry_included = income.riporto != null; }
  });
  offEdit(K.year, (v) => { const m = v.months?.find((x) => x.sheet === sheet); if (m) { const c = store.get(K.cats(sheet), null); if (c) m.budget = r2(c.v.categories.reduce((a, x) => a + (x.budget || 0), 0)); } });
}
function findTx(list, row, expect, sheetName) {
  const ok = (t) => (!sheetName || t.sheet === sheetName) && t.description === expect.description && Math.abs(t.amount - expect.amount) < 0.005;
  return list.find((t) => t.row === row && ok(t)) || list.find(ok);
}
function patchExpense(sheetName, row, expect, change) {  // change = null → eliminata
  let old = null;
  offEdit(K.month(sheetName), (v) => {
    const t = findTx(v.transactions, row, expect, sheetName); if (!t) return;
    old = { ...t };
    if (!change || (change.date && sheetOf(change.date) !== sheetName)) {
      v.transactions = v.transactions.filter((x) => x !== t);
      v.transactions.forEach((x) => { if (x.sheet === sheetName && x.row > t.row) x.row--; });
    } else {
      Object.assign(t, change, { week: change.date ? weekOf(change.date) : t.week });
    }
  });
  offEdit(K.state, (v) => {
    const t = findTx(v.recent || [], row, expect, sheetName);
    const src = t || old;
    if (v.summary?.sheet === sheetName && src) adjSummary(v.summary, src.category, src.week || weekOf(src.date), -src.amount);
    if (t) {
      if (!change) {
        v.recent = v.recent.filter((x) => x !== t);
        v.recent.forEach((x) => { if (x.sheet === sheetName && x.row > t.row) x.row--; });
      } else Object.assign(t, change, { week: change.date ? weekOf(change.date) : t.week });
    }
    if (change && src) {
      const date = change.date || src.date;
      if (v.summary?.sheet === sheetOf(date)) adjSummary(v.summary, change.category || src.category, weekOf(date), change.amount ?? src.amount);
    }
  });
  if (change?.date && sheetOf(change.date) !== sheetName && old) {
    offEdit(K.month(sheetOf(change.date)), (v) => {
      const t = { ...old, ...change, sheet: sheetOf(change.date), week: weekOf(change.date), row: 9999 };
      v.transactions.unshift(t);
    });
  }
}
// ---------- totali ricalcolati dalle spese (Mac spento) ----------
// A Mac spento le modifiche cambiano solo gli ELENCHI delle spese nelle copie salvate (mesi, viaggi, ultime spese).
// I totali — categorie, settimane, Home, Anno, righe "✈️ Viaggio" dei mesi — si ricalcolano qui da quegli elenchi,
// sempre allo stesso modo del Mac (excel.summary), invece di correggerli un pezzo alla volta in ogni modifica.
const copyOf = (key) => store.get(key, null);
const pendingFor = (test) => ops().some((o) => test(o.body || {}));
/** Riepilogo del mese rifatto dalle spese: budget dalle categorie, speso e settimane dalle spese. */
function summaryFrom(summary, txs) {
  const s = JSON.parse(JSON.stringify(summary));
  s.categories.forEach((c) => { c.total = 0; c.weeks = [0, 0, 0, 0, 0]; });
  for (const t of txs) {
    const name = String(t.category || "").trim() || "Senza categoria";
    let c = s.categories.find((x) => lc(x.category).trim() === lc(name));
    if (!c) { c = { category: name, budget: 0, total: 0, weeks: [0, 0, 0, 0, 0] }; s.categories.push(c); }
    const w = Math.min(5, Math.max(1, t.week || (t.date ? weekOf(t.date) : 1)));
    c.weeks[w - 1] = r2(c.weeks[w - 1] + t.amount);
    c.total = r2(c.total + t.amount);
  }
  s.categories.forEach((c) => (c.left = r2((c.budget || 0) - c.total)));
  s.total = r2(s.categories.reduce((a, c) => a + c.total, 0));
  s.budget = r2(s.categories.reduce((a, c) => a + (c.budget || 0), 0));
  return s;
}
/** Copia di un mese con le righe "✈️ Viaggio" prese dalle copie dei viaggi (se sono aggiornate) e i totali rifatti. */
function deriveMonth(v, t0 = 0) {
  const out = { ...v, transactions: [] };
  for (const t of v.transactions) {
    if (t.trip && t.date) {
      const c = copyOf(K.trip(t.trip));
      if (c && (c.t >= t0 || pendingFor((b) => b.trip === t.trip))) {
        const amount = r2(c.v.transactions.filter((x) => x.date && x.date.slice(0, 7) === t.date.slice(0, 7)).reduce((a, x) => a + x.amount, 0));
        if (amount < 0.005) continue;  // il viaggio in quel mese non ha più spese: la riga sparisce
        out.transactions.push({ ...t, amount });
        continue;
      }
    }
    out.transactions.push(t);
  }
  out.summary = summaryFrom(v.summary, out.transactions);
  return out;
}
function derive(path, v) {
  try {
    const key = offKey(path), own = copyOf(key)?.t || 0;
    if (path.startsWith("/api/month?")) return deriveMonth(v, own);
    if (path.startsWith("/api/state") && v?.summary?.sheet) {
      const m = copyOf(K.month(v.summary.sheet));
      // la copia del mese fa da riferimento se non è più vecchia di quella della Home (di solito arrivano insieme)
      if (!m || (m.t < own - 120e3 && !pendingFor((b) => b.sheet === v.summary.sheet))) return v;
      const dm = deriveMonth(m.v, m.t);
      const recent = [...dm.transactions].sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.row - a.row).slice(0, 30);
      return { ...v, summary: { ...dm.summary, income: v.summary.income ?? dm.summary.income }, recent };
    }
    if (path === "/api/year" && v?.months) {
      return { ...v, months: v.months.map((x) => {
        const m = x.sheet && copyOf(K.month(x.sheet));
        if (!m || !m.v.summary?.editable || (m.t < own - 600e3 && !pendingFor((b) => b.sheet === x.sheet))) return x;
        const s = deriveMonth(m.v, m.t).summary;
        return { ...x, budget: s.budget, spent: s.total, surplus: r2(s.budget - s.total), saved: r2(x.income - s.total) };
      }) };
    }
  } catch (err) { window.__diag?.(`totali offline non ricalcolati (${path}): ${err}`); }
  return v;
}
function tripTotals(v) {
  const s = v.summary;
  for (const c of s.categories) c.total = r2(v.transactions.filter((t) => lc(t.category) === lc(c.category)).reduce((a, t) => a + t.amount, 0));
  s.categories.forEach((c) => (c.left = r2((c.budget || 0) - c.total)));
  s.total = r2(v.transactions.reduce((a, t) => a + t.amount, 0));
  s.budget = r2(s.categories.reduce((a, c) => a + (c.budget || 0), 0));
  s.count = v.transactions.length;
  offEdit(K.trips, (l) => { const t = l.trips?.find((x) => x.name === s.name); if (t) Object.assign(t, { total: s.total, budget: s.budget, count: s.count, categories: s.categories }); });
}
function renameDeep(obj, from, to) {
  if (Array.isArray(obj)) return obj.forEach((x) => renameDeep(x, from, to));
  if (!obj || typeof obj !== "object") return;
  for (const k of Object.keys(obj)) {
    if (k === "category" && lc(obj[k]) === lc(from)) obj[k] = to;
    else renameDeep(obj[k], from, to);
  }
  if (Array.isArray(obj.categories)) obj.categories = obj.categories.map((c) => (typeof c === "string" && lc(c) === lc(from) ? to : c));
}

function patchOffline({ path, body: b }) {
  try {
    if (path === "/api/budgets") patchBudgets(b.sheet || (b.date ? sheetOf(b.date) : data?.summary?.sheet), b.budgets || {}, b.income && Object.keys(b.income).length ? b.income : null);
    else if (path === "/api/budgets/copy") {
      const src = store.get(K.cats(b.sheet), null)?.v.categories || [];
      const budgets = Object.fromEntries(src.filter((c) => !b.category || lc(c.category) === lc(b.category)).map((c) => [c.category, c.budget || 0]));
      b.targets.forEach((t) => patchBudgets(t, budgets));
    }
    else if (path === "/api/expenses/edit") {
      patchExpense(b.sheet, b.row, b.expect, { description: b.description, amount: b.amount, category: b.category, note: b.note, ...(b.date ? { date: b.date } : {}) });
    }
    else if (path === "/api/expenses/delete") patchExpense(b.sheet, b.row, b.expect, null);
    else if (path === "/api/profile") {
      offEdit(K.profile, (v) => Object.assign(v, b));
      if ("balance" in b) offEdit(offKey("/api/balance"), (v) => { for (const k of Object.keys(v)) delete v[k]; Object.assign(v, b.balance ? { ...b.balance, spent_since: 0, estimate: b.balance.amount } : { amount: null }); });
    }
    else if (path === "/api/subscriptions") offEdit(K.subs(b.sheet), (v) => { v.items = b.items.map((i, k) => ({ ...(v.items[k] || {}), ...i, label: i.name })); });
    else if (path === "/api/categories/rename") offAll().forEach((k) => offEdit(k, (v) => renameDeep(v, b.old, b.new)));
    else if (path === "/api/categories/add") {
      offEdit(K.cats(b.sheet), (v) => { if (!v.categories.some((c) => lc(c.category) === lc(b.name))) v.categories.push({ category: b.name, budget: b.budget || 0, total: 0 }); });
      offEdit(K.prop(b.sheet), (v) => v.rows.some((c) => lc(c.category) === lc(b.name)) || v.rows.push({ category: b.name, current: b.budget || 0, avg: 0, last: 0, months_over: 0, kind: "variabile", raw: 0, proposal: 0 }));
      patchBudgets(b.sheet, { [b.name]: b.budget || 0 });
    }
    else if (path === "/api/categories/delete") offAll().forEach((k) => offEdit(k, (v) => {
      const drop = (list) => list.filter((c) => typeof c === "string" ? lc(c) !== lc(b.name) : lc(c.category) !== lc(b.name));
      if (v.summary?.categories) {
        const gone = v.summary.categories.find((c) => lc(c.category) === lc(b.name));
        const to = b.move_to && v.summary.categories.find((c) => lc(c.category) === lc(b.move_to));
        if (gone && to) { to.total = r2(to.total + gone.total); to.weeks = (to.weeks || []).map((w, i) => r2(w + (gone.weeks?.[i] || 0))); to.left = r2(to.budget - to.total); }
        else if (gone) v.summary.total = r2(v.summary.total - gone.total);
        v.summary.categories = drop(v.summary.categories);
      }
      if (Array.isArray(v.categories)) v.categories = drop(v.categories);
      if (Array.isArray(v.rows)) v.rows = drop(v.rows);
      for (const list of [v.transactions, v.recent]) (list || []).forEach((t) => { if (lc(t.category) === lc(b.name)) t.category = b.move_to || ""; });
    }));
    else if (path === "/api/trips/budget") offEdit(K.trip(b.trip), (v) => { const c = v.summary.categories.find((x) => lc(x.category) === lc(b.category)); if (c) c.budget = +b.budget || 0; tripTotals(v); });
    else if (path === "/api/trips/category") offEdit(K.trip(b.trip), (v) => { if (v.categories.some((c) => lc(c) === lc(b.name))) return; v.summary.categories.push({ category: b.name, budget: +b.budget || 0, total: 0, left: 0 }); v.categories.push(b.name); v.free_slots--; tripTotals(v); });
    else if (path === "/api/trips/delete-category") offEdit(K.trip(b.trip), (v) => {
      v.summary.categories = v.summary.categories.filter((c) => !c.virtual && lc(c.category) !== lc(b.name));
      v.categories = v.categories.filter((c) => lc(c) !== lc(b.name));
      v.free_slots++;
      if (b.move_to) v.transactions.forEach((t) => { if (lc(t.category) === lc(b.name)) t.category = b.move_to; });
      tripTotals(v);
      const other = r2(v.transactions.filter((t) => !v.categories.some((c) => lc(c) === lc(t.category))).reduce((a, t) => a + t.amount, 0));
      if (other) v.summary.categories.push({ category: "Senza categoria", budget: 0, total: other, left: -other, virtual: true });
    });
    else if (path === "/api/trips/copy-budget") {
      const src = store.get(K.trip(b.source), null)?.v.summary.categories.filter((c) => !c.virtual) || [];
      offEdit(K.trip(b.trip), (v) => {
        for (const c of src) {
          const d = v.summary.categories.find((x) => lc(x.category) === lc(c.category));
          if (d) d.budget = c.budget; else { v.summary.categories.push({ category: c.category, budget: c.budget, total: 0, left: 0 }); v.categories.push(c.category); }
        }
        tripTotals(v);
      });
    }
    else if (path === "/api/trips/edit") {
      offEdit(K.trip(b.trip), (v) => { const t = findTx(v.transactions, b.row, b.expect); if (t) Object.assign(t, { description: b.description, amount: b.amount, category: b.category, note: b.note, ...(b.date ? { date: b.date } : {}) }); tripTotals(v); });
    }
    else if (path === "/api/trips/delete-expense") {
      offEdit(K.trip(b.trip), (v) => {
        const t = findTx(v.transactions, b.row, b.expect); if (!t) return;
        v.transactions = v.transactions.filter((x) => x !== t);
        v.transactions.forEach((x) => { if (x.row > t.row) x.row--; });
        tripTotals(v);
      });
    }
    else if (path === "/api/trips") {
      const src = b.copy_from && store.get(K.trip(b.copy_from), null)?.v.summary.categories.filter((c) => !c.virtual);
      const cats = (src || []).map((c) => ({ category: c.category, budget: c.budget, total: 0, left: c.budget }));
      const summary = { name: b.name, sheet: null, categories: cats, budget: r2(cats.reduce((a, c) => a + c.budget, 0)), total: 0, count: 0, from: null, to: null };
      if (!onlyKey) offSave("/api/trip?name=" + encodeURIComponent(b.name), { summary, transactions: [], categories: cats.map((c) => c.category), free_slots: 8 });
      offEdit(K.trips, (v) => { if (!v.trips.some((t) => t.name === b.name)) v.trips.unshift({ ...summary }); });
    }
    else if (path === "/api/trips/delete") offEdit(K.trips, (v) => { v.trips = v.trips.filter((t) => t.name !== b.name); });
  } catch (err) { window.__diag?.(`copia offline non aggiornata (${path}): ${err}`); }
}

let online = true;
function setOnline(v) {
  online = v; renderStatus();
  if (v && dirtyCopies.size) { clearTimeout(afterWrite.timer); afterWrite.timer = setTimeout(refreshCopies, 600); }  // copie rimaste da aggiornare
}
function failMsg(err) {
  if (err.network) { setOnline(false); return "Il Mac non è raggiungibile"; }
  if (err.status) return err.message;
  // errore dell'app (non della rete): finisce nella scatola nera con il dettaglio
  window.__diag?.("errore interno: " + String(err && (err.stack || err)).slice(0, 500));
  return "Qualcosa non ha funzionato: riprova";
}

// ================= stato generale =================

let data = store.get("state", null);
let view = "home";

const queue = () => store.get("queue", []);
const setQueue = (q) => store.set("queue", q);

// Spese ancora sul telefono (Mac spento) che cadono nel mese `sheetName`, una per rata se divisa.
// Servono a far contare subito nei totali quello che hai registrato: quando arrivano al Mac escono dalla coda
// e i totali veri le contengono già.
function queuedIn(sheetName) {
  const out = [];
  for (const e of queue()) {
    const n = e.trip ? 1 : Math.max(1, +e.split || 1);
    const part = r2(e.amount / n);
    const d0 = new Date(e.date + "T12:00");
    for (let k = 0; k < n; k++) {
      const d = new Date(d0.getFullYear(), d0.getMonth() + k, 1, 12);
      d.setDate(Math.min(d0.getDate(), new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
      const name = MONTHS[d.getMonth()];
      if (sheetName !== name && sheetName !== `${name} ${d.getFullYear()}`) continue;
      const iso = isoDay(d);
      out.push({ ...e, orig: e, queued: true, date: iso, week: weekOf(iso),
        amount: k < n - 1 ? part : r2(e.amount - part * (n - 1)),
        description: n > 1 ? `${e.description} (${k + 1}/${n})` : e.description,
        category: e.trip ? "Viaggi" : e.category, note: e.trip ? `✈️ ${e.trip}` + (e.note ? " · " + e.note : "") : e.note });
    }
  }
  return out;
}
/** Copia del riepilogo del mese con dentro le spese ancora in coda. */
function withQueued(sum, list) {
  if (!sum || !list.length) return sum;
  const s = JSON.parse(JSON.stringify(sum));
  list.forEach((t) => adjSummary(s, t.category, t.week, t.amount));
  return s;
}

async function refresh() {
  try {
    data = await api("/api/state?day=" + today());
    store.set("state", data);
    if (online && !staleSince) syncMonthCopy(data.summary?.sheet);
  } catch (e) { if (e.network) setOnline(false); else failMsg(e); }
  renderStatus();
  if (view === "home") renderHome();
}
// Home e Storico devono dare gli stessi numeri anche a Mac spento: ogni volta che la Home arriva fresca dal Mac
// aggiorno anche la copia del mese in corso (prima restava quella dell'ultima visita allo Storico, magari di giorni prima)
function syncMonthCopy(sheetName) {
  if (!sheetName || syncMonthCopy.busy) return;
  syncMonthCopy.busy = true;
  api("/api/month?sheet=" + encodeURIComponent(sheetName)).then((v) => {
    if (view === "history" && histMode === "month" && monthData?.summary?.sheet === sheetName
      && JSON.stringify(v) !== JSON.stringify(monthData)) { monthData = v; renderMonth(); }
  }).catch(() => {}).finally(() => (syncMonthCopy.busy = false));
}

function renderStatus() {
  const msgs = [];
  if (data?.problem && !data.went_back) msgs.push(["", "⚠️ " + data.problem]);
  if (!online) msgs.push(["", "📡 Il Mac non è raggiungibile: spese e modifiche restano sul telefono e partono dopo. Se il Mac è acceso, controlla che Tailscale sia attivo sul telefono."]);
  if (!online && staleSince) msgs.push(["warn", `🕘 Stai vedendo i dati del ${new Date(staleSince).toLocaleString(LOCALE, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}: quello che cambi parte appena il Mac risponde.`]);
  if (data?.excel_open) msgs.push(["warn", "📗 Il file è aperto in Excel sul Mac: le spese verranno scritte quando lo chiudi."]);
  const q = queue().length + (data?.pending || 0);
  if (q) msgs.push(["info", `⏳ ${q} ${q === 1 ? "spesa in attesa" : "spese in attesa"} di essere scritte`]);
  const o = ops().length;
  if (o) msgs.push(["info", `⏳ ${o} ${o === 1 ? "modifica fatta a Mac spento" : "modifiche fatte a Mac spento"}: ${o === 1 ? "parte" : "partono"} appena il Mac risponde`]);
  const back = data?.went_back;
  $("status").hidden = !msgs.length && !back;
  $("status").innerHTML = (back ? `<div class="went-back"><b>⚠️ ${esc(data.problem)}</b>
      ${back.time ? `<span>Ultimo salvataggio dell'app: ${esc(new Date(back.time).toLocaleString(LOCALE, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}</span>` : ""}
      <button type="button" class="primary" data-file="restore">Rimetti la versione dell'app</button>
      <button type="button" class="secondary" data-file="keep">Tieni il file com'è</button></div>` : "")
    + msgs.map(([c, m]) => `<div class="${c}">${esc(m)}</div>`).join("");
}
// File Excel tornato a una versione vecchia (Excel ha salvato una copia rimasta aperta): scegli tu cosa tenere
$("status").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-file]"); if (!b) return;
  const when = data?.went_back?.time ? new Date(data.went_back.time).toLocaleString(LOCALE, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
  const restore = b.dataset.file === "restore";
  const ok = await askConfirm(restore ? "Rimettere la versione dell'app?" : "Tenere il file com'è?", restore
    ? `Rimetto il file com'era dopo l'ultimo salvataggio dell'app${when ? ` (${when})` : ""}. Quello che hai scritto in Excel dopo si perde, ma una copia del file di adesso resta nei backup. Prima chiudi Excel sul Mac (Cmd+Q).`
    : `Tengo il file com'è adesso. Le spese fatte con l'app${when ? ` fino al ${when}` : ""} che non ci sono più vanno riscritte a mano.`,
    restore ? "Rimetti" : "Tieni");
  if (!ok) return;
  try {
    await api("/api/file/" + b.dataset.file, { method: "POST", noQueue: true });
    toast(restore ? "✓ File rimesso com'era: le spese in attesa sono state scritte" : "✓ Ok, si riparte da questo file");
    refresh();
  } catch (err) { toast(failMsg(err)); }
});

const knownCats = () => (data?.summary?.categories || []).map((c) => c.category);

// ================= navigazione =================

function go(name, opts = {}) {
  if (name === "savings") { name = "budget"; budgetMode = "sav"; }
  view = ["home", "history", "trips", "budget", "import", "settings", "cat"].includes(name) ? name : "home";
  if (view !== "budget") document.body.classList.remove("has-plan-bar");
  document.querySelectorAll(".view").forEach((v) => (v.hidden = v.id !== "view-" + view));
  document.querySelectorAll("#tabs [data-go]").forEach((b) => b.classList.toggle("on", b.dataset.go === ({ import: "history", settings: "home", cat: opts.from || catView?.from || "home" }[view] || view)));
  if (location.hash !== "#" + view) history.replaceState(null, "", "#" + view);
  window.scrollTo(0, 0);
  if (view === "home") { renderHome(); refresh(); }
  else { refresh(); ({ history: () => loadHistory(opts), trips: () => loadTrips(opts), budget: loadBudgetView, import: loadImport, settings: renderSettings, cat: () => loadCat(opts) }[view])(); }
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-go]");
  if (b) go(b.dataset.go, b.dataset.month ? { month: b.dataset.month } : undefined);
});
window.addEventListener("hashchange", () => { if (openFromLink()) return; const h = location.hash.slice(1); if (h && h !== view) go(h); });

// ---------- link da Comandi (Apple Pay): #add?amount=12,50 €&desc=LIDL → schermata ＋ già compilata ----------
const addLink = () => `${location.origin}/#add?amount=IMPORTO&desc=NEGOZIO`;
// il link resta nel telefono 1 minuto: se l'app si ricarica subito (versione nuova) la schermata si riapre lo stesso
function openFromLink(useStored = false) {
  let qs = null;
  if (location.hash.startsWith("#add")) {
    qs = location.hash.split("?")[1] || "";
    try { sessionStorage.setItem("add-link", JSON.stringify({ qs, t: Date.now() })); } catch {}
    history.replaceState(null, "", location.pathname + "#home");
  } else if (useStored) {
    try { const x = JSON.parse(sessionStorage.getItem("add-link") || "null"); if (x && Date.now() - x.t < 60e3) qs = x.qs; } catch {}
  }
  if (qs == null) return false;
  const q = new URLSearchParams(qs);
  if (view !== "home") go("home");
  openAdd();
  const n = parseAmount(String(q.get("amount") || "").replace(/[^\d,.]/g, ""));
  if (n > 0) $("amount").value = amountIn(n);
  let desc = String(q.get("desc") || "").replace(/\s+/g, " ").trim();
  if (desc === "NEGOZIO") desc = "";
  if (desc && desc === desc.toUpperCase()) desc = desc.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (c) => c.toUpperCase());  // LIDL ITALIA → Lidl Italia
  if (desc) { $("desc").value = desc; fetchSuggest(desc, false); }
  $("note").value = q.get("note") ?? (q.has("amount") ? "Apple Pay" : "");
  updateSave();
  return true;
}
$("applepay-copy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(addLink()); toast("✓ Link copiato: incollalo in Comandi"); }
  catch { $("applepay-link").select(); toast("Tieni premuto sul link e scegli Copia"); }
});
$("applepay-link").value = addLink();

// ================= ESCLUSIONI =================

// Le categorie che non vuoi contare: si toccano nell'elenco (Home e Storico) e diventano grigie, anche nel grafico.
let excluded = new Set(store.get("excluded", []));  // nomi in minuscolo, su questo dispositivo
const capFirst = (x) => x.charAt(0).toUpperCase() + x.slice(1);
const isExcluded = (cat) => excluded.has(String(cat || "").toLowerCase());

function exclChanged() {
  store.set("excluded", [...excluded]);
  if (view === "home") renderHome();
  if (view === "history" && monthData) renderMonth();
  if (view === "cat") loadCat();
}
function toggleExcluded(cat) {
  const k = String(cat).toLowerCase();
  excluded.has(k) ? excluded.delete(k) : excluded.add(k);
  donutSel["home-donut"] = donutSel["month-donut"] = null;
  exclChanged();
}
document.addEventListener("click", (e) => {
  if (!e.target.closest("[data-count-all]")) return;
  excluded.clear();
  exclChanged();
});
/** Riga sotto il grafico: quali categorie non stai contando. */
function offLine(s0) {
  const names = s0.categories.filter((c) => isExcluded(c.category) && (c.total > 0 || c.budget > 0)).map((c) => esc(c.category));
  return names.length ? `<p class="hero-note off-note"><span>Non conti: ${names.join(", ")}</span> <button type="button" class="text-btn" data-count-all>Contale tutte</button></p>` : "";
}

/** Totali di un riepilogo mese togliendo le categorie escluse. */
function adjusted(s) {
  const cats = s.categories.filter((c) => !isExcluded(c.category));
  const out = cats.reduce((a, c) => ({ total: a.total + c.total, budget: a.budget + c.budget }), { total: 0, budget: 0 });
  out.cats = cats;
  return out;
}

// ================= HOME =================

function renderHome() {
  const now = new Date();
  const wk = Math.min(5, Math.floor((now.getDate() - 1) / 7) + 1);
  $("home-month").textContent = now.toLocaleDateString(LOCALE, { weekday: "long", day: "numeric" }) + ` · settimana ${wk}`;
  $("home-title").textContent = data?.summary?.sheet || MONTHS[now.getMonth()];

  if (!data?.summary) { $("hero").innerHTML = `<p class="big-label">Caricamento…</p>`; return; }
  const s0 = withQueued(data.summary, queuedIn(data.summary.sheet));
  const s = { ...s0, ...adjusted(s0) };
  const daysLeft = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate() - now.getDate() + 1;
  const due = dueItems(s0, data.due);
  // grafico a torta: al centro speso, budget del mese (somma delle categorie) e quanto resta
  $("hero").innerHTML = `<div class="donut" id="home-donut"></div>`
    + (s0.budget > 0 ? `<div class="meta center-meta"><span>${daysLeft} giorni alla fine del mese</span></div>`
      : `<div class="meta center-meta"><span>Non hai ancora impostato il budget del mese.</span></div>
      <button class="primary cta" data-go="budget">Imposta il budget</button>`)
    + weekBox(s, wk) + dueBox(s, due) + offLine(s0) + unassignedLine(s, s0);
  spendDonut("home-donut", s0, s, { due });
  // le 4 dove spendi di più, più quelle sforate, da pagare o che non conti; le altre si aprono qui sotto
  const all = s0.categories.filter((c) => c.total > 0 || c.budget > 0).sort((a, b) => b.total - a.total);
  const few = all.filter((c, i) => i < HOME_CATS || isExcluded(c.category) || (c.budget > 0 && r2(c.total - c.budget) > 0) || dueOf(due, c.category) >= c.budget * 0.8 && dueOf(due, c.category) > 0);
  const more = all.length - few.length;
  $("home-cats").innerHTML = !all.length ? `<li class="empty" style="display:block">Ancora nessuna spesa.</li>`
    : (homeCatsOpen ? all : few).map((c) => catLine(c, dueOf(due, c.category))).join("")
      + (more > 0 ? `<li class="more-row"><button type="button" class="text-btn" data-more-cats>${homeCatsOpen ? "Mostra meno ▴" : `Altre ${more} ${more === 1 ? "categoria" : "categorie"} ▾`}</button></li>` : "");

  const rows = [...queue().map((e) => ({ ...e, queued: true })), ...(data.recent || [])].slice(0, 5);
  homeRows = rows;
  $("home-recent").innerHTML = rows.length ? rows.map((t, i) => txRow(t, i)).join("") : `<li class="empty" style="display:block">Tocca + per aggiungere la prima spesa.</li>`;
  $("home-recent").onclick = (e) => {
    const li = e.target.closest("li[data-i]"); if (!li) return;
    const t = rows[+li.dataset.i];
    if (t.trip && !t.queued) return go("trips", { trip: t.trip });
    openDetail(t, knownCats(), true, refresh);
  };
}

const HOME_CATS = 4;
let homeCatsOpen = false;

/** Speso oggi e in questa settimana (senza le categorie che non conti), comprese le spese ancora in coda.
    La riga ✈️ di un viaggio è il totale di tutto il viaggio: conta nella settimana, non in "Oggi". */
function weekBox(s, wk) {
  const week = s.cats.reduce((a, c) => a + (c.weeks?.[wk - 1] || 0), 0);
  const day = [...(data.recent || []), ...queuedIn(data.summary.sheet)]
    .filter((t) => t.date === today() && !t.trip && !isExcluded(t.category)).reduce((a, t) => a + t.amount, 0);
  return `<div class="week-box"><div><span>Oggi</span><b>${eur(r2(day))}</b></div><div><span>Questa settimana</span><b>${eur(r2(week))}</b></div></div>`;
}

/** "Ancora da pagare" (tocca per l'elenco) e "Davvero liberi" = quanto resta meno i pagamenti fissi in arrivo
    (se non basta: "Oltre il budget, pagato tutto" = lo sforamento finale). */
let dueOpen = false;
function dueBox(s, due) {
  const list = due.filter((d) => !isExcluded(d.category));
  if (!list.length || !(s.budget > 0)) return "";
  const tot = r2(list.reduce((a, d) => a + d.amount, 0)), free = r2(s.budget - s.total - tot);
  const when = (d) => d.date ? fmtDay(d.date) : d.day > 1 ? `giorno ${d.day}` : "";
  return `<div class="due-box"><button type="button" data-due aria-expanded="${dueOpen}"><span>Ancora da pagare ${dueOpen ? "▴" : "▾"}</span><b>${eur(tot)}</b></button>
    <div><span>${free >= 0 ? "Davvero liberi" : "Oltre il budget, pagato tutto"}</span><b class="${sign(free)}">${eur(Math.abs(free))}</b></div></div>`
    + (dueOpen ? `<ul class="due-list">${list.map((d) => `<li><span>${emoji(d.category)} ${esc(d.name)}${when(d) ? ` <small>${when(d)}</small>` : ""}</span><b>${eur(d.amount)}</b></li>`).join("")}
      <li class="hint">Affitto, abbonamenti e pagamenti che si ripetono, non ancora registrati questo mese.</li></ul>` : "");
}
$("hero").addEventListener("click", (e) => { if (e.target.closest("[data-due]")) { dueOpen = !dueOpen; renderHome(); } });

/** Sotto "Ti restano": i soldi del mese che non sono in nessuna categoria (come nel Piano), così i due numeri tornano. */
function unassignedLine(s, s0) {
  if (excluded.size || !(s.budget > 0) || !data?.summary?.income) return "";
  if (!profile.loaded) {
    if (!renderHome.askedProfile) {
      renderHome.askedProfile = true;
      api("/api/profile").then((p) => { if (!profile.loaded) { profile = { ...p, loaded: true }; renderHome(); } }).catch(() => {});
    }
    return "";
  }
  const avail = spendableFor(data.summary.sheet, data.summary.income);
  if (avail == null || avail <= 0) return "";
  const free = avail - s0.budget;
  if (free >= 0.5) return `<p class="hero-note">+ ${eurB(free)} non assegnati a nessuna categoria: se non li usi, a fine mese li risparmi.</p>`;
  if (free <= -0.5) return `<p class="hero-note neg">Le categorie superano di ${eurB(-free)} quello che hai a disposizione (${eurB(avail)}).</p>`;
  return "";
}

// Affitto, abbonamenti e viaggi si pagano in un colpo solo: niente giallo quando si avvicinano al budget
const LUMPY = ["affitto", "abbonament", "viagg"];

// ---------- scorri verso sinistra per eliminare (Home, Storico, viaggio) ----------
let homeRows = [], monthFlat = [];
const SWIPE = 92;  // larghezza del pulsante rosso

async function deleteTx(t, trip, after) {
  if (!(await askConfirm("Eliminare la spesa?", `${t.description} · ${eur(t.amount)}`))) return;
  if (t.queued) { setQueue(queue().filter((e) => e.id !== t.id)); toast("Spesa eliminata"); return after?.(); }
  try {
    const expect = { description: t.description, amount: t.amount };
    const prev = { category: t.category, date: t.date };
    if (trip) await api("/api/trips/delete-expense", { method: "POST", body: { trip, row: t.row, expect, prev } });
    else await api("/api/expenses/delete", { method: "POST", body: { sheet: t.sheet, row: t.row, expect, prev } });
    toast("Spesa eliminata");
    after?.();
  } catch (err) { toast(failMsg(err)); }
}

/** getItem(li) → { t, trip, after } se la riga si può eliminare, altrimenti null. */
function enableSwipe(container, getItem, onDelete = (it) => deleteTx(it.t, it.trip, it.after), opts = {}) {
  let li = null, start = null, dx = 0, horizontal = null;
  const closeAll = (except) => container.querySelectorAll("li.swiped").forEach((x) => {
    if (x !== except) { x.classList.remove("swiped"); x.style.transform = ""; }
  });
  container.addEventListener("touchstart", (e) => {
    if (e.target.closest(".swipe-del")) return;
    li = e.target.closest("li[data-i]");
    if (!li || !getItem(li)) { li = null; return; }
    start = { x: e.touches[0].clientX, y: e.touches[0].clientY, open: li.classList.contains("swiped") };
    dx = start.open ? -SWIPE : 0;
    horizontal = null;
    li.style.transition = "none";
  }, { passive: true });
  container.addEventListener("touchmove", (e) => {
    if (!li) return;
    const mx = e.touches[0].clientX - start.x, my = e.touches[0].clientY - start.y;
    if (horizontal === null && (Math.abs(mx) > 8 || Math.abs(my) > 8)) horizontal = Math.abs(mx) > Math.abs(my);
    if (!horizontal) return;
    e.preventDefault();  // mentre scorri di lato la pagina non si muove
    // il pulsante rosso c'è già mentre scorri: segue il dito ed entra da destra
    if (!li.querySelector(".swipe-del")) li.insertAdjacentHTML("beforeend", `<button type="button" class="swipe-del">Elimina</button>`);
    dx = Math.min(0, Math.max(-SWIPE * 1.6, mx + (start.open ? -SWIPE : 0)));
    li.style.transform = `translateX(${dx}px)`;
    li.style.setProperty("--pull", Math.max(SWIPE, -dx) + "px");  // oltre la larghezza il rosso si allunga
  }, { passive: false });
  container.addEventListener("touchend", () => {
    if (!li) return;
    li.style.transition = "";
    if (horizontal && opts.instant && dx < -SWIPE / 2) {  // scorri e basta: la riga esce a sinistra e si toglie
      const row = li, it = getItem(row);
      row.dataset.swipedAt = Date.now();
      row.style.transform = "translateX(-110%)";
      row.style.opacity = "0";
      setTimeout(() => it && onDelete(it), 200);
    } else if (horizontal) {
      const open = dx < -SWIPE / 2;
      li.style.removeProperty("--pull");
      li.classList.toggle("swiped", open);
      li.style.transform = open ? `translateX(-${SWIPE}px)` : "";
      if (open) closeAll(li);
      li.dataset.swipedAt = Date.now();
    }
    li = null;
  });
  // il tocco su "Elimina", o subito dopo aver scorso, non deve aprire la modifica
  container.addEventListener("click", (e) => {
    const row = e.target.closest("li[data-i]"); if (!row) return;
    const del = e.target.closest(".swipe-del");
    if (del || row.classList.contains("swiped") || Date.now() - (+row.dataset.swipedAt || 0) < 400) {
      e.stopImmediatePropagation(); e.preventDefault();
      if (del) { const it = getItem(row); if (it) onDelete(it); }
      row.classList.remove("swiped"); row.style.transform = "";
    }
  }, true);
}

/** Riga di Home e Storico: tocca il nome = apri la categoria; tocca il quadratino = conta / non contare. */
function catLine(c, due = 0, past = false) {
  const off = isExcluded(c.category), left = r2(c.budget - c.total), over = c.budget > 0 && left < 0;
  const near = !past && !over && c.budget > 0 && c.total / c.budget >= 0.8 && !LUMPY.some((k) => lc(c.category).includes(k));
  const sub = off ? "non contata" : over ? `oltre di ${eur(-left)} su ${eurB(c.budget)}` : due > 0 ? `${eur(due)} da pagare` : !c.budget ? "nessun budget"
    : left === 0 ? `tutto usato di ${eurB(c.budget)}` : `${past ? "avanzati" : "restano"} ${eur(left)} di ${eurB(c.budget)}`;
  return `<li class="cat-line ${off ? "off" : ""}" data-cat="${esc(c.category)}"><button type="button" class="cat-sq" data-toggle aria-pressed="${!off}" aria-label="${off ? "Conta" : "Non contare"} ${esc(c.category)}">${catIcon(c.category)}</button>
    <button type="button" class="cat-tap" data-open><span class="what"><b>${esc(c.category)}</b><small class="${off ? "" : over ? "neg" : near ? "warn" : ""}">${sub}</small></span><span class="amt">${eur(c.total)}</span><i aria-hidden="true">›</i></button></li>`;
}

function catRow(c) {
  const pct = c.budget > 0 ? Math.min(100, (c.total / c.budget) * 100) : (c.total > 0 ? 100 : 0);
  const over = c.budget > 0 && c.total > c.budget;
  const leftTxt = c.budget > 0 ? (over ? `sforato di ${eur(c.total - c.budget)}` : `restano ${eur(c.budget - c.total)}`) : "nessun budget";
  return `<li data-cat="${esc(c.category)}">${catIcon(c.category)}
    <div><div class="line"><span>${esc(c.category)}</span><span>${eur(c.total)}${c.budget ? " / " + eurB(c.budget) : ""}</span></div>
    <div class="bar"><i class="${over ? "over" : !c.budget ? "none" : ""}" style="width:${pct}%"></i></div>
    <div class="left ${over ? "neg" : ""}">${leftTxt}</div></div></li>`;
}

function txRow(t, i) {
  const link = t.trip && t.sheet;  // riga "✈️ Viaggio: …" in un mese
  const sub = link ? "Totale del viaggio · tocca per aprirlo" : `${esc(t.category || "—")} · ${fmtDay(t.date)}${t.queued ? " · in attesa" : ""}${t.note ? " · " + esc(t.note) : ""}`;
  return `<li data-i="${i}" class="${t.queued ? "queued" : ""}">${catIcon(link ? "Viaggi" : t.category)}
    <div class="what"><b>${esc(t.description)}</b><span>${sub}</span></div>
    <span class="amt">${eur(t.amount)}</span></li>`;
}

$("home-cats").addEventListener("click", (e) => {
  if (e.target.closest("[data-more-cats]")) { homeCatsOpen = !homeCatsOpen; return renderHome(); }
  const li = e.target.closest("li[data-cat]"); if (!li) return;
  if (e.target.closest("[data-toggle]")) return toggleExcluded(li.dataset.cat);
  if (e.target.closest("[data-open]")) go("cat", { cat: li.dataset.cat, sheet: data.summary.sheet, from: "home" });
});

// ================= UNA CATEGORIA (spese, budget e mese per mese) =================

let catView = null;   // { cat, sheet, from }
let catFlat = [];
async function loadCat(opts = {}) {
  if (opts.cat) catView = { cat: opts.cat, sheet: opts.sheet, from: opts.from || "home" };
  if (!catView) return go("home");
  const v = catView;
  $("cat-back").textContent = v.from === "history" ? "‹ Storico" : "‹ Home";
  $("cat-icon").innerHTML = catIcon(v.cat);
  $("cat-name").textContent = v.cat;
  if (opts.cat) { $("cat-hero").innerHTML = `<p class="big-label">Caricamento…</p>`; $("cat-hist").innerHTML = $("cat-tx").innerHTML = $("cat-avg").textContent = ""; }
  let months;
  try {
    const info = await api("/api/months");
    const seen = await Promise.all(info.months.filter((m) => !m.future || m.sheet === v.sheet).map(async (m) => {
      try { return { ...(await api("/api/month?sheet=" + encodeURIComponent(m.sheet))), current: m.sheet === info.current, future: m.future }; } catch { return null; }
    }));
    months = seen.filter(Boolean);
  } catch (err) { $("cat-hero").innerHTML = `<p class="empty">${esc(failMsg(err))}</p>`; return; }
  if (view !== "cat" || catView !== v) return;
  const rows = months.map((m) => {
    const s = withQueued(m.summary, queuedIn(m.summary.sheet));
    const c = s.categories.find((x) => lc(x.category) === lc(v.cat));
    return { m, s, sheet: s.sheet, total: c?.total || 0, budget: c?.budget || 0 };
  });
  const cur = rows.find((r) => r.sheet === v.sheet) || rows.at(-1);
  if (!cur) return;
  const left = r2(cur.budget - cur.total), off = isExcluded(v.cat), past = !cur.m.current && !cur.m.future;
  const due = cur.m.current ? dueOf(dueItems(cur.s, cur.m.due), v.cat) : 0;
  $("cat-hero").innerHTML = `<p class="big-label">Speso a ${esc(cur.sheet)}</p><div class="big-num">${eur(cur.total)}</div>
    ${cur.budget > 0 ? `<div class="progress"><i class="${left < 0 ? "over" : ""}" style="width:${Math.min(100, (cur.total / cur.budget) * 100)}%;${left < 0 ? "" : `background:${catColor(v.cat)}`}"></i></div>
      <div class="meta"><span>Budget ${eurB(cur.budget)}</span><span class="${left < 0 ? "neg" : ""}">${left < 0 ? `Oltre di ${eur(-left)}` : past ? `Avanzati ${eur(left)}` : `Restano ${eur(left)}`}</span></div>`
      : `<div class="meta"><span>Nessun budget</span></div>`}
    ${due > 0 ? `<p class="hero-note">${eur(due)} da pagare</p>` : ""}
    <div class="cat-acts">${cur.s.editable ? `<button type="button" class="secondary" data-cat-edit>Cambia budget</button>` : ""}
      <button type="button" class="secondary" data-cat-off>${off ? "Contala di nuovo" : "Non contarla"}</button></div>`;
  const done = rows.filter((r) => !r.m.current && !r.m.future);
  $("cat-avg").textContent = done.length ? `In media ${eur0(done.reduce((a, r) => a + r.total, 0) / done.length)} al mese · tocca un mese per vederne le spese` : "";
  const top = Math.max(1, ...rows.map((r) => Math.max(r.total, r.budget)));
  $("cat-hist").innerHTML = [...rows].reverse().map((r) => {
    const over = r.budget > 0 && r2(r.total - r.budget) > 0;
    return `<li><button type="button" data-sheet="${esc(r.sheet)}" aria-pressed="${r === cur}"><span class="line"><b>${esc(r.sheet)}</b>${r.m.current ? `<small>in corso</small>` : ""}<span class="${over ? "neg" : ""}">${eur(r.total)}<small>${r.budget ? ` / ${eurB(r.budget)}` : ""}</small></span></span>
      <span class="bar"><i style="width:${(r.total / top) * 100}%;background:${catColor(v.cat)}"></i>${r.budget ? `<em style="left:${(r.budget / top) * 100}%"></em>` : ""}</span></button></li>`;
  }).join("");
  $("cat-tx-title").textContent = `Le sue spese di ${cur.sheet}`;
  catFlat = [...queuedIn(cur.sheet), ...cur.m.transactions].filter((t) => lc(t.category) === lc(v.cat));
  $("cat-tx").innerHTML = catFlat.length ? catFlat.map((t, i) => txRow(t, i)).join("") : `<li class="empty" style="display:block">Nessuna spesa in questo mese.</li>`;
  loadCat.cur = cur;
}
$("cat-back").addEventListener("click", () => go(catView?.from === "history" ? "history" : "home", catView?.from === "history" ? { month: catView.sheet } : {}));
$("cat-hist").addEventListener("click", (e) => {
  const b = e.target.closest("[data-sheet]"); if (!b) return;
  catView = { ...catView, sheet: b.dataset.sheet };
  loadCat();
});
$("cat-tx").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-i]"); if (!li) return;
  const t = catFlat[+li.dataset.i];
  if (t.trip && !t.queued) return go("trips", { trip: t.trip });
  openDetail(t, loadCat.cur.m.categories, loadCat.cur.s.editable, () => { refresh(); loadCat(); });
});
$("cat-hero").addEventListener("click", async (e) => {
  if (e.target.closest("[data-cat-off]")) return toggleExcluded(catView.cat);
  if (!e.target.closest("[data-cat-edit]")) return;
  const sheetName = catView.sheet;
  try {
    const r = await api("/api/categories?sheet=" + encodeURIComponent(sheetName));
    if (!profile.plan && !profile.quiz) { try { profile = { ...(await api("/api/profile")), loaded: true }; } catch {} }
    catManage = r.categories;
    loadCatManage.income = r.income;
    budgetTarget = { label: sheetName, sheet: sheetName };
  } catch (err) { return toast(failMsg(err)); }
  const c = catManage.find((x) => lc(x.category) === lc(catView.cat));
  if (!c) return;
  const name = await editCatFlow(c);
  if (name === null) return go(catView.from);
  if (name) { catView = { ...catView, cat: name }; loadCat(); }
});

// ================= FOGLIO AGGIUNGI / MODIFICA =================

let sheet = { mode: "add", cats: [], editable: true, tx: null, onDone: null, trip: null };
let tripsCache = store.get("trips", []);
let suggestions = [];
let selected = null;        // {category, new}
let manualPick = false;
let catTapped = false;      // categoria toccata a mano: scrivere il nome dopo non la cambia più
let newCatOpen = false;
let suggestSeq = 0;
let dayChoice = "0";

async function openAdd(opts = {}) {
  sheet = { mode: "add", cats: knownCats(), editable: true, tx: null, onDone: opts.onDone || null, trip: null };
  newCatOpen = false;
  $("sheet-title").textContent = "Nuova spesa";
  $("sheet-delete").hidden = true;
  $("amount").value = ""; $("desc").value = ""; $("note").value = "";
  $("more-opts").open = false;
  suggestions = []; selected = null; manualPick = false; catTapped = false; $("hint").textContent = "";
  setDay("0", today());
  setDayEnabled(true);
  setSplit(1);
  setRep(null);
  renderWhere();
  setWhere(opts.trip || null);
  showSheet();
  $("amount").focus();  // subito, dentro il tocco: così su iPhone si apre la tastiera numerica
}

/** Pillole "Spesa normale / ✈ viaggio": i viaggi più recenti per primi. */
function renderWhere() {
  const names = tripsCache.map((t) => t.name).slice(0, 6);
  $("where").hidden = sheet.mode === "edit";
  $("where-pills").innerHTML = `<button type="button" data-where="">📅 Spesa del mese</button>` +
    names.map((n) => `<button type="button" data-where="${esc(n)}">✈️ ${esc(n)}</button>`).join("") +
    `<button type="button" class="add-month" data-new-trip>✈️ Nuovo viaggio…</button>`;
}

/** Dalla schermata ＋: crea un viaggio al volo e ci mette la spesa. */
/** Finestra col nome del viaggio: nuovo (vuota) o cambio nome (col nome di adesso). */
async function askTripName(current = "") {
  const dlg = $("ntdlg");
  $("nt-title").textContent = current ? "Cambia nome" : "Nuovo viaggio";
  $("nt-hint").textContent = current ? "Cambia anche nel file Excel e nelle righe ✈️ dei mesi."
    : "Lo creo con le categorie di sempre (trasporto, alloggio, cibo…): il budget lo metti dopo, in Viaggi.";
  $("nt-ok").textContent = current ? "Salva" : "Crea";
  $("nt-name").value = current;
  dlg.returnValue = "";
  dlg.showModal();
  $("nt-name").focus();
  await new Promise((r) => (dlg.onclose = r));
  const name = $("nt-name").value.trim();
  return dlg.returnValue === "ok" && name && name !== current ? name : null;
}

async function newTripFromSheet() {
  const name = await askTripName();
  if (!name) return;
  try {
    const r = await api("/api/trips", { method: "POST", body: { name, copy_from: null } });
    const made = r?.name || name;
    await loadTripsCache();
    if (!tripsCache.some((t) => t.name === made)) tripsCache.unshift({ name: made, categories: [] });
    renderWhere();
    setWhere(made);
    toast(`✓ Viaggio ${made} creato`);
  } catch (err) { toast(failMsg(err)); }
}

function setWhere(trip) {
  sheet.trip = trip;
  document.querySelectorAll("#where-pills button[data-where]").forEach((b) => b.classList.toggle("on", (b.dataset.where || null) === trip));
  const t = trip && tripsCache.find((x) => x.name === trip);
  sheet.cats = t ? t.categories.filter((c) => !c.virtual).map((c) => c.category) : knownCats();
  $("sheet-title").textContent = sheet.mode === "edit" ? "Modifica spesa" : trip ? `${LANG === "en" ? "Expense" : "Spesa"} · ${trip}` : "Nuova spesa";
  $("split-box").hidden = sheet.mode === "edit" || !!trip;
  $("repeat-box").hidden = sheet.mode === "edit" || !!trip;
  syncMoreOpts();
  $("frequent").hidden = !!trip || sheet.mode === "edit" || !!$("desc").value.trim() || !quickItems.length;
  if (!manualPick || (selected && !sheet.cats.some((c) => c.toLowerCase() === selected.category.toLowerCase()))) {
    selected = null; manualPick = false; catTapped = false;
  }
  suggestions = [];
  renderCats();
}

$("where-pills").addEventListener("click", (e) => {
  if (e.target.closest("[data-new-trip]")) return newTripFromSheet();
  const b = e.target.closest("button[data-where]"); if (!b) return;
  setWhere(b.dataset.where || null);
  if ($("desc").value.trim()) fetchSuggest($("desc").value.trim(), false);  // anche nei viaggi, tra le loro categorie
});

/** Opzioni usate di rado (rate, ripetizione, nota) chiuse sotto "Altre opzioni"; il titolo dice cosa c'è dentro. */
function syncMoreOpts() {
  const full = !$("split-box").hidden;
  $("more-sum").textContent = full ? "Altre opzioni: dividi su più mesi, si ripete, nota" : "Aggiungi una nota";
  const split = document.querySelector("#split-pills button.on")?.dataset.n;
  const rep = document.querySelector("#rep-pills button.on")?.dataset.rep;
  if (full && ((split && split !== "1") || rep)) $("more-opts").open = true;
}

function openEdit(t, cats, editable, onDone, trip = null) {
  sheet = { mode: "edit", cats, editable, tx: t, onDone, trip };
  newCatOpen = false;
  $("sheet-title").textContent = "Modifica spesa";
  $("sheet-delete").hidden = false;
  $("amount").value = amountIn(t.amount);
  $("desc").value = t.description;
  $("note").value = t.note || "";
  suggestions = []; manualPick = true; $("hint").textContent = "";
  const canon = cats.find((c) => c.toLowerCase() === (t.category || "").toLowerCase());
  selected = { category: canon || t.category, new: false };
  if (!canon && t.category) sheet.cats = [t.category, ...cats];
  $("frequent").hidden = true;
  setDay(t.date === today() ? "0" : t.date === yesterday() ? "1" : "other", t.date);
  setDayEnabled(editable);
  $("where").hidden = true;
  $("split-box").hidden = true;
  $("repeat-box").hidden = true;
  $("more-opts").open = !!t.note;
  syncMoreOpts();
  renderCats();
  showSheet();
}

// ---------- scheda della spesa: tocco su una spesa → descrizione, importo, note; Modifica a sinistra, Elimina a destra ----------
let txCtx = null;
function openDetail(t, cats, editable, onDone, trip = null) {
  if (t.orig) t = { ...t.orig, queued: true, trip: trip ? undefined : t.orig.trip };  // rata di una spesa in coda: apro la spesa intera
  txCtx = { t, cats, editable, onDone, trip, skipSave: false };
  $("tx-emoji").textContent = emoji(t.category);
  $("tx-emoji").classList.add("cat"); $("tx-emoji").style.setProperty("--c", catColor(t.category));
  $("tx-desc").textContent = t.description;
  $("tx-amount").textContent = eur(t.amount);
  const where = trip || t.trip;
  $("tx-meta").textContent = [t.category || "—", fmtDay(t.date), where ? "✈️ " + where : "", t.queued ? "in attesa del Mac" : ""].filter(Boolean).join(" · ");
  $("tx-note").value = t.note || "";
  $("txdlg").showModal();
  $("tx-note").blur();  // niente tastiera finché non tocchi le note
}
async function saveNote(c) {
  const note = $("tx-note").value.trim() || null;
  const t = c.t;
  if ((t.note || null) === note) return;
  if (t.queued) setQueue(queue().map((e) => (e.id === t.id ? { ...e, note } : e)));
  else {
    if (!t.category) return toast("Scegli prima la categoria con Modifica");
    const expect = { description: t.description, amount: t.amount };
    const base = { date: t.date, description: t.description, amount: t.amount, category: t.category, note };
    try {
      const prev = { category: t.category, date: t.date };
      if (c.trip) await api("/api/trips/edit", { method: "POST", body: { ...base, trip: c.trip, row: t.row, expect, prev } });
      else await api("/api/expenses/edit", { method: "POST", body: { ...base, sheet: t.sheet, row: t.row, date: null, expect, prev } });
    } catch (err) { return toast(failMsg(err)); }
  }
  t.note = note;
  toast(note ? "✓ Note salvate" : "Note tolte");
  c.onDone?.();
}
$("txdlg").addEventListener("close", () => { const c = txCtx; txCtx = null; if (c && !c.skipSave) saveNote(c); });
$("tx-close").addEventListener("click", () => $("txdlg").close());
$("txdlg").addEventListener("click", (e) => {  // tocco fuori dalla scheda = chiudi
  if (e.target !== $("txdlg")) return;
  const r = $("txdlg").getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) $("txdlg").close();
});
$("tx-edit").addEventListener("click", () => {
  const c = txCtx; if (!c) return;
  c.skipSave = true;
  const note = $("tx-note").value.trim() || null;  // le note appena scritte passano nella modifica
  $("txdlg").close();
  openEdit({ ...c.t, note }, c.cats, c.editable, c.onDone, c.trip);
});
// "Sposta…": una spesa del mese va in un viaggio, una del viaggio torna fra le spese del mese (o in un altro viaggio)
$("tx-move").addEventListener("click", async () => {
  const c = txCtx; if (!c) return;
  const t = c.t, fromTrip = c.trip || (t.queued ? t.trip : null);
  if (!t.queued && !online) return toast("Per spostare una spesa serve il Mac acceso");
  c.skipSave = true;
  $("txdlg").close();
  await saveNote(c);  // le note appena scritte non si perdono
  if (!tripsCache.length || tripsCache.some((x) => !x.categories?.length)) await loadTripsCache();
  const monthCats = () => (c.trip ? knownCats() : c.cats);
  const tripCats = (name) => (tripsCache.find((x) => x.name === name)?.categories || []).map((x) => x.category);
  const month = MONTHS[new Date((t.date || today()) + "T12:00").getMonth()];
  const places = [...(fromTrip ? [["", `📅 Spese di ${month}`]] : []),
    ...tripsCache.filter((x) => x.name !== fromTrip).map((x) => [x.name, `✈️ ${x.name}`])];
  if (!places.length) return toast("Non hai viaggi: creane uno in Viaggi, poi potrai spostarci la spesa");
  $("mv-text").textContent = `${t.description} · ${eur(t.amount)} · ${fmtDay(t.date)}. Data, importo e note restano uguali.`;
  $("mv-where").innerHTML = places.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("");
  const fillCats = () => {
    const to = $("mv-where").value;
    const cats = to ? tripCats(to) : monthCats();
    const same = cats.find((x) => lc(x) === lc(t.category)) || cats.find((x) => lc(x).includes(lc(t.category).slice(0, 4)));
    $("mv-cat").innerHTML = cats.map((x) => `<option ${x === same ? "selected" : ""}>${esc(x)}</option>`).join("");
    $("mv-ok").disabled = !cats.length;
  };
  $("mv-where").onchange = fillCats;
  fillCats();
  const dlg = $("movedlg");
  dlg.returnValue = "";
  dlg.showModal();
  await new Promise((r) => (dlg.onclose = r));
  if (dlg.returnValue !== "ok") return;
  const to = $("mv-where").value || null, category = $("mv-cat").value;
  const label = to ? `✈️ ${to}` : month;
  if (t.queued) {  // ancora sul telefono: cambio direttamente la coda
    setQueue(queue().map((e) => (e.id === t.id ? { ...e, trip: to || undefined, category, split: to ? 1 : e.split } : e)));
    toast(`Spostata in ${label}`);
    return c.onDone?.();
  }
  try {
    const r = await api("/api/expenses/move", { method: "POST", body: { sheet: c.trip ? null : t.sheet, trip: c.trip || null,
      row: t.row, expect: { description: t.description, amount: t.amount }, to_trip: to, category } });
    toast(`Spostata in ${r.where || label}`);
    loadTripsCache();
  } catch (err) { return toast(failMsg(err)); }
  refresh();
  c.onDone?.();
});
$("tx-delete").addEventListener("click", () => {
  const c = txCtx; if (!c) return;
  c.skipSave = true;
  $("txdlg").close();
  deleteTx(c.t, c.trip, c.onDone);
});

let scrollBefore = 0;
function showSheet() {
  scrollBefore = window.scrollY;
  $("sheet").hidden = false;
  $("sheet").scrollTop = 0;
  document.body.classList.add("sheet-open");
}
function closeSheet() {
  try { sessionStorage.removeItem("add-link"); } catch {}  // spesa da Apple Pay salvata o lasciata: non si riapre
  document.activeElement?.blur();
  $("sheet").hidden = true;
  document.body.classList.remove("sheet-open");
  window.scrollTo(0, scrollBefore);
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("sheet").hidden) closeSheet(); });
$("sheet-close").addEventListener("click", closeSheet);
// sul Mac la schermata è una finestra al centro: un clic sullo sfondo scuro la chiude
document.addEventListener("click", (e) => { if (!$("sheet").hidden && e.target === document.body) closeSheet(); });
$("fab").addEventListener("click", () => openAdd(view === "trips" && currentTrip ? { trip: currentTrip, onDone: () => showTrip(currentTrip) } : {}));

// ---------- data ----------

function setDay(choice, date) {
  dayChoice = choice;
  document.querySelectorAll("#day-seg button").forEach((b) => b.classList.toggle("on", b.dataset.day === choice));
  $("date").hidden = choice !== "other";
  $("date").value = date || today();
}
function setDayEnabled(on) {
  document.querySelectorAll("#day-seg button").forEach((b) => (b.disabled = !on));
  $("date").disabled = !on;
}
function chosenDate() {
  return dayChoice === "0" ? today() : dayChoice === "1" ? yesterday() : ($("date").value || today());
}
$("date").addEventListener("change", () => { if (splitCustom) renderSplitCustom(); updateSave(); });
$("day-seg").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-day]"); if (!b || b.disabled) return;
  setDay(b.dataset.day, b.dataset.day === "other" ? ($("date").value || today()) : null);
  if (b.dataset.day === "other") $("date").showPicker?.();
});

// ---------- categorie ----------

function renderCats() {
  const cats = sheet.cats;
  if (!manualPick) {
    const top = suggestions[0];
    selected = top ? { category: top.category, new: !!top.new } : null;
  }
  // in cima le categorie suggerite (anche quelle nuove), poi tutte le altre nell'ordine di sempre
  const lc = (x) => x.toLowerCase();
  const sugg = [];
  suggestions.slice(0, 3).forEach((s, i) => {
    if (!sugg.some((x) => lc(x.category) === lc(s.category))) sugg.push({ ...s, tag: s.new ? "nuova" : i === 0 ? "consigliata" : "" });
  });
  if (selected?.new && !sugg.some((x) => lc(x.category) === lc(selected.category))) sugg.push({ ...selected, tag: "nuova" });
  // in modifica la categoria di partenza sta sempre in cima, così si vede subito
  if (sheet.mode === "edit" && sheet.tx?.category) {
    const orig = cats.find((c) => lc(c) === lc(sheet.tx.category)) || sheet.tx.category;
    if (!sugg.some((x) => lc(x.category) === lc(orig))) sugg.unshift({ category: orig, new: false, tag: "attuale" });
  }
  const rest = cats.filter((c) => !sugg.some((x) => lc(x.category) === lc(c)));

  $("cat-grid").innerHTML =
    (sugg.length ? `<li class="sep">${sheet.mode === "edit" ? "Attuale" : "Suggerite"}</li>` + sugg.map((x) => catItem(x.category, x.new, x.tag)).join("") +
      `<li class="sep">Tutte le categorie</li>` : "") +
    rest.map((c) => catItem(c, false, "")).join("") +
    (newCatOpen
      ? `<li class="new-cat-row"><input id="newcat-name" placeholder="Nome (es. Trasporti)" autocapitalize="sentences">
           <button type="button" class="primary" id="newcat-ok">Usa</button></li>`
      : `<li><button type="button" class="pick other" data-other="1"><span class="emoji">＋</span><span class="name">Nuova categoria…</span></button></li>`);
  updateSave();
}

function catItem(cat, isNew, tag) {
  const on = selected && selected.category.toLowerCase() === cat.toLowerCase();
  return `<li><button type="button" class="pick ${isNew ? "new" : ""} ${on ? "on" : ""}" data-cat="${esc(cat)}" data-new="${isNew ? 1 : 0}">
    ${catIcon(cat)}<span class="name">${esc(cat)}${tag ? `<small class="tag">${tag}</small>` : ""}</span>
    <span class="radio"></span></button></li>`;
}

$("cat-grid").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.other) {
    newCatOpen = true;
    renderCats();
    $("newcat-name").focus();
    return;
  }
  if (b.id === "newcat-ok") {
    const name = $("newcat-name").value.trim();
    if (!name) return $("newcat-name").focus();
    const existing = sheet.cats.find((c) => c.toLowerCase() === name.toLowerCase());
    selected = { category: existing || name.charAt(0).toUpperCase() + name.slice(1), new: !existing };
    newCatOpen = false;
  } else {
    selected = { category: b.dataset.cat, new: b.dataset.new === "1" };
  }
  manualPick = true; catTapped = true;
  renderCats();
});

$("cat-grid").addEventListener("keydown", (e) => {
  if (e.target.id === "newcat-name" && e.key === "Enter") { e.preventDefault(); $("newcat-ok").click(); }
});



// ---------- suggerimenti ----------

let debounce;
$("desc").addEventListener("input", () => {
  $("frequent").hidden = sheet.mode !== "add" || !!$("desc").value.trim() || !quickItems.length;
  if (sheet.mode === "edit") return updateSave();
  if (!catTapped) manualPick = false;
  clearTimeout(debounce);
  const text = $("desc").value.trim();
  if (!text) { suggestions = []; $("hint").textContent = ""; renderCats(); return; }
  debounce = setTimeout(() => fetchSuggest(text, false), 180);
});

async function fetchSuggest(text, ai) {
  const seq = ++suggestSeq;
  try {
    if (ai) $("hint").textContent = "· chiedo a Claude…";
    const r = await api("/api/suggest", { method: "POST", body: { description: text, ai, date: chosenDate(), trip: sheet.trip || null } });
    if (seq !== suggestSeq || $("desc").value.trim() !== text) return;
    setOnline(true);
    suggestions = r.suggestions;
    $("hint").textContent = ai && r.ai_used ? "· suggerita da Claude" : "";
    if (ai && r.ai_used && !catTapped) manualPick = false;
    renderCats();
    const best = suggestions[0]?.score || 0;
    if (!ai && !sheet.trip && best < 0.8 && data?.ai?.available) {
      clearTimeout(fetchSuggest.t);
      fetchSuggest.t = setTimeout(() => { if ($("desc").value.trim() === text && !manualPick) fetchSuggest(text, true); }, 1200);
    }
  } catch (e) {
    if (e.network) setOnline(false);
    if (ai) { $("hint").textContent = ""; return; }
    if (e.network && seq === suggestSeq && !sheet.trip) {  // Mac spento: suggerisco io dal pacchetto salvato nel telefono
      suggestions = localSuggest(text, sheet.cats);
      $("hint").textContent = suggestions.length ? "· suggerita sul telefono" : "";
      renderCats();
    }
  }
}

// ---------- versione: se il Mac ne ha una più nuova di questa copia, butto la copia e ricarico ----------
async function checkVersion() {
  try {
    const r = await fetch("/api/version", { cache: "no-store", signal: AbortSignal.timeout?.(5000) });
    const { version } = await r.json();
    if (!version || !APP_VERSION || version === APP_VERSION) return;
    const flag = "reloaded-for-" + version;
    if (sessionStorage.getItem(flag)) return window.__diag?.(`versione ancora vecchia dopo il ricaricamento: ${APP_VERSION} invece di ${version}`);
    sessionStorage.setItem(flag, "1");
    window.__diag?.(`copia vecchia ${APP_VERSION}, sul Mac ${version}: aggiorno`);
    await resetAppCopy(false);
  } catch {}
}

/** Cancella la copia dell'app (non i dati, la coda o le impostazioni) e ricarica dal Mac. */
async function resetAppCopy(unregister = true) {
  try {
    if (unregister) for (const r of (await navigator.serviceWorker?.getRegistrations?.()) || []) await r.unregister();
    else (await navigator.serviceWorker?.getRegistration?.())?.update?.();
    for (const k of await caches.keys()) if (k.startsWith("spese-")) await caches.delete(k);
  } catch {}
  location.reload();
}

// ---------- scatola nera: quando il Mac risponde, gli mando cosa è successo agli avvii precedenti ----------
async function sendDiag() {
  try {
    const app = JSON.parse(localStorage.getItem("diag-app") || "[]");
    const c = await caches?.open("diag");
    const r = c && await c.match("/__diag");
    const sw = r ? await r.json() : [];
    if (!app.length && !sw.length) return;
    const res = await fetch("/api/diag", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app, sw, ua: navigator.userAgent, standalone: !!navigator.standalone }), signal: AbortSignal.timeout?.(8000) });
    if (res.ok) { localStorage.removeItem("diag-app"); await c?.delete("/__diag"); }
  } catch {}
}

// ---------- suggerimento offline (copia leggera di suggest.py) ----------
const normDesc = (t) => String(t || "").toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^\p{L}\p{N}& ]+/gu, " ").replace(/\s+/g, " ").trim();
async function loadOfflinePack() {
  const last = store.get("pack-time", 0);
  if (Date.now() - last < 12 * 3600e3 && store.get("offline-pack", null)) return;
  try {
    const r = await fetch("/api/offline-pack", { signal: AbortSignal.timeout?.(8000) });
    if (r.ok) { store.set("offline-pack", await r.json()); store.set("pack-time", Date.now()); }
  } catch {}
}

// La copia per il Mac spento si fa solo delle pagine aperte: con il Mac raggiungibile scarico in sottofondo anche
// Storico (ultimi mesi e anno), Budget, Risparmi e viaggi, così a Mac spento si vede tutto (stessi percorsi delle pagine).
async function warmOffline() {
  if (!online || warmOffline.busy || Date.now() - store.get("warm-time", 0) < 10 * 60e3) return;
  warmOffline.busy = true;
  const get = (path) => api(path).catch(() => null);
  try {
    const m = await api("/api/months");
    // anche il mese dopo: se il mese cambia a Mac spento, Home e Storico hanno già la sua copia
    const nextIdx = m.months.findIndex((x) => x.future);
    const keep = m.months.filter((x, i) => !x.future || i === nextIdx).slice(-7);
    for (const x of keep) await get("/api/month?sheet=" + encodeURIComponent(x.sheet));
    await get("/api/year");
    await get("/api/insights");
    await get("/api/profile");
    const idx = m.months.findIndex((x) => x.sheet === m.current);
    const target = m.months.find((x, i) => x.editable && (idx < 0 || i >= idx));
    if (m.months[nextIdx]) await get("/api/categories?sheet=" + encodeURIComponent(m.months[nextIdx].sheet));
    if (target) {
      const q = "?sheet=" + encodeURIComponent(target.sheet);
      await get("/api/budget/proposal?" + new URLSearchParams({ save_rate: 0, sheet: target.sheet }));
      await get("/api/categories" + q);
      await get("/api/subscriptions" + q);
    }
    for (const t of ((await get("/api/trips"))?.trips || []).slice(0, 10)) await get("/api/trip?name=" + encodeURIComponent(t.name));
    if (online) store.set("warm-time", Date.now());
  } catch {} finally { warmOffline.busy = false; }
}
function localSuggest(text, known) {
  const pack = store.get("offline-pack", null);
  const key = normDesc(text);
  if (!pack || !key) return [];
  const scores = {};
  const add = (cat, sc) => { if (cat && sc > (scores[cat] || 0)) scores[cat] = sc; };
  add(pack.learned[key], 1);
  add(pack.history[key], 0.95);
  for (const [d, cat] of Object.entries(pack.history)) {
    if (d.length >= 3 && key.length >= 3 && (key.includes(d) || d.includes(key))) add(cat, 0.7);
  }
  const padded = ` ${key} `;
  for (const [cat, words] of Object.entries(pack.keywords)) {
    for (const w of words) {
      const ww = w.toLowerCase().trim();
      if (padded.includes(` ${ww} `) || (ww.length > 4 && key.includes(ww))) add(cat, (ww.length > 3 ? 0.75 : 0.6) + Math.min(ww.length, 30) / 1000);  // a parità vince la parola più lunga
    }
  }
  const lc = (x) => x.toLowerCase();
  return Object.entries(scores).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([cat, score]) => {
    const canon = known.find((k) => lc(k) === lc(cat));
    return { category: canon || cat, score, new: !canon };
  });
}

// ---------- spese frequenti ----------

let quickItems = [];
async function loadQuick() {
  try { quickItems = (await api("/api/quick")).items; } catch { quickItems = []; }
  $("freq-pills").innerHTML = quickItems.map((q, i) =>
    `<button type="button" data-q="${i}">${emoji(q.category)} ${esc(q.description)}<small>${eur(q.amount)}</small></button>`).join("");
}
$("freq-pills").addEventListener("click", (e) => {
  const b = e.target.closest("[data-q]"); if (!b) return;
  const q = quickItems[+b.dataset.q];
  $("amount").value = amountIn(q.amount);
  $("desc").value = q.description;
  $("frequent").hidden = true;
  selected = { category: q.category, new: !sheet.cats.some((c) => c.toLowerCase() === (q.category || "").toLowerCase()) };
  manualPick = true;
  renderCats();
});

// ---------- salvataggio ----------

function updateSave() {
  const amount = parseAmount($("amount").value);
  const ok = amount > 0 && selected?.category;  // senza nome si usa quello della categoria
  const n = splitActive() ? splitN : 1;
  $("save").disabled = !ok;
  $("save").textContent = sheet.mode === "edit" ? "Salva modifiche" : amount > 0 ? `Salva ${eur(amount)}${n > 1 ? ` in ${n} rate` : repActive() ? " · si ripete" : ""}` : "Salva";
  $("rep-hint").innerHTML = typeof repHint === "function" ? repHint(amount) : "";
  $("split-hint").innerHTML = n > 1 && amount > 0 ? splitText(amount, n) : n > 1 ? esc(`Una rata al mese per ${n} mesi, a partire dalla data scelta. Scrivi l'importo per vedere quanto al mese.`) : "";
}

// ---------- spesa divisa su più mesi ----------

let splitN = 1;
let splitCustom = false;  // "Scegli…": numero di mesi libero o "fino a <mese>"
const SPLIT_MAX = 24;
const splitActive = () => sheet.mode === "add" && !sheet.trip && splitN > 1;
function setSplit(n, custom = false) {
  splitN = Math.max(1, Math.min(SPLIT_MAX, Math.round(n) || 1));
  splitCustom = custom;
  if (splitN > 1 && rep) setRep(null);
  document.querySelectorAll("#split-pills button").forEach((b) =>
    b.classList.toggle("on", custom ? b.dataset.n === "custom" : +b.dataset.n === splitN));
  $("split-custom").hidden = !custom;
  if (custom) renderSplitCustom();
  updateSave();
}
const splitMonth = (k) => { const d = new Date(chosenDate()); return new Date(d.getFullYear(), d.getMonth() + k, 1); };
function renderSplitCustom() {
  $("split-n").value = splitN;
  // "fino a": dal mese dopo quello della spesa fino a 24 mesi
  $("split-until").innerHTML = Array.from({ length: SPLIT_MAX - 1 }, (_, i) => {
    const n = i + 2;
    const label = splitMonth(n - 1).toLocaleDateString(LOCALE, { month: "long", year: "numeric" });
    return `<option value="${n}" ${n === splitN ? "selected" : ""}>${label}</option>`;
  }).join("");
}
/** Anteprima delle rate: quanto al mese e, fino a 6 mesi, la cifra di ogni mese (l'ultima prende i centesimi, come sul Mac). */
function splitText(amount, n) {
  const m = (k) => splitMonth(k).toLocaleDateString(LOCALE, { month: "short", year: splitMonth(0).getFullYear() !== splitMonth(n - 1).getFullYear() ? "2-digit" : undefined });
  const part = Math.round((amount / n) * 100) / 100;
  const last = Math.round((amount - part * (n - 1)) * 100) / 100;
  const months = n <= 6 ? `<span class="split-months">${Array.from({ length: n }, (_, k) =>
    `<span>${esc(m(k))} <b>${eur(k < n - 1 ? part : last)}</b></span>`).join("")}</span>` : "";
  return `<b class="split-big">${eur(part)} al mese</b> per ${n} mesi · da ${esc(m(0))} a ${esc(m(n - 1))}${months}`;
}
$("split-pills").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-n]"); if (!b) return;
  if (b.dataset.n === "custom") setSplit(Math.max(2, splitN), true);
  else setSplit(+b.dataset.n);
});
$("split-minus").addEventListener("click", () => setSplit(Math.max(2, splitN - 1), true));
$("split-plus").addEventListener("click", () => setSplit(splitN + 1, true));
$("split-n").addEventListener("change", () => setSplit(Math.max(2, parseInt($("split-n").value, 10) || 2), true));
$("split-until").addEventListener("change", () => setSplit(+$("split-until").value, true));
$("amount").addEventListener("input", updateSave);

// ---------- pagamento che si ripete (es. 50 € ogni 3 mesi dal 10 gen, fino a… / per N volte) ----------
// Questa spesa è la prima volta; le altre le inserisce il server da sole nel loro giorno (server/recurring.py).

let rep = null;  // {every, unit, days, end, until, count}
const repActive = () => sheet.mode === "add" && !sheet.trip && !!rep;
const UNIT_NAMES = { day: ["giorno", "giorni"], week: ["settimana", "settimane"], month: ["mese", "mesi"], year: ["anno", "anni"] };
const WEEKDAYS = ["lun", "mar", "mer", "gio", "ven", "sab", "dom"];
function addMonthsKeep(d, n) {
  const x = new Date(d.getFullYear(), d.getMonth() + n, 1, 12);
  x.setDate(Math.min(d.getDate(), new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate()));
  return x;
}
/** Date della serie (come `series` in server/recurring.py), al massimo `max`. */
function repSeries(r, startIso, max = 400) {
  const start = new Date(startIso + "T12:00"), out = [];
  const every = Math.max(1, +r.every || 1);
  const until = r.end === "date" && r.until ? r.until : null, count = r.end === "count" ? +r.count || 0 : 0;
  const push = (d) => {
    const iso = isoDay(d);
    if ((count && out.length >= count) || (until && iso > until) || out.length >= max) return false;
    out.push(iso); return true;
  };
  if (r.unit === "week") {
    const days = [...new Set((r.days || []).map(Number))].sort((a, b) => a - b);
    const dd = days.length ? days : [(start.getDay() + 6) % 7];
    for (let k = 0; k < 3000; k++) {
      for (const d of dd) {
        const x = new Date(start.getFullYear(), start.getMonth(), start.getDate() - (start.getDay() + 6) % 7 + k * 7 * every + d, 12);
        if (x >= start && !push(x)) return out;
      }
    }
    return out;
  }
  for (let k = 0; k < 3000; k++) {
    const x = r.unit === "day" ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + every * k, 12)
      : addMonthsKeep(start, (r.unit === "year" ? 12 : 1) * every * k);
    if (!push(x)) return out;
  }
  return out;
}
function repEveryText(r) {
  const n = Math.max(1, +r.every || 1), u = UNIT_NAMES[r.unit] || UNIT_NAMES.month;
  let t = n === 1 ? `ogni ${u[0]}` : `ogni ${n} ${u[1]}`;
  if (r.unit === "week" && (r.days || []).length) t += " · " + [...r.days].sort((a, b) => a - b).map((d) => WEEKDAYS[d]).join(", ");
  return t;
}
const fmtShortDay = (iso) => new Date(iso + "T12:00").toLocaleDateString(LOCALE, { day: "numeric", month: "short", year: iso.slice(0, 4) !== today().slice(0, 4) ? "numeric" : undefined });
function repEndText(r) {
  return r.end === "date" && r.until ? `fino al ${fmtShortDay(r.until)}` : r.end === "count" ? `${r.count} volte in tutto` : "non finisce";
}
function repHint(amount) {
  if (!repActive()) return "";
  const dates = repSeries(rep, chosenDate(), 60);
  const next = dates.slice(1, 4).map(fmtShortDay).join(", ");
  const past = dates.slice(1).filter((d) => d <= today()).length;
  return `<b class="split-big">${esc((amount > 0 ? eur(amount) + " " : "") + repEveryText(rep))}</b>`
    + `<span>${esc(repEndText(rep))}</span>`
    + `<span>${esc(next ? `Poi: ${next}${dates.length > 4 ? "…" : ""}` : "Solo questa volta")}</span>`
    + (past ? `<span>${esc(past === 1 ? "⚠️ 1 data è già passata: la aggiungo subito" : `⚠️ ${past} date sono già passate: le aggiungo subito`)}</span>` : "")
    + ` <button type="button" class="text-btn" id="rep-change">Cambia…</button>`;
}
function setRep(r) {
  rep = r;
  if (r && splitN > 1) setSplit(1);
  const preset = r && r.end === "never" && !(r.days || []).length && document.querySelector(`#rep-pills [data-rep="${r.every}-${r.unit}"]`);
  document.querySelectorAll("#rep-pills button").forEach((b) =>
    b.classList.toggle("on", !r ? b.dataset.rep === "" : preset ? b === preset : b.dataset.rep === "custom"));
  updateSave();
}
$("rep-pills").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-rep]"); if (!b) return;
  const v = b.dataset.rep;
  if (v === "custom") { const r = await editRepeat(rep || { every: 1, unit: "month", days: [], end: "never" }, { start: chosenDate() }); if (r) setRep(r); return; }
  if (!v) return setRep(null);
  const [n, unit] = v.split("-");
  setRep({ every: +n, unit, days: [], end: "never", until: null, count: null });
});
$("rep-hint").addEventListener("click", async (e) => {
  if (!e.target.closest("#rep-change")) return;
  const r = await editRepeat(rep, { start: chosenDate() });
  if (r) setRep(r);
});

/** Finestra "Si ripete" (come il calendario): ogni N giorni/settimane/mesi/anni, giorni della settimana, fine.
 *  Con `opts.rule` serve anche a cambiare un pagamento già salvato (nome, importo, categoria, dal, Ferma). */
function editRepeat(r, opts = {}) {
  return new Promise((resolve) => {
    const dlg = $("rpdlg"), rule = opts.rule || null;
    $("rp-title").textContent = rule ? rule.name : "Si ripete";
    $("rp-rule").hidden = !rule; $("rp-delete").hidden = !rule;
    $("rp-actions").classList.toggle("three", !!rule);
    if (rule) {
      $("rp-name").value = rule.name; $("rp-amount").value = amountIn(rule.amount); $("rp-start").value = rule.start;
      const cats = knownCats(), has = cats.some((c) => c.toLowerCase() === rule.category.toLowerCase());
      $("rp-cat").innerHTML = (has ? cats : [rule.category, ...cats]).map((c) =>
        `<option ${c.toLowerCase() === rule.category.toLowerCase() ? "selected" : ""}>${esc(c)}</option>`).join("");
    }
    const startIso = () => (rule ? $("rp-start").value || rule.start : opts.start);
    let days = [...(r.days || [])];
    $("rp-n").value = r.every || 1;
    $("rp-unit").value = r.unit || "month";
    $("rp-until").value = r.until || isoDay(addMonthsKeep(new Date(startIso() + "T12:00"), 12));
    $("rp-count").value = r.count || 4;
    dlg.querySelector(`input[name=rp-end][value=${r.end || "never"}]`).checked = true;
    const read = () => ({
      every: Math.min(99, Math.max(1, parseInt($("rp-n").value, 10) || 1)), unit: $("rp-unit").value,
      days: $("rp-unit").value === "week" ? [...days].sort((a, b) => a - b) : [],
      end: dlg.querySelector("input[name=rp-end]:checked").value,
      until: $("rp-until").value || null, count: Math.min(999, Math.max(1, parseInt($("rp-count").value, 10) || 1)),
    });
    const paint = () => {
      const x = read();
      [...$("rp-unit").options].forEach((o) => (o.textContent = tr(UNIT_NAMES[o.value][x.every === 1 ? 0 : 1])));
      $("rp-days-box").hidden = x.unit !== "week";
      const def = (new Date(startIso() + "T12:00").getDay() + 6) % 7;
      $("rp-days").querySelectorAll("button").forEach((b) => b.classList.toggle("on", (days.length ? days : [def]).includes(+b.dataset.d)));
      dlg.querySelectorAll(".rp-ends label").forEach((l) => l.classList.toggle("off", !l.querySelector("input[type=radio]").checked));
      const all = repSeries(x, startIso(), 400);
      const from = rule ? all.filter((d) => d > (rule.last || "")) : all;
      const last = x.end !== "never" && all.length ? all[all.length - 1] : null;
      $("rp-preview").textContent = !from.length ? "Non ci sono altre volte: è finito."
        : `${rule ? "Prossime" : "Volte"}: ${from.slice(0, 4).map(fmtShortDay).join(", ")}${from.length > 4 ? "…" : ""}`
          + (last ? ` · ultima ${fmtShortDay(last)}` : "");
    };
    dlg.oninput = dlg.onchange = paint;
    dlg.onfocusin = (e) => {  // tocco sulla data o sul numero di volte = scelgo quella fine
      const l = e.target.closest(".rp-ends label");
      if (l && e.target.type !== "radio") { l.querySelector("input[type=radio]").checked = true; paint(); }
    };
    $("rp-minus").onclick = () => { $("rp-n").value = Math.max(1, (parseInt($("rp-n").value, 10) || 1) - 1); paint(); };
    $("rp-plus").onclick = () => { $("rp-n").value = Math.min(99, (parseInt($("rp-n").value, 10) || 1) + 1); paint(); };
    $("rp-days").onclick = (e) => {
      const b = e.target.closest("button[data-d]"); if (!b) return;
      const d = +b.dataset.d, def = (new Date(startIso() + "T12:00").getDay() + 6) % 7;
      if (!days.length) days = [def];
      days = days.includes(d) ? days.filter((x) => x !== d) : [...days, d];
      paint();
    };
    paint();
    dlg.onclose = () => {
      if (dlg.returnValue === "delete") return resolve({ action: "delete" });
      if (dlg.returnValue !== "ok") return resolve(null);
      const x = read();
      if (x.end !== "date") x.until = null;
      if (x.end !== "count") x.count = null;
      if (x.end === "date" && (!x.until || x.until < startIso())) { toast("L'ultimo giorno deve venire dopo l'inizio"); return resolve(null); }
      if (!rule) return resolve(x);
      const name = $("rp-name").value.trim(), amount = parseAmount($("rp-amount").value);
      if (!name || !(amount > 0)) { toast("Scrivi nome e importo"); return resolve(null); }
      resolve({ action: "save", item: { ...x, id: rule.id, name, amount, category: $("rp-cat").value, start: startIso() } });
    };
    dlg.returnValue = "";
    dlg.showModal();
  });
}

async function send(exp) {
  const r = await api(exp.trip ? "/api/trips/expense" : "/api/expenses", { method: "POST", body: exp });
  setOnline(true);
  return r;
}

async function flushQueue() {
  await flushOps();  // prima le modifiche (es. viaggio creato a Mac spento), poi le spese nuove
  const q = queue();
  if (!q.length) return;
  const left = [];
  for (const e of q) {
    try { await send(e); }
    catch (err) {
      if (err.network) { left.push(e); setOnline(false); }
      else if (err.status) toast(`"${e.description}" non salvata: ${err.message}`);
      else { left.push(e); failMsg(err); }  // errore dell'app: la spesa resta in coda
    }
  }
  setQueue(left);
  const sent = q.length - left.length;
  if (sent) {
    toast(`${sent} ${sent === 1 ? "spesa inviata" : "spese inviate"} al Mac`);
    refresh();
    if (view === "history") loadHistory();  // quello che si vede era la copia di prima
    if (view === "trips" && currentTrip) showTrip(currentTrip);
  }
}

$("form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const amount = parseAmount($("amount").value);
  if (!(amount > 0) || !selected) return;
  const base = { date: chosenDate(), description: $("desc").value.trim() || selected.category, amount, category: selected.category,
    note: $("note").value.trim() || null };

  if (sheet.mode === "edit") {
    const t = sheet.tx;
    if (t.queued) {  // spesa ancora sul telefono (non arrivata al Mac): la cambio direttamente nella coda
      setQueue(queue().map((e) => (e.id === t.id ? { ...e, ...base } : e)));
      toast("Modifica salvata");
      closeSheet();
      return sheet.onDone?.();
    }
    const expect = { description: t.description, amount: t.amount }, prev = { category: t.category, date: t.date };
    try {
      const r = sheet.trip
        ? await api("/api/trips/edit", { method: "POST", body: { ...base, trip: sheet.trip, row: t.row, expect, prev } })
        : await api("/api/expenses/edit", { method: "POST", body: { ...base, sheet: t.sheet, row: t.row,
            date: sheet.editable ? base.date : null, expect, prev } });
      toast(r.moved ? `Spostata in ${r.sheet}` : "Modifica salvata");
      closeSheet();
      sheet.onDone?.();
    } catch (err) { toast(failMsg(err)); }
    return;
  }

  const exp = { id: uid(), ...base };
  if (sheet.trip) exp.trip = sheet.trip;
  else if (splitActive()) exp.split = splitN;
  else if (repActive()) exp.repeat = { ...rep };
  if (selected.new) {
    const budget = await askNewCategory(selected.category, sheet.trip);
    if (budget === null) return;
    exp.new_category_budget = budget;
  }
  $("save").disabled = true;
  try {
    const r = await send(exp);
    toast(r.status === "queued" ? r.reason : r.trip ? `✓ Salvata nel viaggio ${r.trip}` : r.split > 1 ? `✓ Divisa in ${r.split} rate in ${r.category}`
      : exp.repeat ? `✓ Salvata in ${r.category} · si ripete ${repEveryText(exp.repeat)}${r.repeat_added ? ` · aggiunte ${r.repeat_added} date passate` : ""}`
      : `✓ Salvata in ${r.category}${r.created_sheet ? " · nuovo mese creato" : ""}`);
  } catch (err) {
    if (!err.network) { toast(failMsg(err)); updateSave(); return; }
    setQueue([...queue(), exp]);
    setOnline(false);
    toast("Salvata sul telefono: la invio appena il Mac è raggiungibile");
  }
  closeSheet();
  refresh();
  if (view === "history") loadHistory();
  if (view === "trips") currentTrip ? showTrip(currentTrip) : loadTrips();
  else if (exp.trip) loadTripsCache();
});

$("sheet-delete").addEventListener("click", async () => {
  const t = sheet.tx;
  if (!t || !(await askConfirm("Eliminare la spesa?", `${t.description} · ${eur(t.amount)}`))) return;
  if (t.queued) { setQueue(queue().filter((e) => e.id !== t.id)); toast("Spesa eliminata"); closeSheet(); return sheet.onDone?.(); }
  try {
    const expect = { description: t.description, amount: t.amount }, prev = { category: t.category, date: t.date };
    if (sheet.trip) await api("/api/trips/delete-expense", { method: "POST", body: { trip: sheet.trip, row: t.row, expect, prev } });
    else await api("/api/expenses/delete", { method: "POST", body: { sheet: t.sheet, row: t.row, expect, prev } });
    toast("Spesa eliminata");
    closeSheet();
    sheet.onDone?.();
  } catch (err) { toast(failMsg(err)); }
});

function askConfirm(title, text, okLabel = null) {
  return new Promise((resolve) => {
    const dlg = $("confirm");
    $("confirm-title").textContent = title;
    $("confirm-text").textContent = text;
    // di base è una conferma di eliminazione (rossa); con okLabel è una conferma normale
    $("confirm-ok").textContent = okLabel || "Elimina";
    $("confirm-ok").classList.toggle("danger-btn", !okLabel);
    dlg.onclose = () => resolve(dlg.returnValue === "ok");
    dlg.returnValue = "";
    dlg.showModal();
  });
}

function askNewCategory(name, trip = null) {
  return new Promise((resolve) => {
    const dlg = $("newcat");
    $("nc-name").textContent = name;
    $("nc-text").textContent = trip ? `La aggiungo al viaggio ${trip}, anche in Excel.` : "La trovi da questo mese in poi, anche in Excel.";
    $("nc-label").textContent = trip ? "Budget per il viaggio (€)" : "Budget al mese (€)";
    $("nc-budget").value = "0";
    dlg.onclose = () => resolve(dlg.returnValue === "ok" ? (parseAmount($("nc-budget").value) || 0) : null);
    dlg.showModal();
  });
}

// ================= STORICO =================

let histMode = "month";
let monthsInfo = null;
let monthData = null;
let catFilter = null;
// mese scelto nello Storico: vale finché l'app resta aperta; riaprendola si riparte dal mese in corso
let histMonth = null;

/** Il mese scelto al centro della riga di pillole, con i vicini visibili ai lati. */
function centerPill(row) {
  const on = row.querySelector("button.on");
  if (on) row.scrollLeft = Math.max(0, on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2);
}

async function loadHistory(opts = {}) {
  if (opts.category) { catFilter = opts.category; histMode = "month"; }
  if (opts.month) { histMonth = opts.month; histMode = "month"; }
  setHistMode(histMode);
  try {
    monthsInfo = await api("/api/months");
    if (histMode === "year") return loadYear();
    const sheets = monthsInfo.months.map((m) => m.sheet);
    let cur = histMonth;
    if (!sheets.includes(cur)) cur = monthsInfo.current || sheets.at(-1);
    if (opts.category && monthsInfo.current) cur = monthsInfo.current;
    await showMonth(cur, !!opts.category);
    // arrivi da "›" o da un avviso della Home: scendo subito alle spese di quella categoria
    if (opts.category) requestAnimationFrame(() => $("cat-pills").scrollIntoView({ block: "start" }));
  } catch (err) { $("month-list").innerHTML = `<p class="empty">${esc(failMsg(err))}</p>`; }
}

function setHistMode(mode) {
  histMode = mode;
  document.querySelectorAll("#history-seg button").forEach((b) => b.classList.toggle("on", b.dataset.mode === mode));
  const searching = !!searchQ();
  $("hist-month").hidden = searching || mode !== "month";
  $("hist-year").hidden = searching || mode !== "year";
}

// ---------- ricerca: tra tutte le spese, dei mesi e dei viaggi ----------
const searchQ = () => $("hist-search").value.trim();
let searchRows = [];
const foldTxt = (x) => String(x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
// a Mac spento: cerco nelle copie dei mesi e dei viaggi salvate sul telefono
function searchOffline(q) {
  const words = foldTxt(q).split(/\s+/).filter(Boolean);
  const num = parseAmount(q);
  const out = [];
  for (const key of offAll()) {
    const v = store.get(key, null)?.v;
    const list = key.startsWith("api:/api/month?") ? (v?.transactions || []).filter((t) => !t.trip)
      : key.startsWith("api:/api/trip?") ? (v?.transactions || []) : [];
    for (const t of list) {
      const hay = foldTxt(`${t.description} ${t.category} ${t.note || ""} ${t.trip || ""}`);
      if (words.every((w) => hay.includes(w)) || (num && Math.abs(t.amount - num) < 0.005)) out.push(t);
    }
  }
  const seen = new Set();
  const uniq = out.filter((t) => { const k = `${t.sheet || t.trip}|${t.row}`; return !seen.has(k) && seen.add(k); });
  uniq.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  return { results: uniq, count: uniq.length, total: r2(uniq.reduce((a, t) => a + t.amount, 0)), offline: true };
}
async function runSearch() {
  const q = searchQ();
  $("hist-search-x").hidden = !q;
  $("hist-search-res").hidden = !q;
  setHistMode(histMode);
  if (!q) return;
  let r;
  try { r = online ? await api("/api/search?q=" + encodeURIComponent(q), { timeout: 6000 }) : searchOffline(q); }
  catch { r = searchOffline(q); }
  if (q !== searchQ()) return;  // nel frattempo hai scritto altro
  const queued = queue().filter((e) => foldTxt(`${e.description} ${e.category}`).includes(foldTxt(q))).map((e) => ({ ...e, queued: true }));
  searchRows = [...queued, ...r.results].map((t) => ({ ...t, origNote: t.note ?? null, note: [t.trip && !t.sheet ? "✈️ " + t.trip : "", t.note].filter(Boolean).join(" · ") || null }));
  const n = searchRows.length;
  $("search-meta").textContent = n ? `${n} ${n === 1 ? "spesa" : "spese"} · ${eur(searchRows.reduce((a, t) => a + t.amount, 0))}${r.offline ? " · cercate tra i dati salvati sul telefono" : ""}${r.count > r.results.length ? ` · mostro le ultime ${r.results.length}` : ""}`
    : `Nessuna spesa trovata per "${q}".`;
  $("search-list").parentElement.hidden = !n;
  $("search-list").innerHTML = searchRows.map((t, i) => txRow(t, i)).join("");
}
$("hist-search").addEventListener("input", () => { clearTimeout(runSearch.t); runSearch.t = setTimeout(runSearch, 250); });
$("hist-search").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); e.target.blur(); } });
$("hist-search-x").addEventListener("click", () => { $("hist-search").value = ""; runSearch(); });
$("search-list").addEventListener("click", async (e) => {
  const li = e.target.closest("li[data-i]"); if (!li) return;
  const t = searchRows[+li.dataset.i];
  const again = () => runSearch();
  const tripName = !t.sheet && !t.queued ? t.trip : null;
  if (tripName) {
    const cats = (tripsCache.find((x) => x.name === tripName)?.categories || []).map((c) => c.category);
    return openDetail({ ...t, note: t.origNote }, cats, true, again, tripName);
  }
  const m = monthsInfo?.months?.find((x) => x.sheet === t.sheet);
  let cats = knownCats();
  try { cats = (await api("/api/month?sheet=" + encodeURIComponent(t.sheet))).categories; } catch {}
  openDetail({ ...t, note: t.origNote }, cats, m ? m.editable : true, again);
});
$("history-seg").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-mode]"); if (!b) return;
  setHistMode(b.dataset.mode);
  if (b.dataset.mode === "year") loadYear(); else loadHistory();
});

async function showMonth(sheetName, keepFilter) {
  histMonth = sheetName;
  if (!keepFilter) catFilter = null;
  // in ordine di calendario (come nel Budget); i mesi che devono ancora venire sono più chiari
  $("month-pills").innerHTML = monthsInfo.months.map((m) =>
    `<button data-sheet="${esc(m.sheet)}" class="${m.sheet === sheetName ? "on" : ""} ${m.future ? "future" : ""}">${esc(m.sheet)}</button>`).join("")
    + ADD_MONTH_PILL;
  centerPill($("month-pills"));
  monthData = await api("/api/month?sheet=" + encodeURIComponent(sheetName));
  renderMonth();
}

// "＋ Mese" in fondo alle pillole (Storico e Piano): crea il mese dopo l'ultimo, con entrate e budget dell'ultimo
const ADD_MONTH_PILL = `<button type="button" class="add-month" data-add-month>＋ Mese</button>`;
async function addMonth() {
  try {
    const r = await api("/api/months/add", { method: "POST", body: {} });
    toast(`✓ Aggiunto ${r.sheet}: entrate e budget copiati dall'ultimo mese`);
    return r.sheet;
  } catch (err) {
    toast(err.network ? "Per aggiungere un mese serve il Mac acceso" : failMsg(err));
    return null;
  }
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-add-month]"); if (!b || b.disabled) return;
  b.disabled = true;
  const sheetName = await addMonth();
  b.disabled = false;
  if (!sheetName) return;
  if (view === "history") { histMonth = sheetName; loadHistory(); }
  if (view === "budget") { budgetTarget = { label: sheetName, sheet: sheetName }; await loadBudget(); }
});

$("month-pills").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-sheet]"); if (!b) return;
  showMonth(b.dataset.sheet).catch((err) => toast(failMsg(err)));
});

function weekRange(w, sheetName) {
  const tx = monthData.transactions.find((t) => t.date);
  if (!monthData.summary.editable || !tx) return "";
  const d = new Date(tx.date);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const from = 7 * (w - 1) + 1, to = w === 5 ? last : Math.min(7 * w, last);
  const m = d.toLocaleDateString(LOCALE, { month: "short" });
  return ` · ${from}–${to} ${m}`;
}

function renderMonth() {
  const q = queuedIn(monthData.summary.sheet);
  const s0 = withQueued(monthData.summary, q);
  const txs = [...q, ...monthData.transactions];
  const s = { ...s0, ...adjusted(s0) };
  // spese subito in alto; grafico e categorie in una tendina, uguale per tutti i mesi (se la apri resta aperta cambiando mese)
  const current = s.sheet === data?.summary?.sheet;
  const info = monthsInfo?.months?.find((m) => m.sheet === s.sheet);
  const due = current ? dueItems(s0, monthData.due) : [];
  const open = monthOpen;
  $("month-sum").hidden = false;
  $("month-card").hidden = !open;
  $("month-sum").setAttribute("aria-expanded", open);
  $("month-sum").innerHTML = `<span class="donut mini" id="mini-donut"></span><span class="what"><b>Speso ${eur(s.total)}${s.budget > 0 ? ` su ${eurB(s.budget)}` : ""}</b>
    <small>${open ? "Tocca per chiudere" : "Tocca per il grafico e le categorie"}</small></span><i aria-hidden="true">${open ? "▴" : "▾"}</i>`;
  spendDonut("mini-donut", s0, s, { due, mini: true });
  $("month-summary").innerHTML = `<div class="donut" id="month-donut"></div>` + offLine(s0);
  const past = !info?.future && !current;
  spendDonut("month-donut", s0, s, { past, due });

  const shown = s0.categories.filter((c) => c.total > 0 || c.budget > 0).sort((a, b) => b.total - a.total);
  $("month-cats").innerHTML = shown.length ? shown.map((c) => catLine(c, dueOf(due, c.category), past)).join("") : `<li class="empty" style="display:block">Nessuna spesa né budget.</li>`;
  $("cat-months").hidden = !catFilter;
  $("cat-months").textContent = catFilter ? `Vedi ${catFilter} mese per mese →` : "";

  const withSpend = s.cats.filter((c) => c.total > 0).sort((a, b) => b.total - a.total);
  $("cat-pills").innerHTML = `<button data-cat="" class="${!catFilter ? "on" : ""}">Tutte</button>` +
    withSpend.map((c) => `<button data-cat="${esc(c.category)}" class="${catFilter && catFilter.toLowerCase() === c.category.toLowerCase() ? "on" : ""}">
      ${emoji(c.category)} ${esc(c.category)}<small>${eur0(c.total)}</small></button>`).join("");

  const canon = (c) => monthData.categories.find((x) => x.toLowerCase() === String(c || "").toLowerCase()) || c;
  // le categorie che non conti non compaiono: vale anche per l'elenco e i totali delle settimane;
  // se tocchi apposta una categoria tolta, la vedi lo stesso
  const keep = (t) => catFilter ? (t.category || "").toLowerCase() === catFilter.toLowerCase() : !isExcluded(t.category);
  const list = txs.map((t) => ({ ...t, category: canon(t.category) })).filter(keep);
  const byWeek = {};
  list.forEach((t) => (byWeek[t.week || 0] ||= []).push(t));
  const weeks = Object.keys(byWeek).map(Number).sort((a, b) => b - a);
  let idx = 0;
  const flat = [];
  monthFlat = flat;
  $("month-list").innerHTML = weeks.length ? weeks.map((w) => {
    const items = byWeek[w];
    const tot = items.reduce((a, t) => a + t.amount, 0);
    return `<div class="group-head"><span>${w ? "Settimana " + w + weekRange(w) : "Senza data"}</span><span>${eur(tot)}</span></div>
      <div class="card group"><ul class="tx-list">${items.map((t) => { flat.push(t); return txRow(t, idx++); }).join("")}</ul></div>`;
  }).join("") : `<p class="empty">Nessuna spesa${catFilter ? " in questa categoria" : s.cats.length < s0.categories.length ? " nelle categorie che conti" : ""}.</p>`;
  const planned = (monthData.planned || []).filter(keep);
  if (planned.length) {
    $("month-list").insertAdjacentHTML(weeks.length ? "afterbegin" : "beforeend", `<div class="group-head"><span>🔁 Previsti · non ancora nei totali</span><span>${eur(planned.reduce((a, t) => a + t.amount, 0))}</span></div>
      <div class="card group"><ul class="tx-list">${planned.map((t, i) => `<li data-p="${i}" class="planned">${catIcon(t.category)}
        <div class="what"><b>${esc(t.description)}</b><span>${esc(t.category)} · ${fmtDay(t.date)} · ${esc(t.note)}</span></div>
        <span class="amt">${eur(t.amount)}</span></li>`).join("")}</ul></div>`);
  }
  $("month-list").onclick = async (e) => {
    const p = e.target.closest("li[data-p]");
    if (p) {
      try { repData = (await api("/api/recurring")).items || []; } catch {}
      const x = repData.find((r) => r.id === planned[+p.dataset.p].rid);
      return x ? openRule(x) : toast("Per cambiarlo serve il Mac acceso");
    }
    const li = e.target.closest("li[data-i]"); if (!li) return;
    const t = flat[+li.dataset.i];
    if (t.trip) return go("trips", { trip: t.trip });
    openDetail(t, monthData.categories, s.editable, () => showMonth(s.sheet, true));
  };
}

let monthOpen = false;  // Storico: grafico e categorie aperti o chiusi
$("month-sum").addEventListener("click", () => { monthOpen = !monthOpen; renderMonth(); });
$("cat-months").addEventListener("click", () => go("cat", { cat: catFilter, sheet: monthData.summary.sheet, from: "history" }));
$("month-cats").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-cat]"); if (!li) return;
  if (e.target.closest("[data-toggle]")) return toggleExcluded(li.dataset.cat);
  if (!e.target.closest("[data-open]")) return;
  catFilter = li.dataset.cat;
  renderMonth();
  $("cat-pills").scrollIntoView({ behavior: "smooth", block: "start" });
});

$("cat-pills").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-cat]"); if (!b) return;
  catFilter = b.dataset.cat || null;
  renderMonth();
});

async function loadYear() {
  try {
    const y = await api("/api/year");
    loadYear.data = y;
    if (!profile.hidden_months) { try { profile = { ...profile, ...(await api("/api/profile")) }; } catch {} }
    renderYear();
  } catch (err) { $("year-list").innerHTML = `<p class="empty">${esc(failMsg(err))}</p>`; }
}

// Anno = stesso conto di Risparmi: entrate − speso ("ti sono rimasti"), così le due schermate dicono sempre la stessa
// cifra (v59; prima confrontava lo speso col budget e chiamava "Surplus" un altro numero). Nei totali in alto
// contano solo i mesi finiti; quelli nascosti con l'occhio (profile.hidden_months, uguali su tutti i dispositivi)
// restano in elenco più chiari ma non contano. Il budget resta scritto sotto ogni mese, solo come informazione.
function renderYear() {
  if (!loadYear.data) return;
  // spese ancora sul telefono: contano già nello speso del loro mese
  const y = { ...loadYear.data, months: loadYear.data.months.map((m) => {
    const add = r2(queuedIn(m.sheet || m.month).reduce((a, t) => a + t.amount, 0));
    return add ? { ...m, spent: r2(m.spent + add), surplus: r2(m.surplus - add), saved: r2(m.saved - add) } : m;
  }) };
  const hidden = new Set(profile.hidden_months || []);
  const key = (m) => m.sheet || m.month;
  const done = y.months.filter((m) => !m.future && !m.current);
  const counted = done.filter((m) => !hidden.has(key(m)));
  const t = Object.fromEntries(["income", "spent"].map((k) => [k, r2(counted.reduce((a, m) => a + (m[k] || 0), 0))]));
  const left = r2(t.income - t.spent);
  const span = counted.length ? (counted.length === 1 ? counted[0].month : `${counted[0].month}–${counted.at(-1).month}`) : "";
  $("year-stats").innerHTML = `<div><span>Ti sono entrati</span><b>${eur0(t.income)}</b></div>
    <div><span>Hai speso</span><b>${eur0(t.spent)}</b></div>
    <div><span>${left >= 0 ? "Ti sono rimasti" : "Sei in rosso di"}</span><b class="${sign(left)}">${left >= 0 ? "+" : "−"}${eur(Math.abs(left))}</b></div>`;
  const off = done.filter((m) => hidden.has(key(m))).map((m) => m.month);
  $("year-off").hidden = !counted.length && !off.length;
  // con un mese nascosto i totali non sono più quelli di Risparmi: lo dico invece di "come in Risparmi"
  $("year-off").textContent = (span ? `Mesi finiti: ${span}${off.length ? "" : " · come in Risparmi"}` : "Nessun mese finito")
    + (off.length ? ` · senza ${off.join(", ")} (tocca l'occhio per rimetterl${off.length === 1 ? "o" : "i"})` : "");
  const past = y.months.filter((m) => !m.future).reverse();
  const next = y.months.filter((m) => m.future);
  const ordered = [...past, ...(next.length ? [{ heading: "Prossimi mesi" }] : []), ...next];
  $("year-list").innerHTML = ordered.map((m) => {
    if (m.heading) return `<div class="group-head"><span>${m.heading}</span></div>`;
    if (m.future) {
      return `<div class="month-card future" data-sheet="${esc(m.sheet || "")}">
        <div class="top"><b>${esc(m.month)}</b><span class="badge none">da iniziare</span></div>
        <div class="meta">Budget ${m.budget ? eurB(m.budget) : "non ancora impostato"}</div></div>`;
    }
    const now = m.current;
    const isOff = !now && hidden.has(key(m));
    const saved = r2((m.income || 0) - m.spent);
    // la barra: quanto delle entrate hai speso
    const pct = m.income > 0 ? Math.min(100, (m.spent / m.income) * 100) : 100;
    const badge = now ? `<span class="badge none">in corso</span>`
      : m.income > 0 ? `<span class="badge ${sign(saved)}">${saved >= 0 ? "+" : "−"}${eur(Math.abs(saved))}</span>`
      : `<span class="badge none">senza entrate</span>`;
    const eye = now ? "" : `<button type="button" class="eye-btn" data-eye="${esc(key(m))}" aria-pressed="${isOff}"
      aria-label="${isOff ? "Conta di nuovo questo mese nei totali" : "Non contare questo mese nei totali"}">${isOff ? EYE_OFF : EYE_ON}</button>`;
    const line = now ? `Finora: entrati ${eur0(m.income)} · spesi ${eur(m.spent)}`
      : `Entrati ${eur0(m.income)} · spesi ${eur(m.spent)}`;
    // il risparmio del mese è già nel riquadro colorato: qui sotto solo cosa vuol dire il mese in corso o nascosto
    const foot = now ? "Entra nei totali quando il mese finisce" : isOff ? "<b>Non contato nei totali</b>" : "";
    return `<div class="month-card${isOff ? " is-off" : ""}" data-sheet="${esc(m.sheet || "")}">
      <div class="top"><b>${esc(m.month)}</b><span class="top-right">${badge}${eye}</span></div>
      <div class="progress"><i class="${!m.income ? "none" : m.spent > m.income ? "over" : ""}" style="width:${pct}%"></i></div>
      <div class="meta">${line}</div>
      ${foot ? `<div class="meta">${foot}</div>` : ""}
      <div class="meta small">Budget delle categorie ${m.budget ? eurB(m.budget) : "non impostato"}</div>
    </div>`;
  }).join("");
}

const EYE_ON = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>`;
const EYE_OFF = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path d="M3 3l18 18"/></svg>`;

$("year-list").addEventListener("click", (e) => {
  const eye = e.target.closest("button[data-eye]");
  if (eye) {
    const k = eye.dataset.eye;
    const set = new Set(profile.hidden_months || []);
    set.has(k) ? set.delete(k) : set.add(k);
    profile.hidden_months = [...set];
    renderYear();
    api("/api/profile", { method: "PUT", body: { hidden_months: profile.hidden_months } }).catch((err) => toast(failMsg(err)));
    return;
  }
  const c = e.target.closest(".month-card[data-sheet]"); if (!c || !c.dataset.sheet) return;
  loadHistory({ month: c.dataset.sheet });
});

// ---------- Excel ----------

let excelInfo = null;
document.addEventListener("click", async (e) => {
  if (!e.target.closest(".excel-btn")) return;
  try { excelInfo ||= await api("/api/excel"); } catch (err) { return toast(failMsg(err)); }
  if (excelInfo.on_mac) {
    try { await api("/api/excel/open", { method: "POST" }); toast("Apro il file in Excel"); } catch (err) { toast(failMsg(err)); }
  } else {
    toast("Apro Excel: il file è tra i recenti. Le modifiche fatte lì arrivano qui da sole.");
    location.href = "ms-excel:";
  }
});

// ================= BUDGET =================

let budgetMode = "plan";

function setBudgetMode(mode) {
  budgetMode = mode;
  document.querySelectorAll("#budget-seg button").forEach((b) => b.classList.toggle("on", b.dataset.mode === mode));
  $("bud-plan").hidden = mode !== "plan";
  showPlanBar();
  $("bud-cats").hidden = mode !== "cats";
  $("bud-sav").hidden = mode !== "sav";
  $("budget-pills").hidden = mode === "sav";
}

async function loadBudgetView() {
  setBudgetMode(budgetMode);
  if (budgetMode === "sav") return loadSavings();
  await loadBudget();
}

$("budget-seg").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-mode]"); if (!b) return;
  setBudgetMode(b.dataset.mode);
  loadBudgetView();
});

let budgetTarget = null;
let proposalData = null;
let saveRate = 10;          // % delle entrate di base (solo per chi non ha mai scelto: il modello degli amici)
let carryManual = false;    // surplus/deficit scritto a mano: non lo ricalcolo
let saveFixed = null;       // importo scritto a mano (al posto della %)
let useCarry = false;
let propEdits = {};         // cifre cambiate a mano: restano anche se cambi entrate o risparmio
let propExtra = [];         // categorie aggiunte dal piano (es. "Altro"), create al salvataggio
let profile = {};

// Quiz: ogni risposta moltiplica la media storica delle categorie che contengono la parola chiave.
// Il totale resta quello che hai a disposizione: il quiz sposta i soldi tra le categorie variabili.
const QUIZ = [
  { id: "cucina", q: "Quanto cucini a casa?", opts: [
    ["Quasi sempre", { spesa: 1.1, mensa: 0.8, "fast food": 0.7, ristor: 0.7 }], ["A volte", {}],
    ["Raramente", { spesa: 0.85, mensa: 1.2, "fast food": 1.25, ristor: 1.25 }]] },
  { id: "uscite", q: "Quanto esci (bar, serate, svago)?", opts: [
    ["Poco", { svago: 0.75 }], ["Normale", {}], ["Spesso", { svago: 1.3 }]] },
  { id: "acquisti", q: "Hai acquisti grandi in vista (vestiti, tecnologia)?", opts: [
    ["No", { abbigliamento: 0.7, varie: 0.85 }], ["Qualcosa", {}], ["Sì", { abbigliamento: 1.3, varie: 1.2 }]] },
  { id: "viaggi", q: "Hai viaggi in programma?", opts: [
    ["No", { viaggi: 0.3 }], ["Uno piccolo", {}], ["Sì, importanti", { viaggi: 1.6 }]] },
  { id: "obiettivo", q: "Cosa conta di più per te?", opts: [
    ["Risparmiare", {}, 15], ["Equilibrio", {}, 10], ["Stare tranquillo", {}, 5]] },
];

function quizFactor(category) {
  const c = category.toLowerCase();
  let f = 1;
  for (const q of QUIZ) {
    const a = profile.quiz?.[q.id];
    if (a == null) continue;
    for (const [k, m] of Object.entries(q.opts[a][1])) if (c.includes(k)) f *= m;
  }
  return f;
}

function renderQuiz() {
  const answers = profile.quiz || {};
  const n = QUIZ.filter((q) => answers[q.id] != null).length;
  $("quiz-state").textContent = n === QUIZ.length ? "Fatto · la proposta tiene conto delle tue risposte"
    : n ? `${n} di ${QUIZ.length} risposte` : `${QUIZ.length} domande veloci`;
  $("quiz-list").innerHTML = QUIZ.map((q) => `<div class="quiz-q"><p>${esc(q.q)}</p>
    <div class="pills">${q.opts.map((o, i) => `<button type="button" data-q="${q.id}" data-a="${i}" class="${answers[q.id] === i ? "on" : ""}">${esc(o[0])}</button>`).join("")}</div></div>`).join("")
    + (n ? `<button type="button" class="text-btn" id="quiz-reset">Cancella le risposte</button>` : "");
}

$("quiz-list").addEventListener("click", (e) => {
  if (e.target.id === "quiz-reset") { profile.quiz = {}; }
  else {
    const b = e.target.closest("button[data-q]"); if (!b) return;
    profile.quiz = { ...profile.quiz, [b.dataset.q]: +b.dataset.a };
    const q = QUIZ.find((x) => x.id === b.dataset.q);
    if (q.opts[+b.dataset.a][2] != null) { setSave(q.opts[+b.dataset.a][2], null); rememberPlan(); }
  }
  api("/api/profile", { method: "PUT", body: profile }).catch(() => {});
  renderQuiz();
  renderProposal();
});

async function loadBudget() {
  try {
    const m = await api("/api/months");
    // tutti i mesi col modello nuovo: quelli passati restano (più chiari) e si possono ancora guardare e cambiare
    const idx = m.months.findIndex((x) => x.sheet === m.current);
    // nel Piano anche i mesi col modello vecchio (Settembre, Ottobre): si guardano soltanto, per confrontarli
    const opts = m.months.filter((x) => x.editable || (budgetMode === "plan" && !x.future))
      .map((x) => ({ label: x.sheet, sheet: x.sheet, past: idx >= 0 && m.months.indexOf(x) < idx, old: !x.editable, future: !!x.future }));
    // file nuovo: il mese in corso non esiste ancora, lo propongo per primo (si crea al salvataggio)
    if (!m.current && m.this && !opts.some((o) => o.label === m.this.label)) opts.unshift({ label: m.this.label, sheet: null, date: m.this.date });
    if (!m.next.sheet) opts.push({ label: m.next.label, sheet: null, date: m.next.date });
    loadBudget.opts = opts;
    loadBudget.months = m.months;
    if (!budgetTarget || !opts.some((o) => o.label === budgetTarget.label)) budgetTarget = opts.find((o) => !o.past) || opts.at(-1);
    $("budget-pills").innerHTML = opts.map((o, i) =>
      `<button data-i="${i}" class="${o.label === budgetTarget.label ? "on" : ""} ${o.past ? "past" : ""} ${o.future ? "future" : ""}">${esc(o.label)}</button>`).join("")
      + (opts.at(-1)?.sheet ? ADD_MONTH_PILL : "");
    centerPill($("budget-pills"));  // il mese scelto al centro, come nello Storico
    if (budgetMode === "cats") return loadCatManage();
    // se il profilo non arriva tengo quello che ho: prima diventava vuoto e il piano metteva il 10% da solo
    try { profile = { ...(await api("/api/profile")), loaded: true }; } catch {}
    if (profile.quiz?.obiettivo != null && saveFixed == null && !loadBudget.saveSet) setSave(QUIZ[4].opts[profile.quiz.obiettivo][2], null);
    renderQuiz();
    loadBalance();
    if (budgetTarget.old) return showOldPlan();
    await fetchProposal();
  } catch (err) { $("prop-notes").innerHTML = `<li>${esc(failMsg(err))}</li>`; }
}

// ---------- Soldi sul conto (separati dal budget del mese) ----------
// L'utente scrive quanto ha sul conto (profile.balance = {amount, date}); il server toglie le spese registrate dopo.
let balanceData = null;
async function loadBalance() {
  try { balanceData = await api("/api/balance"); } catch { balanceData = null; }
  renderBalance(renderBalance.month, renderBalance.budget);
}

function renderBalance(month, budget) {
  renderBalance.month = month; renderBalance.budget = budget;
  const el = $("plan-balance");
  if (!balanceData) { el.hidden = true; return; }
  el.hidden = false;
  const b = balanceData;
  const bud = `<div><small>Budget di ${esc(month || "questo mese")}</small><b>${eurB(budget || 0)}</b></div>`;
  if (b.amount == null) {
    el.className = "card bal-card";
    el.innerHTML = `<div><small>🏦 Soldi sul conto</small><b class="hint">＋ Aggiungi</b></div>${bud}
      <p class="bal-note">Il conto è tutto quello che hai; il budget è quanto decidi di spendere nel mese. Tocca per scrivere quanto hai.</p>`;
    return;
  }
  el.className = "card bal-card";
  const since = b.spent_since ? ` · da allora spese per ${eur(b.spent_since)}` : "";
  el.innerHTML = `<div><small>🏦 Soldi sul conto</small><b class="${b.estimate < 0 ? "neg" : ""}">${eur0(b.estimate)}</b></div>${bud}
    <p class="bal-note">Aggiornato: ${esc(fmtDay(b.date))} · ${eur0(b.amount)}${since}. Le entrate nuove non le vedo: tocca per aggiornare.</p>`;
}

$("plan-balance").addEventListener("click", async () => {
  const dlg = $("baldlg");
  $("bal-value").value = balanceData?.estimate != null ? numIn(balanceData.estimate) : "";
  $("bal-clear").hidden = balanceData?.amount == null;
  $("bal-clear").onclick = () => dlg.close("clear");
  dlg.returnValue = "";
  dlg.showModal();
  await new Promise((r) => (dlg.onclose = r));
  let balance;
  if (dlg.returnValue === "clear") balance = null;
  else if (dlg.returnValue === "ok") {
    const v = parseAmount($("bal-value").value);
    if (v == null || isNaN(v)) return toast("Scrivi un importo");
    balance = { amount: v, date: today() };
  } else return;
  profile.balance = balance;
  balanceData = balance ? { ...balance, spent_since: 0, estimate: balance.amount } : { amount: null };
  renderBalance(renderBalance.month, renderBalance.budget);
  try { await api("/api/profile", { method: "PUT", body: { balance } }); loadBalance(); } catch (err) { toast(failMsg(err)); }
});

$("budget-pills").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-i]"); if (!b) return;
  savePlan();  // le cifre appena scritte vanno nel mese di prima, non in quello nuovo
  budgetTarget = loadBudget.opts[+b.dataset.i];
  document.querySelectorAll("#budget-pills button").forEach((x) => x.classList.toggle("on", x === b));
  budgetMode === "cats" ? loadCatManage() : budgetTarget.old ? showOldPlan() : fetchProposal();
});

// Mesi col modello vecchio (Settembre, Ottobre): niente piano da cambiare, ma si vede come avevi diviso il budget,
// quanto hai speso in ogni categoria e quanto metti adesso, per confrontare.
async function showOldPlan() {
  const target = budgetTarget;
  proposalData = null;
  showPlanBar();
  $("plan-main").hidden = true;
  $("plan-old").hidden = false;
  $("plan-old").innerHTML = `<div class="card"><p class="hint">Caricamento…</p></div>`;
  let m, now = null;
  try { m = await api("/api/month?sheet=" + encodeURIComponent(target.sheet)); }
  catch (err) { $("plan-old").innerHTML = `<div class="card"><p class="empty">${esc(failMsg(err))}</p></div>`; return; }
  const cur = loadBudget.opts.find((o) => !o.past && !o.old && o.sheet);
  if (cur) try { now = await api("/api/categories?sheet=" + encodeURIComponent(cur.sheet)); } catch {}
  if (target !== budgetTarget) return;  // nel frattempo hai scelto un altro mese
  const s = m.summary, month = s.sheet;
  const inc = s.income?.total || 0, diff = r2(s.budget - s.total), saved = r2(inc - s.total);
  const nowOf = (cat) => now?.categories.find((c) => lc(c.category) === lc(cat));
  const rows = s.categories.filter((c) => c.budget > 0 || c.total > 0).sort((a, b) => b.budget - a.budget || b.total - a.total);
  const row = (c) => {
    const pct = c.budget > 0 ? Math.min(100, (c.total / c.budget) * 100) : (c.total > 0 ? 100 : 0);
    const over = c.total - c.budget > 0.005;
    const share = s.budget > 0 && c.budget > 0 ? Math.round((c.budget / s.budget) * 100) : 0;
    const n = nowOf(c.category);
    const parts = [c.budget > 0 ? (over ? `sforato di ${eur(c.total - c.budget)}` : `avanzati ${eur(c.budget - c.total)}`) : "nessun budget",
      share ? `${share}% del budget` : "", n && cur ? `a ${cur.label} ${n.budget ? eurB(n.budget) : "—"}` : ""].filter(Boolean);
    return `<li>${catIcon(c.category)}
      <div><div class="line"><span>${esc(c.category)}</span><span>${eur(c.total)}${c.budget ? " / " + eurB(c.budget) : ""}</span></div>
      <div class="bar"><i class="${over ? "over" : !c.budget ? "none" : ""}" style="width:${pct}%"></i></div>
      <div class="left ${over ? "neg" : ""}">${parts.join(" · ")}</div></div></li>`;
  };
  $("plan-old").innerHTML = `<div class="col"><div class="card ladder hero">
      <p class="big-label">A ${esc(month)} potevi spendere</p>
      <div class="big-num">${eurB(inc || s.budget)}</div>
      <ul class="ladder-rows">
        <li><span>Diviso nelle categorie</span><b>${eurB(s.budget)}</b></li>
        <li><span>Speso</span><b>${eur(s.total)}</b></li>
        <li class="total"><span>${diff >= 0 ? "Avanzati dal budget" : "Sforato il budget di"}</span><b class="${sign(diff)}">${eur(Math.abs(diff))}</b></li>
      </ul>
      ${inc && Math.abs(saved - diff) > 0.005 ? `<p class="hint">${saved >= 0 ? `Hai messo da parte ${eur(saved)} delle entrate.` : `Hai speso ${eur(-saved)} più delle entrate.`}</p>` : ""}
      <p class="hint">${esc(month)} usa il modello vecchio del file: qui si può solo guardare.</p>
    </div></div>
    <div class="col"><div class="card">
      <h2>Come avevi diviso il budget</h2>
      <p class="sub">Per ogni categoria: speso su budget, che parte del budget era${cur ? ` e quanto ci metti a ${esc(cur.label)}` : ""}.</p>
      <ul class="cat-list">${rows.map(row).join("") || `<li class="empty" style="display:block">Nessun budget in questo mese.</li>`}</ul>
    </div></div>`;
}

function setSave(rate, fixed) {
  saveRate = rate; saveFixed = fixed;
  document.querySelectorAll("#save-pills button").forEach((x) => x.classList.toggle("on", fixed == null && +x.dataset.rate === rate));
}
const saveEuro = () => saveFixed != null ? saveFixed : Math.round(typedBase() * saveRate / 100);

// Scelte del piano per ogni mese (quanto mettere da parte, se contare il surplus/deficit e quanto): nel profilo sul Mac,
// salvate appena le cambi, così rientrando nell'app (o da un altro dispositivo) restano.
function rememberPlan() {
  if (!budgetTarget) return;
  profile.plan = { ...profile.plan, [budgetTarget.label]: { rate: saveRate, fixed: saveFixed, carry: useCarry, riporto: typedCarry(), manual: carryManual } };
  profile.plan_rate = saveRate;  // per i mesi mai toccati
  clearTimeout(rememberPlan.t);
  rememberPlan.t = setTimeout(() => api("/api/profile", { method: "PUT", body: { plan: profile.plan, plan_rate: profile.plan_rate } }).catch(() => {}), 600);
}

$("save-pills").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-rate]"); if (!b) return;
  loadBudget.saveSet = true;
  setSave(+b.dataset.rate, null);
  renderProposal();
  rememberPlan();
});
$("save-amount").addEventListener("input", () => {
  loadBudget.saveSet = true;
  const v = parseAmount($("save-amount").value);
  setSave(saveRate, Number.isFinite(v) ? Math.max(0, v) : null);
  renderProposal(true);
  rememberPlan();
});

$("carry-seg").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-use]"); if (!b) return;
  setCarry(b.dataset.use === "1");
  renderProposal();
  rememberPlan();
  scheduleSave();
});

function setCarry(on) {
  useCarry = on;
  document.querySelectorAll("#carry-seg button").forEach((x) => x.classList.toggle("on", (x.dataset.use === "1") === on));
}

async function fetchProposal() {
  const q = new URLSearchParams({ save_rate: 0 });
  if (budgetTarget.sheet) q.set("sheet", budgetTarget.sheet); else q.set("date", budgetTarget.date);
  try { proposalData = await api("/api/budget/proposal?" + q); }
  catch (err) { $("prop-notes").innerHTML = `<li>${esc(failMsg(err))}</li>`; return; }
  const p = proposalData;
  $("plan-main").hidden = false;
  $("plan-old").hidden = true;
  propEdits = {}; propExtra = []; planOverIgnored = false;
  // entrate a lista (modello vuoto): voci libere; nel file con borsa/personale/famiglia restano i campi fissi
  incItems = Array.isArray(p.income.items) ? p.income.items.map((i) => ({ ...i })) : null;
  $("inc-fixed").hidden = !!incItems;
  $("inc-free").hidden = !incItems;
  if (incItems) renderIncome();
  $("inc-borsa").value = numIn(p.income.borsa);
  $("inc-personale").value = numIn(p.income.personale);
  $("inc-famiglia").value = numIn(p.income.famiglia);
  $("inc-altro").value = numIn(p.income.altro);
  // surplus/deficit: da solo è il risultato di tutti i mesi conclusi (entrate − speso, sul totale) e si aggiorna;
  // resta fisso solo nei mesi passati o se l'hai scritto tu a mano
  const saved = profile.plan?.[budgetTarget.label];
  carryManual = !!saved?.manual;
  const fixedCarry = budgetTarget.past || carryManual;
  const carry = !fixedCarry ? p.carry : p.carry_included ? p.income.riporto : (saved?.riporto ?? p.carry);
  $("inc-riporto").value = carry ? numIn(carry) : "";
  setCarry(saved ? !!saved.carry : !!p.carry_included);
  // scelte ricordate per questo mese; per un mese mai toccato vale l'ultima percentuale scelta (niente se non la sai)
  if (saved) setSave(saved.rate ?? 0, saved.fixed ?? null);
  else setSave(profile.plan_rate ?? (profile.loaded ? saveRate : 0), null);
  const month = budgetTarget.label;
  $("step1-title").textContent = `Quanto ti entra a ${month}?`;
  $("prop-copy").textContent = `📋 Copia il budget di ${month} nei mesi dopo`;
  planSaved = "saved";
  setBudgetMode(budgetMode);
  renderProposal();
  // il file ha ancora il riporto vecchio (es. calcolato prima sul mese scorso): lo aggiorno
  if (!fixedCarry && useCarry && Math.abs((p.carry_included ? p.income.riporto : 0) - p.carry) > 0.005) {
    planSaved = "saving"; rememberPlan(); scheduleSave(); updatePropTotal();
  }
}

const typedBase = () => incItems ? incItems.reduce((a, i) => a + (i.amount || 0), 0)
  : ["borsa", "personale", "famiglia", "altro"].reduce((a, k) => a + (parseAmount($("inc-" + k).value) || 0), 0);

let incItems = null;  // [{ name, amount }] quando le entrate sono a lista
function renderIncome() {
  $("inc-list").innerHTML = incItems.map((it, i) => `<li data-i="${i}" class="field"><span>💶 ${esc(it.name)}</span>
    <input data-inc="${i}" inputmode="decimal" placeholder="0" value="${numIn(it.amount)}" aria-label="${esc(it.name)}"></li>`).join("");
  $("inc-empty").hidden = incItems.length > 0;
  $("inc-tip").hidden = !incItems.length;
}
$("inc-list").addEventListener("input", (e) => {
  const inp = e.target.closest("input[data-inc]"); if (!inp) return;
  incItems[+inp.dataset.inc].amount = parseAmount(inp.value) || 0;
  renderProposal();
  scheduleSave();
});
$("inc-add").addEventListener("click", async () => {
  const res = await askNumber("Nuova entrata", "Scrivi il nome e quanto ti entra al mese.", 0, true);
  if (!res?.name) return;
  if (incItems.some((i) => i.name.toLowerCase() === res.name.toLowerCase())) return toast(`${res.name} c'è già`);
  if (incItems.length >= 10) return toast("Puoi avere al massimo 10 entrate");
  incItems.push({ name: res.name, amount: res.value });
  renderIncome(); renderProposal(); scheduleSave();
});
function removeIncome(it) {
  incItems = incItems.filter((x) => x !== it);
  renderIncome(); renderProposal(); scheduleSave();
  toast(`${it.name} tolta`);
}
enableSwipe($("inc-list"), (li) => incItems?.[+li.dataset.i], removeIncome);
// sul Mac (niente scorrimento col mouse): un clic sul nome chiede se toglierla
$("inc-list").addEventListener("click", async (e) => {
  const li = e.target.closest("li[data-i]"); if (!li || e.target.closest("input")) return;
  const it = incItems?.[+li.dataset.i]; if (!it) return;
  if (await askConfirm(`Togliere ${it.name}?`, "Sparisce dalle entrate di questo mese.")) removeIncome(it);
});
const typedCarry = () => parseAmount($("inc-riporto").value) || 0;
const allRows = () => [...proposalData.rows, ...propExtra];

/** Cifre proposte per ogni riga, in base allo storico, al quiz e a quanto puoi spendere (non a quello che hai scritto). */
function proposedValues() {
  const p = proposalData;
  const target = typedBase() - saveEuro() + (useCarry ? typedCarry() : 0);
  const rows = allRows();
  const fixed = rows.filter((r) => r.kind !== "variabile").reduce((a, r) => a + (r.kind === "nuova" ? (propEdits[r.category] ?? 0) : r.proposal), 0);
  const free = rows.filter((r) => r.kind === "variabile");
  const raw = (r) => (r.raw || 0) * quizFactor(r.category);
  const rawSum = free.reduce((a, r) => a + raw(r), 0);
  const k = rawSum ? Math.max(0, target - fixed) / rawSum : 0;
  const plainK = p.rows.filter((r) => r.kind === "variabile").reduce((a, r) => a + (r.raw || 0), 0);
  const vals = rows.map((r) => r.kind === "variabile" ? Math.max(0, Math.round((raw(r) * k) / 5) * 5) : r.kind === "nuova" ? (propEdits[r.category] ?? 0) : r.proposal);
  // l'arrotondamento a 5 € lascia qualche euro in più o in meno: va nella variabile più grande
  const freeIdx = rows.map((r, i) => i).filter((i) => rows[i].kind === "variabile");
  if (freeIdx.length && k > 0) {
    const big = freeIdx.reduce((a, i) => (vals[i] > vals[a] ? i : a), freeIdx[0]);
    vals[big] = Math.max(0, Math.round(vals[big] + target - vals.reduce((a, v) => a + v, 0)));
  }
  return { vals, k, rawSum, plainK };
}
/** Il tuo budget per ogni riga: quello scritto ora, altrimenti quello salvato nel file. */
const yourValues = () => allRows().map((r) => propEdits[r.category] ?? (r.kind === "nuova" ? 0 : r.current || 0));

function renderProposal(keepSaveInput = false) {
  const p = proposalData;
  if (!p) return;
  const base = typedBase();
  const carry = typedCarry();

  // riga surplus/deficit
  $("carry-label").textContent = carry < 0 ? "Deficit mesi scorsi" : "Surplus mesi scorsi";
  $("carry-yes").textContent = carry < 0 ? "Sottrai" : "Aggiungi";
  $("carry-hint").textContent = !carry ? "Nessun surplus o deficit dai mesi conclusi."
    : (carry < 0 ? `Sommando tutti i mesi finiti hai speso ${eur(-carry)} più di quanto ti è entrato. Sottrai: questo mese puoi spendere ${eur(-carry)} in meno, così li recuperi. Ignora: non cambia niente.`
    : `Sommando tutti i mesi finiti ti sono avanzati ${eur(carry)} (entrate meno spese). Aggiungi: questo mese puoi spenderli. Ignora: restano da parte.`)
    + (carryManual ? " È la cifra che hai scritto tu." : " Si aggiorna da solo; se scrivi un'altra cifra resta la tua.");

  const save = saveEuro();
  if (!keepSaveInput) $("save-amount").value = saveFixed != null ? numIn(saveFixed) : numIn(Math.round(save));
  $("save-line").innerHTML = base > 0
    ? `<span>Metti da parte</span><b>${eur0(save)} al mese</b><small>${Math.round((save / base) * 100)}% delle entrate · in un anno ${eur0(save * 12)}</small>`
    : `<small>Inserisci prima le entrate al passo 1.</small>`;

  const { vals, k, rawSum } = proposedValues();
  const rows = allRows();
  const avgTot = p.avg_total;
  const spendable = base - save + (useCarry ? carry : 0);
  const notes = [];
  if (!p.history_used.length) notes.push("Non ci sono ancora mesi conclusi: parto dai budget attuali.");
  // una nota sola: quanto spendi di solito rispetto a quello che hai, e di quanto scendono i consigliati
  const cut = rawSum && k < 0.85 ? Math.round((1 - k) * 100) : 0;
  if (avgTot > spendable && spendable > 0) notes.push(`Di solito spendi ${eur0(avgTot)} al mese, ${eur0(avgTot - spendable)} più di quanto hai a disposizione` + (cut ? `: per questo i consigliati delle spese variabili sono più bassi del ${cut}%.` : "."));
  else if (cut) notes.push(`Per starci dentro, le spese variabili consigliate sono più basse del ${cut}% rispetto al solito.`);
  $("prop-notes").innerHTML = notes.map((n) => `<li>${esc(n)}</li>`).join("");

  // due colonne: la cifra proposta (riferimento) e il tuo budget (si scrive qui e si salva da solo)
  const yours = yourValues();
  $("prop-use").hidden = !rows.length;
  // una riga per categoria: nome, sotto la cifra consigliata (tocca per usarla) o com'è di solito, a destra il tuo budget
  $("prop-list").innerHTML = rows.map((r, i) => {
    const hintTxt = r.kind === "nuova" ? "nuova · si crea quando si salva" : r.kind === "fissa" ? "spesa fissa"
      : r.avg ? `di solito ${eur0(r.avg)}` : "nessuno storico";
    const tuned = r.kind === "variabile" && quizFactor(r.category) !== 1 ? " · 🎯" : "";
    return `<li>${catIcon(r.category)}
      <div class="what"><b>${esc(r.category).replace(/\//g, "/<wbr>")}</b><span data-prop="${i}" data-base="${esc(hintTxt + (r.months_over >= 2 ? " · spesso sforata" : "") + tuned)}"></span></div>
      <input data-i="${i}" inputmode="decimal" value="${numIn(yours[i])}" aria-label="Budget ${esc(r.category)}"></li>`;
  }).join("");
  $("prop-add-new").hidden = rows.length >= 15;
  updatePropTotal();
}

function typedBudgets() {
  return [...document.querySelectorAll("#prop-list input")].map((inp) => parseAmount(inp.value) || 0);
}

function updatePropTotal() {
  const base = typedBase(), carry = useCarry ? typedCarry() : 0, save = saveEuro();
  const spendable = base - save + carry;
  const typed = typedBudgets();
  const assigned = typed.reduce((a, b) => a + b, 0);
  const left = spendable - assigned;
  const { vals } = proposedValues();
  const proposed = vals.reduce((a, b) => a + b, 0);
  // sotto ogni categoria: se il tuo budget è diverso dal consiglio, "consigliato X" (tocca per usarlo)
  vals.forEach((v, i) => {
    const el = document.querySelector(`[data-prop="${i}"]`); if (!el) return;
    el.innerHTML = Math.abs(v - (typed[i] || 0)) >= 0.5
      ? `consigliato <button type="button" class="use-prop" data-use-prop="${i}">${eur0(v)}</button>` : esc(el.dataset.base);
  });
  void proposed;
  $("prop-total").innerHTML = `<div><span>Puoi spendere</span><b>${eurB(spendable)}</b></div>
    <div><span>Proposto (somma)</span><b>${eur0(proposed)}</b></div>
    <div><span>Il tuo budget (somma)</span><b class="${-left > 0.005 ? "neg" : ""}">${eurB(assigned)}</b></div>
    <div class="state ${left < -0.005 ? "neg" : ""}">${Math.abs(left) < 0.005 ? "✓ Tutto diviso" : left > 0 ? `Da dividere ${eurB(left)}` : `Sfori di ${eurB(-left)}`}</div>`;
  // barra fissa in basso: mentre scrivi vedi subito quanto hai a disposizione e se sfori (e di quanto)
  $("plan-bar").className = "plan-bar" + (left < -0.005 ? " neg" : Math.abs(left) < 0.005 ? " ok" : "");
  $("plan-bar").innerHTML = `<div><small>Disponibile</small><b>${eurB(spendable)}</b></div>
    <div><small>Nelle categorie</small><b>${eurB(assigned)}</b></div>
    <div class="pb-state"><b>${left < -0.005 ? `⚠️ Sfori di ${eurB(-left)}` : Math.abs(left) < 0.005 ? "✓ Tutto diviso" : `Restano ${eurB(left)}`}</b>
      <small>${{ saving: "Salvo…", saved: "✓ Salvato", offline: "✓ Salvato sul telefono", error: "Non salvato" }[planSaved] || ""}</small></div>`;

  const month = budgetTarget?.label || "";
  renderBalance(month, assigned);
  const carryRow = !typedCarry() ? ""
    : `<li><span>${typedCarry() < 0 ? "Deficit mesi scorsi" : "Surplus mesi scorsi"}</span>
       <b class="${useCarry ? sign(typedCarry()) : "off"}">${useCarry ? (typedCarry() < 0 ? "−" : "+") + eurB(Math.abs(typedCarry())) : "non contato"}</b></li>`;
  const finalSave = save + (left > 0 ? left : 0);
  // il deficit sottratto non è "speso": sono soldi che restano e coprono il buco dei mesi scorsi
  const carryNote = !useCarry || !carry ? "" : carry < 0 ? ` In più recuperi ${eurB(-carry)} del deficit dei mesi scorsi.`
    : ` Di questi, ${eurB(carry)} vengono dai mesi scorsi.`;
  void carryRow;
  const parts = [`entrate ${eurB(base)}`, useCarry && carry ? `${carry < 0 ? "deficit −" : "surplus +"}${eurB(Math.abs(carry))}` : "",
    save ? `da parte −${eur0(save)}` : ""].filter(Boolean);
  $("settings-state").textContent = capFirst(parts.join(" · "));
  $("plan-ladder").innerHTML = `<p class="big-label">A ${esc(month)} hai a disposizione</p>
    <div class="big-num ${spendable < 0 ? "neg" : ""}">${eurB(spendable)}</div>
    <p class="sav-line">${capFirst(parts.join(" · "))} · <button type="button" class="text-btn" data-open-settings>Cambia</button></p>
    <div class="donut" id="plan-donut"></div>
    <div class="ladder-foot ${left < -0.005 ? "neg" : ""}">${base <= 0 ? "Inizia scrivendo le entrate del mese: tocca Cambia."
      : Math.abs(left) < 0.005 ? `✓ Hai diviso tutto tra le categorie. Risparmi ${eur0(save)}.${carryNote}`
      : left > 0 ? `Se non li metti in nessuna categoria, a fine mese risparmi ${eurB(finalSave)}.${carryNote}`
      : planOverIgnored ? `Le categorie superano di ${eurB(-left)} quello che hai a disposizione (hai scelto di ignorarlo).`
      : `⚠️ Le categorie superano di ${eurB(-left)} quello che hai a disposizione.
        <div class="over-actions"><button type="button" class="primary" id="over-fix">Aggiusta</button>
        <button type="button" class="secondary" id="over-ignore">Ignora</button></div>`}</div>`;
  // come hai diviso i soldi: una fetta per categoria, grigio = non assegnati
  drawDonut("plan-donut", {
    label: "Budget per categoria",
    slices: allRows().map((r, i) => ({ name: r.category, value: typed[i] || 0 })).filter((x) => x.value > 0).sort((a, b) => b.value - a.value)
      .map((x) => ({ ...x, center: { top: x.name, num: eurB(x.value), of: `${Math.round((x.value / assigned) * 100)}% del budget` } })),
    rest: left > 0.005 ? left : 0,
    center: { top: "Budget del mese", num: eurB(assigned),
      state: left < -0.005 ? `Oltre di ${eurB(-left)}` : Math.abs(left) < 0.005 ? "✓ Tutto diviso" : `Restano ${eurB(left)}`, tone: left < -0.005 ? "neg" : "" },
  });
}

// Allarme sforamento: "Aggiusta" abbassa in proporzione le categorie variabili (le fisse e gli abbonamenti restano),
// "Ignora" lo zittisce per questo mese finché non riapri il piano.
let planOverIgnored = false;
$("plan-ladder").addEventListener("click", (e) => {
  if (e.target.id === "over-ignore") { planOverIgnored = true; updatePropTotal(); return; }
  if (e.target.id !== "over-fix") return;
  const rows = allRows(), vals = typedBudgets();
  const spendable = typedBase() - saveEuro() + (useCarry ? typedCarry() : 0);
  const over = vals.reduce((a, b) => a + b, 0) - spendable;
  const flex = rows.map((r, i) => i).filter((i) => !["fissa", "abbonamenti"].includes(rows[i].kind) && vals[i] > 0);
  const flexSum = flex.reduce((a, i) => a + vals[i], 0);
  if (over <= 0 || !flexSum) return;
  const k = Math.max(0, flexSum - over) / flexSum;
  flex.forEach((i) => { vals[i] = Math.floor((vals[i] * k) / 5) * 5; });
  // quello che avanza per l'arrotondamento torna alla categoria variabile più grande
  const big = flex.reduce((a, i) => (vals[i] > vals[a] ? i : a), flex[0]);
  vals[big] = Math.max(0, vals[big] + Math.max(0, spendable - vals.reduce((a, b) => a + b, 0)));
  rows.forEach((r, i) => { propEdits[r.category] = vals[i]; });
  renderProposal();
  scheduleSave();
  const still = vals.reduce((a, b) => a + b, 0) - spendable;
  toast(still > 0.5 ? `Ho abbassato le variabili, ma le spese fisse superano ancora di ${eur0(still)}` : "✓ Categorie aggiustate: rientri in quello che hai a disposizione");
});

$("prop-list").addEventListener("click", (e) => {
  const b = e.target.closest("[data-use-prop]"); if (!b) return;
  const i = +b.dataset.useProp, v = proposedValues().vals[i];
  const inp = document.querySelector(`#prop-list input[data-i="${i}"]`);
  inp.value = numIn(v);
  propEdits[allRows()[i].category] = v;
  updatePropTotal();
  scheduleSave();
});
$("plan-ladder").addEventListener("click", (e) => {
  if (!e.target.closest("[data-open-settings]")) return;
  $("plan-settings").open = true;
  $("plan-settings").scrollIntoView({ behavior: "smooth", block: "start" });
});
// la barra fissa in basso compare solo quando il riepilogo in alto non si vede (così non c'è due volte)
var ladderSeen = new IntersectionObserver(([en]) => { ladderSeen.visible = en.isIntersecting; showPlanBar(); });
ladderSeen.visible = true;
ladderSeen.observe($("plan-ladder"));
function showPlanBar() {
  $("plan-bar").hidden = budgetMode !== "plan" || !proposalData || view !== "budget" || (ladderSeen?.visible ?? true);
  document.body.classList.toggle("has-plan-bar", !$("plan-bar").hidden);
}
$("prop-list").addEventListener("input", (e) => {
  const inp = e.target.closest("input[data-i]"); if (!inp) return;
  propEdits[allRows()[+inp.dataset.i].category] = parseAmount(inp.value) || 0;
  updatePropTotal();
  scheduleSave();
});
["inc-borsa", "inc-personale", "inc-famiglia", "inc-altro", "inc-riporto"].forEach((id) => $(id).addEventListener("input", () => { renderProposal(true); scheduleSave(); }));
$("inc-riporto").addEventListener("input", () => { carryManual = true; rememberPlan(); });
$("prop-use").addEventListener("click", () => {
  const { vals } = proposedValues();
  allRows().forEach((r, i) => { propEdits[r.category] = vals[i]; });
  renderProposal();
  scheduleSave();
  toast("✓ Messa la proposta in tutte le categorie");
});
$("prop-copy").addEventListener("click", async () => {
  await savePlan();  // prima salvo le ultime cifre, poi copio quelle
  copyBudgetToMonths();
});

function addPlanCategory(name, value) {
  name = name.trim();
  if (!name) return;
  if (allRows().some((r) => r.category.toLowerCase() === name.toLowerCase())) return toast(`${name} c'è già`);
  propExtra.push({ category: name, kind: "nuova", proposal: value || 0, avg: 0, months_over: 0 });
  propEdits[name] = value || 0;
  renderProposal();
  scheduleSave();
}
$("prop-add-new").addEventListener("click", async () => {
  const res = await askNumber("Nuova categoria", "Scrivi il nome e quanto vuoi spendere al mese.", 0, true);
  if (res?.name) addPlanCategory(res.name, res.value);
});

// Salvataggio automatico del piano: ogni cambio (cifre, entrate, surplus/deficit, "Usa la proposta", "Aggiusta")
// si scrive nel file dopo un attimo; a Mac spento va nella coda delle modifiche e si vede già.
let planSaved = "saved";  // saving | saved | offline | error
function scheduleSave() {
  planSaved = "saving";
  updatePropTotal();
  clearTimeout(scheduleSave.t);
  scheduleSave.t = setTimeout(savePlan, 900);
}
async function savePlan() {
  clearTimeout(scheduleSave.t);
  if (!proposalData || planSaved !== "saving") return;
  const target = budgetTarget;
  const budgets = {};
  const vals = typedBudgets();
  allRows().forEach((r, i) => { budgets[r.category] = vals[i]; });
  const income = incItems ? { items: incItems, riporto: useCarry ? typedCarry() : null }
    : { borsa: parseAmount($("inc-borsa").value) || 0, personale: parseAmount($("inc-personale").value) || 0,
      famiglia: parseAmount($("inc-famiglia").value) || 0, altro: parseAmount($("inc-altro").value) || 0, riporto: useCarry ? typedCarry() : null };
  try {
    const r = await api("/api/budgets", { method: "PUT", body: { sheet: target.sheet || null, date: target.date, budgets, income, full: true } });
    if (target !== budgetTarget) { planSaved = "saved"; return; }  // nel frattempo hai cambiato mese
    if (r.sheet && !target.sheet) budgetTarget = { ...target, sheet: r.sheet };  // mese appena creato
    // le cifre salvate diventano quelle "del file": restano anche ricaricando
    allRows().forEach((r, i) => { r.current = vals[i]; });
    propExtra.forEach((r) => (r.kind = "variabile"));
    planSaved = r.offline ? "offline" : "saved";
    refresh();
  } catch (err) { planSaved = "error"; toast(failMsg(err)); }
  updatePropTotal();
}

// ================= RISPARMI =================

// "Cosa puoi migliorare": al massimo 3 consigli in vista (prima quelli sul budget), gli altri dietro "Mostra altri"
function limitTips(showAll = false) {
  const all = [...$("btips").children, ...$("tips").children].filter((x) => x.matches(".fold"));
  all.forEach((x, k) => (x.hidden = !showAll && k >= 3));
  const more = all.length - 3;
  $("tips-more").hidden = showAll || more <= 0;
  $("tips-more").textContent = `Mostra altri ${more} consigli`;
  $("tips").querySelectorAll(".empty").forEach((x) => (x.hidden = all.length > 0));
}
$("tips-more").addEventListener("click", () => limitTips(true));

async function loadSavings() {
  try { renderSavings(await api("/api/insights")); }
  catch (err) { $("sav-hero").innerHTML = `<p class="big-label">${esc(failMsg(err))}</p>`; }
  $("ask-advice").hidden = !data?.ai?.available;
}

let insightsData = null;

/** Scheda che si apre con la freccia ›: titolo e riga sotto sempre visibili, dettagli dentro. */
const fold = (icon, title, sub, body, attrs = "") => `<details class="fold" ${attrs}>
  <summary>${icon.startsWith("<") ? icon : `<span class="emoji">${icon}</span>`}<span class="f-text"><b>${title}</b><small>${sub}</small></span><i>›</i></summary>
  <div class="f-body">${body}</div></details>`;

/** Barrette orizzontali piccole (mese → importo). */
const miniBars = (rows, cls = "") => {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return `<ul class="mini-bars">${rows.map((r) => `<li><span>${esc(r.label)}</span>
    <div class="bar"><i class="${r.cls || cls}" style="width:${(r.value / max) * 100}%"></i></div><b>${r.text ?? eur0(r.value)}</b></li>`).join("")}</ul>`;
};

function renderSavings(i) {
  insightsData = i;
  // 1 · Finora: un numero, una frase, e sotto i mesi uno per uno
  const closed = i.months.filter((m) => (i.closed_months || []).includes(m.sheet));
  const inc = closed.reduce((a, m) => a + m.income, 0), spent = closed.reduce((a, m) => a + m.spent, 0);
  const span = closed.length ? (closed.length === 1 ? closed[0].month : `${closed[0].month}–${closed.at(-1).month}`) : "";
  $("sav-hero").innerHTML = !closed.length
    ? `<p class="big-label">Finora</p><p class="hint">Quando finisce il primo mese qui vedi quanto hai messo da parte.</p>`
    : `<p class="big-label">${i.saved_closed >= 0 ? "Hai messo da parte" : "Sei in rosso di"} · ${esc(span)}</p>
    <div class="big-num ${i.saved_closed < 0 ? "neg" : ""}">${i.saved_closed >= 0 ? "+" : "−"}${eur(Math.abs(i.saved_closed))}</div>
    <p class="sav-line">Ti sono entrati ${eur0(inc)}, ne hai spesi ${eur0(spent)}${closed.length > 1 ? ` · in media ${i.avg_saved >= 0 ? "+" : "−"}${eur0(Math.abs(i.avg_saved))} al mese` : ""}.</p>`;

  renderPace(i.pace);
  renderBudgetTips(i.budget_tips || [], i.pace);

  // dove risparmiare
  $("tips").innerHTML = i.tips.map((t) => {
    const sub = t.saving ? `${eur0(t.monthly)}/mese · <span class="save">puoi risparmiare ${eur0(t.saving)}/mese</span>` : `${eur(t.monthly)}/mese`;
    const months = (t.months || []).length > 1 ? `<p class="f-label">Mese per mese</p>${miniBars(t.months.map((m) => ({ label: m.sheet, value: m.total })))}` : "";
    const items = (t.items || []).length ? `<p class="f-label">${t.items_label ? "Le voci" : "Le spese che pesano di più"}</p>
      <ul class="f-items">${t.items.map((x) => `<li><span>${esc(x.name)}</span><small>${t.items_label ? t.items_label : x.count > 1 ? x.count + " volte" : "1 volta"}</small><b>${eur(x.total)}</b></li>`).join("")}</ul>` : "";
    const year = t.saving ? `<p class="f-goal">Con il 30% in meno: <b>${eur0(t.saving)} al mese</b>, cioè <b>${eur0(t.saving * 12)} in un anno</b>.</p>` : "";
    return fold(emoji(t.title), esc(t.title), sub, `${t.how ? `<p>${esc(t.how)}</p>` : `<p>${esc(t.text)}</p>`}${year}${months}${items}`);
  }).join("") || `<p class="empty">Servono almeno un paio di mesi di spese per i consigli.</p>`;

  // mese per mese (si apre e carica le categorie di quel mese)
  const all = closed;  // il mese in corso sta in "Questo mese"
  $("sav-months").innerHTML = [...all].reverse().map((m) => {
    const now = m.month === i.current_month;
    // barra: speso rispetto alle entrate; la parte oltre le entrate è rossa
    const ref = m.income || m.budget;
    const max = Math.max(1, ref, m.spent);
    const okW = (Math.min(m.spent, ref || m.spent) / max) * 100, overW = ref && m.spent > ref ? ((m.spent - ref) / max) * 100 : 0;
    const bar = `<span class="m-bar ${now ? "now" : ""}"><i style="width:${okW}%"></i><i class="over" style="width:${overW}%"></i>${ref ? `<em style="left:${(ref / max) * 100}%"></em>` : ""}</span>`;
    const sub = `Entrate ${eur0(m.income)} − speso ${eur0(m.spent)}${bar}`;
    const head = `<span>${esc(m.month)}${now ? " <span class='hint'>· in corso</span>" : ""}</span>`
      + (now ? `<span class="f-right hint">finora</span>` : `<span class="f-right ${sign(m.saved)}">${m.saved >= 0 ? "+" : "−"}${eur0(Math.abs(m.saved))}</span>`);
    return m.sheet ? fold(now ? "⏳" : m.saved >= 0 ? "✅" : "🔻", head, sub, `<p class="hint">Carico…</p>`, `data-sheet="${esc(m.sheet)}"`)
      : `<div class="fold-static">${head}</div>`;
  }).join("");

  limitTips();
}

function renderPace(p) {
  if (!p) { $("pace").innerHTML = `<p class="empty">Nessun mese in corso.</p>`; return; }
  $("pace-title").textContent = `📅 ${p.sheet} · giorno ${p.day} di ${p.days}`;
  const withBudget = p.categories.filter((c) => c.budget > 0);
  const daysLeft = p.days - p.day + 1;
  // quanto puoi spendere al giorno nelle spese di tutti i giorni (non affitto/abbonamenti/viaggi)
  const daily = withBudget.filter((c) => !c.lumpy);
  const dailyLeft = daily.reduce((a, c) => a + Math.max(0, c.budget - c.total), 0);
  const risky = withBudget.map((c) => {
    const over = c.total > c.budget;
    const willOver = p.reliable && !c.lumpy && c.projected > c.budget * 1.05;
    return { ...c, over, willOver, warn: over || willOver || c.used >= 0.8 };
  }).filter((c) => c.warn).sort((a, b) => b.used - a.used);

  // mese senza budget per le spese di tutti i giorni (es. il 1° del mese, piano non ancora fatto): niente "0 € al giorno"
  if (!daily.length) {
    const noBudget = p.categories.filter((c) => c.total > 0 && !c.budget);
    $("pace").innerHTML = `<div class="pace-head no-plan"><span>Non hai ancora diviso il budget di ${esc(p.sheet)}</span>
      <small>Quando lo fai nel Piano, qui ti dico quanto puoi spendere al giorno e quali categorie stanno per finire.</small></div>
      <button type="button" class="primary cta" data-open-plan>Fai il piano di ${esc(p.sheet)}</button>`
      + (noBudget.length ? `<p class="hint">Finora hai speso ${eur(noBudget.reduce((a, c) => a + c.total, 0))} in categorie senza budget: ${noBudget.map((c) => esc(c.category)).join(", ")}.</p>` : "");
    return;
  }
  const head = `<div class="pace-head"><span>Per la vita di tutti i giorni puoi spendere</span>
    <b>${eur0(dailyLeft / daysLeft)} al giorno</b><small>${eur0(dailyLeft)} rimasti in ${daysLeft} giorni (senza affitto, abbonamenti e viaggi)</small></div>`;
  const detail = fold("📊", "Al giorno, categoria per categoria", `${daily.length} categorie`,
    miniBars(daily.map((c) => ({ label: c.category, value: c.per_day, text: `${eur(c.per_day)}/g` }))));
  const alerts = risky.length ? risky.map((c) => {
    const sub = c.over ? `<span class="neg">sforato di ${eur(c.total - c.budget)}</span>`
      : c.willOver ? `<span class="warn">al ritmo attuale arrivi a ${eur0(c.projected)}</span>`
      : `<span class="warn">usato il ${Math.round(c.used * 100)}%</span>`;
    const body = `<ul class="f-items">
      <li><span>Speso finora</span><b>${eur(c.total)}</b></li>
      <li><span>Budget</span><b>${eurB(c.budget)}</b></li>
      ${!c.lumpy && p.reliable ? `<li><span>A fine mese, a questo ritmo</span><b class="${c.projected > c.budget ? "neg" : ""}">${eur0(c.projected)}</b></li>` : ""}
      <li><span>Puoi ancora spendere</span><b>${c.per_day > 0 ? `${eur(c.per_day)} al giorno` : "niente"}</b></li></ul>
      <p class="hint">${c.over ? "Per recuperare, togli la stessa cifra da un'altra categoria nel Piano." : "Rallenta un po' per restare nel budget."}</p>`;
    return fold(catIcon(c.category), esc(c.category), sub, body);
  }).join("") : `<p class="ok-line">✓ Tutto sotto controllo: nessuna categoria vicina al limite.</p>`;
  $("pace").innerHTML = head + alerts + detail
    + (!p.reliable ? `<p class="hint">Dal giorno 7 ti dico anche dove arrivi a fine mese al ritmo attuale.</p>` : "");
}

document.addEventListener("click", (e) => {
  if (!e.target.closest("[data-open-plan]")) return;
  budgetTarget = null;  // il mese in corso
  setBudgetMode("plan");
  loadBudgetView();
  window.scrollTo(0, 0);
});

function renderBudgetTips(list, pace) {
  $("btips").innerHTML = list.map((b, idx) => {
    const n = b.months.length;
    const sub = b.kind === "alza"
      ? `<span class="neg">sforata in ${b.months_over} mesi su ${n}</span> · consiglio ${eur0(b.suggest)}`
      : `<span class="save">avanza sempre</span> · basta ${eur0(b.suggest)}`;
    const text = b.kind === "alza"
      ? `In media hai messo ${eur0(b.avg_budget)} ma ne spendi ${eur0(b.avg_spent)}. Un budget di ${eur0(b.suggest)} è più realistico: toglili da una categoria che avanza.`
      : `In media hai messo ${eur0(b.avg_budget)} ma ne spendi ${eur0(b.avg_spent)}. Con ${eur0(b.suggest)} liberi ${eur0(b.avg_budget - b.suggest)} per altro o per il risparmio.`;
    // una riga per mese: barra dello speso con la tacca del budget
    const max = Math.max(1, ...b.months.map((m) => Math.max(m.total, m.budget)));
    const bars = `<ul class="mini-bars">${b.months.map((m) => `<li><span>${esc(m.sheet)}</span>
      <div class="bar"><i class="${m.total > m.budget ? "over" : ""}" style="width:${(m.total / max) * 100}%"></i><em style="left:${(m.budget / max) * 100}%"></em></div>
      <b>${eurB(m.total)} <small>/ ${eurB(m.budget)}</small></b></li>`).join("")}</ul><p class="hint">La tacca è il budget, la barra quanto hai speso.</p>`;
    const now = pace?.categories.find((c) => c.category.toLowerCase() === b.category.toLowerCase());
    const done = now && (b.kind === "alza" ? now.budget >= b.suggest - 0.5 : now.budget <= b.suggest + 0.5);
    const btn = !pace ? "" : done
      ? `<p class="ok-line">✓ A ${esc(pace.sheet)} hai già messo ${eurB(now.budget)}</p>`
      : `<button type="button" class="secondary" data-btip="${idx}">Usa ${eurB(b.suggest)} a ${esc(pace.sheet)}${now ? ` (ora ${eurB(now.budget)})` : ""}</button>`;
    return fold(catIcon(b.category), esc(b.category), sub, `<p>${esc(text)}</p>${bars}${btn}`);
  }).join("");
}

$("btips").addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-btip]"); if (!btn) return;
  const b = insightsData.budget_tips[+btn.dataset.btip];
  try {
    await api("/api/budgets", { method: "PUT", body: { sheet: insightsData.pace.sheet, budgets: { [b.category]: b.suggest } } });
    toast(`✓ ${b.category}: ${eur0(b.suggest)} a ${insightsData.pace.sheet}. Controlla il Piano per il totale.`);
    refresh();
    loadSavings();
  } catch (err) { toast(failMsg(err)); }
});

// "Mese per mese": all'apertura carico le categorie del mese
$("sav-months").addEventListener("toggle", async (e) => {
  const d = e.target;
  if (!d.open || !d.dataset.sheet || d.dataset.loaded) return;
  d.dataset.loaded = "1";
  try {
    const m = await api("/api/month?sheet=" + encodeURIComponent(d.dataset.sheet));
    const cats = m.summary.categories.filter((c) => c.budget > 0 || c.total > 0)
      .map((c) => ({ ...c, diff: c.budget - c.total })).sort((a, b) => a.diff - b.diff);
    d.querySelector(".f-body").innerHTML = cats.length ? `<ul class="f-items">${cats.map((c) => `<li><span>${emoji(c.category)} ${esc(c.category)}</span>
      <small>${eurB(c.total)} / ${c.budget ? eurB(c.budget) : "—"}</small>
      <b class="${c.budget ? sign(c.diff) : ""}">${c.budget ? (c.diff >= 0 ? "+" : "−") + eur0(Math.abs(c.diff)) : ""}</b></li>`).join("")}</ul>
      <button type="button" class="text-btn" data-open="${esc(d.dataset.sheet)}">Vedi le spese →</button>` : `<p class="hint">Nessuna spesa.</p>`;
  } catch (err) { d.querySelector(".f-body").innerHTML = `<p class="hint">${esc(failMsg(err))}</p>`; delete d.dataset.loaded; }
}, true);
$("sav-months").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-open]"); if (!b) return;
  go("history", { month: b.dataset.open });
});

$("ask-advice").addEventListener("click", async () => {
  const box = $("advice"); box.hidden = false; box.textContent = "Claude sta guardando le tue spese…";
  try { box.textContent = (await api("/api/advice?lang=" + LANG, { method: "POST" })).text; }
  catch (err) { box.textContent = failMsg(err); }
});

// ================= IMPORTA ESTRATTO CONTO =================

let imp = null;  // { items, categories, income }

function loadImport() {
  if (!imp) { $("imp-start").hidden = false; $("imp-review").hidden = true; }
}

$("imp-file").addEventListener("change", async () => {
  const f = $("imp-file").files[0];
  if (!f) return;
  $("imp-status").textContent = `Leggo ${f.name}…`;
  try {
    const data = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(new Error("Non riesco ad aprire il file"));
      r.readAsDataURL(f);
    });
    const res = await api("/api/import/parse", { method: "POST", body: { filename: f.name, data } });
    if (!res.items.length) {
      $("imp-status").textContent = "Non ho trovato spese in questo file. Prova con il CSV, se la banca lo permette.";
      return;
    }
    // di partenza: selezionate tutte tranne quelle già presenti o non importabili
    res.items.forEach((it) => { it.on = !it.duplicate && !it.blocked; });
    imp = res;
    imp.file = { filename: f.name, data, months: {} };
    $("imp-status").textContent = "";
    $("imp-start").hidden = true;
    $("imp-review").hidden = false;
    renderImport();
    window.scrollTo(0, 0);
  } catch (err) { $("imp-status").textContent = failMsg(err); }
  $("imp-file").value = "";
});

function renderImport() {
  const items = imp.items;
  const dup = items.filter((x) => x.duplicate).length, blocked = items.filter((x) => x.blocked).length;
  const notes = [];
  const one = (n, a, b) => (n === 1 ? a : b);
  if (dup) notes.push(`${dup} ${one(dup, "spesa sembra già registrata", "spese sembrano già registrate")} (stessa cifra, data vicina): ${one(dup, "l'ho lasciata", "le ho lasciate")} fuori.`);
  if (blocked) notes.push(`${blocked} ${one(blocked, "spesa è di un mese", "spese sono di mesi")} che non posso modificare.`);
  if (imp.income) notes.push(`${imp.income} ${one(imp.income, "entrata", "entrate")} (accrediti, bonifici ricevuti) non ${one(imp.income, "la", "le")} importo.`);
  notes.push("Controlla soprattutto le spese fatte in viaggio: vanno aggiunte dal viaggio.");
  $("imp-note").innerHTML = notes.map(esc).join("<br>");
  // fogli senza date: tutte al 1° del mese, mese scelto qui (proposto dal nome della tabella, es. "ottobre")
  const srcs = imp.sources || [];
  $("imp-months").hidden = !srcs.length;
  $("imp-months").innerHTML = srcs.length ? `<p>📅 ${esc(srcs.length === 1 ? "Il foglio non ha le date: metto le spese al 1° del mese." : "I fogli non hanno le date: metto le spese al 1° del mese.")}</p>`
    + srcs.map((x) => {
      const opts = Array.from({ length: 37 }, (_, k) => { const d = new Date(new Date().getFullYear(), new Date().getMonth() - 24 + k, 1); return d; })
        .map((d) => { const v = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
          return `<option value="${v}" ${v === x.month ? "selected" : ""}>${esc(d.toLocaleDateString(LOCALE, { month: "long", year: "numeric" }))}</option>`; }).join("");
      return `<label class="field"><span>${esc(x.src)}<small>${x.count} ${x.count === 1 ? "spesa" : "spese"}${x.guess ? "" : " · mese non trovato nel nome"}</small></span>
        <select data-src="${esc(x.src)}">${opts}</select></label>`;
    }).join("") : "";

  const byMonth = {};
  items.forEach((it) => (byMonth[it.date.slice(0, 7)] ||= []).push(it));
  $("imp-list").innerHTML = Object.keys(byMonth).sort().reverse().map((k) => {
    const [y, m] = k.split("-").map(Number);
    const rows = byMonth[k].slice().reverse();
    return `<div class="group-head"><span>${MONTHS[m - 1]} ${y}</span><span>${rows.length} spese</span></div>
      <div class="card group"><ul class="imp-list">${rows.map(impRow).join("")}</ul></div>`;
  }).join("");
  updateImportTotal();
}

function impRow(it) {
  const cats = [...imp.categories];
  if (it.category && !cats.some((c) => c.toLowerCase() === it.category.toLowerCase())) cats.push(it.category);
  const opts = `<option value="">— categoria —</option>` + cats.map((c) => {
    const isNew = !imp.categories.some((x) => x.toLowerCase() === c.toLowerCase());
    return `<option value="${esc(c)}" ${it.category && c.toLowerCase() === it.category.toLowerCase() ? "selected" : ""}>${esc(c)}${isNew ? " (nuova)" : ""}</option>`;
  }).join("");
  const tag = it.blocked ? `<span class="tag-bad">${esc(it.blocked)}</span>`
    : it.duplicate ? `<span class="tag-warn">già presente: ${esc(it.duplicate)}</span>`
    : !it.category ? `<span class="tag-warn">scegli la categoria ↓</span>` : "";
  return `<li class="${it.on ? "on" : ""} ${it.blocked ? "blocked" : ""}" data-i="${it.i}">
    <label class="imp-check"><input type="checkbox" ${it.on ? "checked" : ""} ${it.blocked ? "disabled" : ""}></label>
    <div class="imp-main">
      <input class="imp-desc" value="${esc(it.description)}" aria-label="Descrizione">
      <small>${fmtDay(it.date)}${it.original.trim().toLowerCase() !== it.description.trim().toLowerCase() ? " · " + esc(it.original.slice(0, 60)) : ""}${it.source_category ? " · nel foglio: " + esc(it.source_category) : ""}${it.note ? " · " + esc(it.note) : ""}</small>
      ${tag}
      <select class="imp-cat" aria-label="Categoria">${opts}</select>
    </div>
    <b class="amt">${eur(it.amount)}</b></li>`;
}

function updateImportTotal() {
  const sel = imp.items.filter((x) => x.on && !x.blocked);
  const missing = sel.filter((x) => !x.category).length;
  const tot = sel.reduce((a, x) => a + x.amount, 0);
  $("imp-summary").innerHTML = `<div><span>Trovate</span><b>${imp.items.length}</b></div>
    <div><span>Scelte</span><b>${sel.length}</b></div><div><span>Totale</span><b>${eur0(tot)}</b></div>`;
  for (const id of ["imp-save", "imp-save2"]) {
    $(id).disabled = !sel.length || missing > 0;
    $(id).textContent = missing ? `Scegli la categoria di ${missing} ${missing === 1 ? "spesa" : "spese"}`
      : sel.length ? `Aggiungi ${sel.length} ${sel.length === 1 ? "spesa" : "spese"} (${eur(tot)})` : "Nessuna spesa scelta";
  }
}

$("imp-list").addEventListener("change", (e) => {
  const li = e.target.closest("li[data-i]"); if (!li) return;
  const it = imp.items[+li.dataset.i];
  if (e.target.type === "checkbox") { it.on = e.target.checked; li.classList.toggle("on", it.on); }
  if (e.target.classList.contains("imp-cat")) {
    it.category = e.target.value || null;
    if (it.category) it.on = true;
    li.outerHTML = impRow(it);
  }
  updateImportTotal();
});
$("imp-list").addEventListener("input", (e) => {
  if (!e.target.classList.contains("imp-desc")) return;
  imp.items[+e.target.closest("li[data-i]").dataset.i].description = e.target.value;
});
$("imp-months").addEventListener("change", async (e) => {
  const sel = e.target.closest("select[data-src]"); if (!sel || !imp?.file) return;
  imp.file.months[sel.dataset.src] = sel.value;
  sel.disabled = true;
  try {
    const res = await api("/api/import/parse", { method: "POST", body: imp.file });
    const key = (x) => `${x.src || ""}|${x.original}|${x.amount}`;
    const was = new Map(imp.items.map((x) => [key(x), x]));
    res.items.forEach((it) => {  // tengo le scelte già fatte (casella, nome, categoria)
      const old = was.get(key(it));
      if (old) Object.assign(it, { on: old.blocked || old.duplicate ? !it.duplicate && !it.blocked : old.on && !it.blocked,
        description: old.description, category: old.category, new: old.new });
      else it.on = !it.duplicate && !it.blocked;
    });
    imp = { ...res, file: imp.file };
    renderImport();
  } catch (err) { toast(failMsg(err)); sel.disabled = false; }
});
$("imp-all").addEventListener("click", () => { imp.items.forEach((x) => { x.on = !x.blocked; }); renderImport(); });
$("imp-none").addEventListener("click", () => { imp.items.forEach((x) => { x.on = false; }); renderImport(); });
$("imp-other").addEventListener("click", () => { imp = null; loadImport(); });

async function saveImport() {
  const sel = imp.items.filter((x) => x.on && !x.blocked && x.category && x.description.trim());
  if (!sel.length) return;
  for (const id of ["imp-save", "imp-save2"]) $(id).disabled = true;
  try {
    const r = await api("/api/import/save", { method: "POST", body: { items: sel.map((x) => ({
      date: x.date, description: x.description.trim(), amount: x.amount, category: x.category,
      note: (imp.kind === "table" ? `Da ${imp.file?.filename || "foglio"}` : "Da estratto conto")
        + (x.original.trim().toLowerCase() !== x.description.trim().toLowerCase() ? " · " + x.original.slice(0, 160) : "")
        + (x.note ? " · " + x.note : "") })) } });
    toast(`✓ ${r.count} spese aggiunte (${r.sheets.join(", ")})`);
    imp = null;
    refresh();
    go("history");
  } catch (err) { toast(failMsg(err)); updateImportTotal(); }
}
$("imp-save").addEventListener("click", saveImport);
$("imp-save2").addEventListener("click", saveImport);

// ================= IMPOSTAZIONI (per dispositivo) =================

const ACCENTS = [["green", "Verde", "#23735f"], ["blue", "Blu", "#2f62c4"], ["purple", "Viola", "#6a4fc7"],
  ["pink", "Rosa", "#c23f74"], ["orange", "Arancio", "#c2620f"], ["graphite", "Grafite", "#3d434b"]];
let prefs = { theme: "auto", accent: "green", size: "normal", start: "home", lang: "it", ...store.get("prefs", {}) };

function applyPrefs() {
  const r = document.documentElement;
  const set = (k, v, def) => (v && v !== def ? (r.dataset[k] = v) : delete r.dataset[k]);
  set("theme", prefs.theme, "auto");
  set("accent", prefs.accent, "green");
  set("size", prefs.size, "normal");
  // colore della barra di stato su iPhone
  const dark = prefs.theme === "dark" || (prefs.theme === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
    m.content = dark ? "#141517" : "#f4f3ef";
    m.removeAttribute("media");
  });
}

/** Stato della modalità offline, mostrato nelle Impostazioni (serve per capire se la prova a Mac spento può riuscire). */
async function offlineStatus() {
  const out = { https: location.protocol === "https:" || location.hostname === "127.0.0.1", sw: !!navigator.serviceWorker?.controller,
    page: false, files: 0, data: store.get("api-index", []).length, persisted: null };
  try {
    const keys = await caches.keys();
    for (const k of keys.filter((x) => x.startsWith("spese-"))) {
      const c = await caches.open(k);
      out.page ||= !!(await c.match("/"));
      out.files = Math.max(out.files, (await c.keys()).length);
    }
  } catch {}
  try { out.persisted = await navigator.storage?.persisted?.(); } catch {}
  return out;
}
async function renderOfflineCheck() {
  const s = await offlineStatus();
  const ready = s.https && s.sw && s.page && s.data > 0;
  const row = (ok, txt) => `<li class="${ok ? "ok" : "no"}">${ok ? "✓" : "✗"} ${txt}</li>`;
  $("offline-check").innerHTML = `<p class="${ready ? "ok-line" : "warn"}"><b>${ready ? "✓ Pronta: puoi spegnere il Mac" : "✗ Non ancora pronta"}</b></p>
    <ul class="check-list">${row(s.https, "Indirizzo sicuro (https)")}${row(s.sw, "Copia dell'app attiva")}${row(s.page, `File salvati nel telefono (${s.files})`)}
    ${row(s.data > 0, `Dati salvati (${s.data} pagine)`)}${s.persisted == null ? "" : row(s.persisted, "Protetta dalla pulizia di iOS")}</ul>
    ${ready ? "" : `<p class="hint">${!s.https ? "Apri l'app dall'icona con l'indirizzo https." : "Con il Mac acceso chiudi e riapri l'app, poi apri Home, Storico e Budget e torna qui."}</p>`}
    <p class="hint">Versione ${esc(APP_VERSION || "?")}</p>
    <button type="button" class="secondary" id="reset-app">🔄 Ripristina l'app</button>
    <p class="hint">Riscarica l'app dal Mac (serve il Mac acceso). Spese in coda, dati e impostazioni restano.</p>`;
  $("reset-app").onclick = () => { if (!online) return toast("Serve il Mac acceso per riscaricare l'app."); resetAppCopy(true); };
  window.__diag?.(`stato offline: ${JSON.stringify(s)}`);
}

// Aggiornamenti automatici (per chi ha installato dallo ZIP): stato dal computer, interruttore e "Controlla ora"
async function renderUpdates() {
  let u;
  try { u = await api("/api/update"); } catch { $("upd-box").innerHTML = `<p class="hint">Serve il computer acceso per vedere gli aggiornamenti.</p>`; return; }
  const info = [u.installed && `Versione ${u.installed}`, u.last_check && `ultimo controllo ${u.last_check.slice(8, 10)}/${u.last_check.slice(5, 7)} ${u.last_check.slice(11)}`].filter(Boolean).join(" · ");
  if (u.blocked === "dev") {
    $("upd-box").innerHTML = `<p class="hint">Questa copia è quella da cui pubblichi l'app su GitHub: si aggiorna con le tue modifiche, non in automatico. Gli aggiornamenti automatici valgono per chi l'ha installata dallo ZIP.</p>`;
    return;
  }
  if (u.blocked === "old") {
    $("upd-box").innerHTML = `<p class="warn">Per attivarli rilancia una volta l'installatore (vedi la guida, "Aggiornare l'app"). Dopo non serve più.</p>`;
    return;
  }
  const on = !u.blocked;
  $("upd-box").innerHTML = `<div class="seg" id="upd-seg"><button type="button" data-v="1" class="${on ? "on" : ""}">Automatici</button><button type="button" data-v="0" class="${on ? "" : "on"}">Spenti</button></div>
    <p class="hint">${on ? "Il computer controlla ogni 6 ore se c'è una versione nuova e si aggiorna da solo (file Excel e dati restano)." : "Le versioni nuove le installi tu riscaricando lo ZIP."}</p>
    ${u.result ? `<p class="hint">${esc(u.result)}</p>` : ""}${info ? `<p class="hint">${esc(info)}</p>` : ""}
    ${on ? `<button type="button" class="secondary" id="upd-now">Controlla ora</button>` : ""}`;
  $("upd-seg").onclick = async (e) => {
    const b = e.target.closest("button[data-v]"); if (!b) return;
    try { await api("/api/profile", { method: "PUT", body: { auto_update: b.dataset.v === "1" } }); } catch (err) { return toast(failMsg(err)); }
    renderUpdates();
  };
  if ($("upd-now")) $("upd-now").onclick = async () => {
    $("upd-now").disabled = true; $("upd-now").textContent = "Controllo…";
    try {
      const r = await api("/api/update/check", { method: "POST" });
      if (r.updated) { toast("Versione nuova installata: l'app si riavvia…"); setTimeout(() => location.reload(), 10000); }
      else { toast("Hai già l'ultima versione"); renderUpdates(); }
    } catch (err) { toast(failMsg(err)); renderUpdates(); }
  };
}

// ---------- promemoria serale: notifica dal Mac (web push; sull'iPhone solo dall'icona sulla Home) ----------
const b64key = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - s.length % 4) % 4)), (c) => c.charCodeAt(0));
async function pushSub() {
  const reg = await navigator.serviceWorker?.getRegistration();
  return reg?.pushManager ? { reg, sub: await reg.pushManager.getSubscription() } : { reg: null, sub: null };
}
async function renderReminder() {
  const box = $("remind-box");
  const time = store.get("remind-time", "21:00");
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    box.innerHTML = `<p class="hint">${navigator.standalone === false || !matchMedia("(display-mode: standalone)").matches
      ? "Funziona aprendo l'app dall'icona sulla schermata Home (iPhone con iOS 16.4 o più recente)."
      : "Questo dispositivo non supporta le notifiche dell'app."}</p>`;
    return;
  }
  let sub = null;
  try { sub = (await pushSub()).sub; } catch {}
  const on = !!sub && Notification.permission === "granted";
  box.innerHTML = `<label class="field">⏰ Ora <input type="time" id="remind-time" value="${esc(time)}"></label>
    ${on ? `<p class="hint">✓ Attivo su questo dispositivo alle ${esc(time)}.</p>
      <button type="button" class="secondary" id="remind-test">Prova adesso</button>
      <button type="button" class="text-btn danger" id="remind-off">Spegni il promemoria</button>`
    : Notification.permission === "denied" ? `<p class="hint">Le notifiche sono bloccate: Impostazioni dell'iPhone › Notifiche › Spese › Consenti, poi torna qui.</p>`
    : `<button type="button" class="primary" id="remind-on">Attiva il promemoria</button>`}`;
  $("remind-time").onchange = async (e) => {
    store.set("remind-time", e.target.value || "21:00");
    if (on) { try { await subscribeReminder(); toast(`✓ Promemoria alle ${store.get("remind-time")}`); } catch (err) { toast(failMsg(err)); } }
    renderReminder();
  };
  if ($("remind-on")) $("remind-on").onclick = async () => {
    if (!online) return toast("Per attivarlo serve il Mac acceso");
    try {
      if ((await Notification.requestPermission()) !== "granted") return renderReminder();
      await subscribeReminder();
      toast("✓ Promemoria attivo");
    } catch (err) { toast(err.status || err.network ? failMsg(err) : "Non sono riuscito ad attivarlo: riprova dall'icona sulla Home"); window.__diag?.("promemoria: " + err); }
    renderReminder();
  };
  if ($("remind-test")) $("remind-test").onclick = async () => {
    try { await api("/api/push/test", { method: "POST", noQueue: true, body: { endpoint: sub.endpoint } }); toast("✓ Mandata: arriva tra pochi secondi"); }
    catch (err) { toast(failMsg(err)); }
  };
  if ($("remind-off")) $("remind-off").onclick = async () => {
    try { await api("/api/push/unsubscribe", { method: "POST", noQueue: true, body: { endpoint: sub.endpoint } }); await sub.unsubscribe(); toast("Promemoria spento"); }
    catch (err) { toast(failMsg(err)); }
    renderReminder();
  };
}
async function subscribeReminder() {
  const { reg } = await pushSub();
  if (!reg) throw new Error("service worker assente");
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const { key } = await api("/api/push/key", { fresh: true });
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64key(key) });
  }
  await api("/api/push/subscribe", { method: "POST", noQueue: true, body: { subscription: sub.toJSON(), time: store.get("remind-time", "21:00"), lang: LANG } });
}

function renderSettings() {
  renderReminder();
  renderOfflineCheck();
  renderUpdates();
  for (const [id, key] of [["set-theme", "theme"], ["set-size", "size"], ["set-start", "start"], ["set-lang", "lang"]]) {
    document.querySelectorAll(`#${id} button`).forEach((b) => b.classList.toggle("on", b.dataset.v === prefs[key]));
  }
  $("set-accent").innerHTML = ACCENTS.map(([k, name, c]) => `<button type="button" data-v="${k}" class="${prefs.accent === k ? "on" : ""}">
    <i style="background:${c}"></i><span>${name}</span></button>`).join("");
}

function setPref(key, value) {
  prefs = { ...prefs, [key]: value };
  store.set("prefs", prefs);
  applyPrefs();
  renderSettings();
}

for (const [id, key] of [["set-theme", "theme"], ["set-size", "size"], ["set-start", "start"], ["set-accent", "accent"], ["set-lang", "lang"]]) {
  $(id).addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]"); if (!b) return;
    if (key === "lang" && b.dataset.v !== prefs.lang) { setPref(key, b.dataset.v); return location.reload(); }  // ridisegna tutto nella lingua nuova
    setPref(key, b.dataset.v);
    if (key === "start") toast(`All'avvio si aprirà ${b.textContent}`);
  });
}
matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", applyPrefs);
applyPrefs();

// ================= ABBONAMENTI PROGRAMMATI =================

let subsData = null;

async function loadSubs() {
  try {
    const q = budgetTarget?.sheet ? "?sheet=" + encodeURIComponent(budgetTarget.sheet) : "";
    subsData = await api("/api/subscriptions" + q);
  } catch (err) { $("subs-list").innerHTML = `<li class="empty">${esc(failMsg(err))}</li>`; return; }
  const today = new Date().getDate();
  const isCurrent = subsData.sheet && data?.summary?.sheet === subsData.sheet;
  $("subs-list").innerHTML = subsData.items.map((x, i) => {
    const state = !x.auto ? " · la scrivi tu" : x.done ? " · ✓ inserito" : isCurrent && x.day > today ? ` · arriva il ${x.day}` : "";
    return `<li class="sub-row"><button type="button" class="pick" data-i="${i}"><span class="emoji">🔁</span>
      <span class="name">${esc(x.name)}<small class="tag-sub">${eur(x.amount)} · giorno ${x.day}${state}</small></span></button>
      <label class="toggle" aria-label="Automatico ${esc(x.name)}"><input type="checkbox" data-auto="${i}" ${x.auto ? "checked" : ""}><i></i></label></li>`;
  }).join("") || `<li class="empty" style="display:block">Nessun abbonamento.</li>`;
  $("subs-add").hidden = subsData.items.length >= 5;
}

async function saveSubs(items) {
  try {
    const r = await api("/api/subscriptions", { method: "PUT", body: { sheet: subsData?.sheet, items } });
    const n = r.added?.length || 0;
    toast(n ? `✓ ${n === 1 ? "Inserito" : `Inseriti ${n} abbonamenti:`} ${r.added.map((a) => a.name).join(", ")}` : "Abbonamenti salvati");
    refresh();
  } catch (err) { toast(failMsg(err)); }
  loadSubs();
}
const subsItems = () => subsData.items.map(({ name, amount, day, auto }) => ({ name, amount, day, auto }));

$("subs-list").addEventListener("change", (e) => {
  const cb = e.target.closest("input[data-auto]"); if (!cb || !subsData) return;
  const items = subsItems();
  items[+cb.dataset.auto].auto = cb.checked;
  saveSubs(items);
});
$("subs-list").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-i]"); if (!b) return;
  const i = +b.dataset.i;
  const res = await editSub(subsData.items[i]);
  if (!res) return;
  const items = subsItems();
  if (res.action === "delete") items.splice(i, 1); else items[i] = { ...res.item, auto: items[i].auto };
  saveSubs(items);
});
$("subs-add").addEventListener("click", async () => {
  const res = await editSub(null);
  if (res?.item) saveSubs([...subsItems(), { ...res.item, auto: false }]);
});

function editSub(x) {
  return new Promise((resolve) => {
    const dlg = $("subdlg");
    $("sd-title").textContent = x ? x.name : "Nuovo abbonamento";
    $("sd-name").value = x?.name || "";
    $("sd-amount").value = x ? amountIn(x.amount) : "";
    $("sd-day").value = x?.day || 1;
    $("sd-delete").hidden = !x;
    dlg.onclose = () => {
      if (dlg.returnValue === "delete") return resolve({ action: "delete" });
      if (dlg.returnValue !== "ok") return resolve(null);
      const name = $("sd-name").value.trim(), amount = parseAmount($("sd-amount").value);
      const day = Math.min(31, Math.max(1, parseInt($("sd-day").value, 10) || 1));
      if (!name || !(amount > 0)) { toast("Scrivi nome e importo"); return resolve(null); }
      resolve({ action: "save", item: { name, amount, day } });
    };
    dlg.returnValue = "";
    dlg.showModal();
  });
}

// ================= GESTIONE CATEGORIE =================

let catManage = [];

// ================= PAGAMENTI CHE SI RIPETONO =================

let repData = [];
async function loadRep() {
  try { repData = (await api("/api/recurring")).items || []; }
  catch (err) { $("rep-list").innerHTML = `<li class="empty" style="display:block">${esc(failMsg(err))}</li>`; return; }
  $("rep-list").innerHTML = repData.map((x, i) => `<li><button type="button" class="pick" data-i="${i}">
    ${catIcon(x.category)}<span class="name">${esc(x.name)}<small class="tag-sub">Si ripete · ${eur(x.amount)} · ${esc(repEveryText(x))}${x.end !== "never" ? " · " + esc(repEndText(x)) : ""} · ${esc(x.next ? "prossima " + fmtShortDay(x.next) : "finito")}</small></span></button></li>`).join("")
    || "";
  // spese divise in rate (＋ › Dividi): non si ripetono da sole, le rate sono già scritte nei mesi, ma qui si vedono insieme
  let inst = [];
  try { inst = (await api("/api/installments")).items || []; } catch {}
  loadRep.inst = inst;
  $("rep-list").innerHTML += inst.map((g, i) => `<li><button type="button" class="pick" data-inst="${i}">
    ${catIcon(g.category)}<span class="name">${esc(g.name)}<small class="tag-sub">A rate · ${eur(g.total)} in ${g.count} · pagate ${g.paid} di ${g.count}${g.next ? ` · prossima ${fmtShortDay(g.next.date)} (${eur(g.next.amount)})` : " · finita"}</small></span></button></li>`).join("");
  if (!repData.length && !inst.length) $("rep-list").innerHTML = `<li class="empty" style="display:block">Nessuno.</li>`;
}
async function openRule(x) {
  const res = await editRepeat(x, { rule: x });
  if (!res) return;
  try {
    if (res.action === "delete") {
      if (!(await askConfirm(`Fermare ${x.name}?`, "Non verrà più inserito. Le spese già inserite restano.", "Ferma"))) return;
      await api("/api/recurring/delete", { method: "POST", body: { id: x.id } });
      toast("Pagamento fermato");
    } else {
      const r = await api("/api/recurring/edit", { method: "POST", body: res.item });
      toast(r.added ? `✓ Salvato · aggiunte ${r.added} date passate` : "✓ Salvato: vale per le prossime volte");
      if (r.added) refresh();
    }
  } catch (err) { toast(err.network ? "Per cambiarlo serve il Mac acceso" : failMsg(err)); }
  loadRep();
  if (view === "history" && monthData) showMonth(monthData.summary.sheet, true);
}
$("rep-list").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-i]"); if (b) openRule(repData[+b.dataset.i]);
  const r = e.target.closest("button[data-inst]");  // spesa a rate: apro lo Storico con tutte le sue rate
  if (r) { go("history"); $("hist-search").value = loadRep.inst[+r.dataset.inst].name; runSearch(); }
});

async function loadCatManage() {
  loadSubs();
  loadRep();
  try {
    const q = budgetTarget?.sheet ? "?sheet=" + encodeURIComponent(budgetTarget.sheet) : "";
    const r = await api("/api/categories" + q);
    catManage = r.categories;
    loadCatManage.income = r.income;
    if (!profile.plan && !profile.quiz) { try { profile = await api("/api/profile"); } catch {} }
    $("cat-manage").innerHTML = catManage.map((c, i) => `<li><button type="button" class="pick" data-i="${i}">
      ${catIcon(c.category)}<span class="name">${esc(c.category)}</span>
      <span class="budget">${c.budget ? eurB(c.budget) : "—"}</span></button></li>`).join("");
    $("cat-add").hidden = r.free_slots <= 0;
    const avail = spendableFor(budgetTarget?.sheet || budgetTarget?.label, r.income);
    const sum = catManage.reduce((a, c) => a + (c.budget || 0), 0);
    $("cat-avail").hidden = avail == null;
    if (avail != null) {
      $("cat-avail").className = "cat-avail" + (sum - avail > 0.005 ? " neg" : "");
      // da dove viene "puoi spendere": entrate del mese (con surplus/deficit se lo conti) meno quello che metti da parte
      const tot = r.income.total ?? r.income.base ?? 0, put = r2(tot - avail);
      const rip = r.income.riporto || 0;
      const why = `entrate ${eurB(r.income.base ?? tot)}${Math.abs(rip) > 0.005 ? ` ${rip > 0 ? "+" : "−"} ${eurB(Math.abs(rip))} ${rip > 0 ? "surplus" : "deficit"}` : ""}${put > 0.005 ? ` − ${eurB(put)} da mettere da parte` : ""}`;
      $("cat-avail").textContent = sum - avail > 0.005
        ? `⚠️ Le categorie (${eurB(sum)}) superano di ${eurB(sum - avail)} quello che hai a disposizione: ${eurB(avail)} (${why}). Abbassane qualcuna o cambia il Piano.`
        : `Hai a disposizione ${eurB(avail)} (${why}) · budget del mese ${eurB(sum)} · ${Math.abs(avail - sum) < 0.005 ? "✓ tutto diviso" : `non assegnati ${eurB(avail - sum)}`}.`;
    }
  } catch (err) { $("cat-manage").innerHTML = `<li class="empty">${esc(failMsg(err))}</li>`; }
}

$("cat-manage").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-i]"); if (!b) return;
  await editCatFlow(catManage[+b.dataset.i]);
});
/** Finestra di una categoria (nome, budget, elimina) per il mese di budgetTarget. Restituisce il nome nuovo, null se eliminata, undefined se annulli. */
async function editCatFlow(c) {
  const month = budgetTarget?.sheet || budgetTarget?.label || "";
  const others = catManage.map((x) => x.category).filter((x) => x !== c.category);
  const res = await editCategory(c, month, others);
  if (!res) return undefined;
  if (res.action === "copy") { copyBudgetToMonths(c); return undefined; }
  let name = c.category;
  try {
    if (res.action === "delete") {
      const r = await api("/api/categories/delete", { method: "POST", body: { name: c.category, move_to: res.moveTo || null } });
      toast(`Categoria eliminata${r.moved ? ` · ${r.moved} spese spostate in ${res.moveTo}` : ""}`);
      name = null;
    } else {
      if (res.name && res.name !== c.category) {
        await api("/api/categories/rename", { method: "POST", body: { old: c.category, new: res.name } });
        name = res.name;
      }
      if (res.budget !== c.budget) {
        await api("/api/budgets", { method: "PUT", body: { sheet: budgetTarget.sheet, date: budgetTarget.date,
          budgets: { [res.name || c.category]: res.budget } } });
      }
      toast("Categoria aggiornata");
    }
  } catch (err) { toast(failMsg(err)); }
  loadCatManage();
  refresh();
  return name;
}

/** Quanto puoi spendere nel mese (come nel Piano): entrate (con surplus/deficit se contato) − quanto metti da parte. */
function spendableFor(month, income) {
  if (!income) return null;
  const p = profile.plan?.[month];
  const save = p?.fixed ?? Math.round((income.base || 0) * (p?.rate ?? profile.plan_rate ?? 0) / 100);
  return (income.total ?? income.base ?? 0) - save;
}

function editCategory(c, month, others) {
  return new Promise((resolve) => {
    const dlg = $("catdlg");
    $("cd-title").textContent = c.category;
    $("cd-name").value = c.category;
    $("cd-budget").value = numIn(c.budget);
    // riferimento mentre cambi il budget: disponibile, quanto hanno le altre e se con questa cifra sfori
    const avail = spendableFor(month, loadCatManage.income);
    const rest = catManage.filter((x) => x.category !== c.category).reduce((a, x) => a + (x.budget || 0), 0);
    const showAvail = () => {
      if (avail == null) { $("cd-avail").textContent = ""; return; }
      const v = parseAmount($("cd-budget").value) || 0;
      const over = rest + v - avail;
      $("cd-avail").classList.toggle("neg", over > 0.005);
      $("cd-avail").textContent = over > 0.005
        ? `⚠️ Con ${eurB(v)} sfori di ${eurB(over)}: puoi spendere ${eurB(avail)} e le altre categorie hanno già ${eurB(rest)}.`
        : `Puoi spendere ${eurB(avail)} · le altre categorie hanno ${eurB(rest)} · per questa restano ${eurB(Math.max(0, avail - rest))}.`;
    };
    $("cd-budget").oninput = showAvail;
    showAvail();
    $("cd-month").textContent = month ? `(${month})` : "";
    $("cd-delete-box").hidden = true;
    $("cd-move").innerHTML = `<option value="">— scegli —</option>` + others.map((o) => `<option>${esc(o)}</option>`).join("");
    $("cd-delete").textContent = "Elimina";
    let deleting = false;
    $("cd-delete").onclick = (ev) => {
      ev.preventDefault();
      if (!deleting) {
        deleting = true;
        $("cd-delete-box").hidden = false;
        $("cd-delete-text").textContent = "Se ci sono spese in questa categoria (in qualunque mese), scegli dove spostarle. Poi premi Conferma.";
        $("cd-delete").textContent = "Conferma";
        return;
      }
      dlg.close("delete");
    };
    $("cd-copy").onclick = () => dlg.close("copy");
    dlg.onclose = () => {
      if (dlg.returnValue === "copy") return resolve({ action: "copy" });
      if (dlg.returnValue === "delete") return resolve({ action: "delete", moveTo: $("cd-move").value });
      if (dlg.returnValue === "ok") return resolve({ action: "save", name: $("cd-name").value.trim(), budget: parseAmount($("cd-budget").value) || 0 });
      resolve(null);
    };
    dlg.returnValue = "";
    dlg.showModal();
  });
}

// Copia il budget del mese scelto (tutte le categorie, oppure una sola) nei mesi dopo che scegli tu.
// Entrate e surplus/deficit non cambiano: solo i budget delle categorie.
async function copyBudgetToMonths(cat = null) {
  const from = budgetTarget?.sheet;
  if (!from) return toast("Questo mese non esiste ancora: salva prima il suo budget nel Piano.");
  const months = loadBudget.months || [];
  const i = months.findIndex((m) => m.sheet === from);
  const later = months.slice(i + 1).filter((m) => m.editable);
  if (!later.length) return toast(`Non ci sono mesi dopo ${from}`);
  $("cm-title").textContent = cat ? `Copia ${cat.category}` : `Copia il budget di ${from}`;
  $("cm-text").textContent = cat ? `Il budget di ${cat.category} a ${from} (${eurB(cat.budget || 0)}) va nei mesi che scegli.`
    : `Il budget di tutte le categorie di ${from} va nei mesi che scegli. Entrate e surplus/deficit restano come sono.`;
  $("cm-list").innerHTML = later.map((m, k) => `<li><label class="check"><input type="checkbox" value="${esc(m.sheet)}" ${k === 0 ? "checked" : ""}> ${esc(m.sheet)}</label></li>`).join("");
  const boxes = () => [...$("cm-list").querySelectorAll("input")];
  const sync = () => {
    const n = boxes().filter((b) => b.checked).length;
    $("cm-ok").disabled = !n;
    $("cm-ok").textContent = n ? `Copia in ${n} ${n === 1 ? "mese" : "mesi"}` : "Copia";
    $("cm-all").textContent = n === later.length ? "Togli tutti" : "Seleziona tutti";
  };
  $("cm-list").onchange = sync;
  $("cm-all").onclick = () => { const all = boxes().every((b) => b.checked); boxes().forEach((b) => (b.checked = !all)); sync(); };
  sync();
  const dlg = $("copymonths");
  dlg.returnValue = "";
  dlg.showModal();
  await new Promise((r) => (dlg.onclose = r));
  if (dlg.returnValue !== "ok") return;
  const targets = boxes().filter((b) => b.checked).map((b) => b.value);
  try {
    const r = await api("/api/budgets/copy", { method: "POST", body: { sheet: from, targets, category: cat?.category || null } });
    toast(`✓ Budget ${cat ? `di ${cat.category} ` : ""}copiato in ${r.months.length} ${r.months.length === 1 ? "mese" : "mesi"}`);
  } catch (err) { toast(failMsg(err)); }
}
$("cat-copy-all").addEventListener("click", () => copyBudgetToMonths());

$("cat-add").addEventListener("click", async () => {
  const res = await askNumber("Nuova categoria", "Scrivi il nome e il budget al mese.", 0, true);
  if (!res || !res.name) return;
  try {
    await api("/api/categories/add", { method: "POST", body: { name: res.name, budget: res.value, sheet: budgetTarget?.sheet } });
    toast(`Categoria ${res.name} creata`);
  } catch (err) { toast(failMsg(err)); }
  loadCatManage();
  refresh();
});

/** Finestrella con un importo (e, se withName, anche un nome). */
// Annulla/Elimina sono type="button": così Invio (anche "Vai" sulla tastiera dell'iPhone) vale come Salva/Crea
document.addEventListener("click", (e) => {
  const b = e.target.closest("dialog button[data-close]"); if (b) b.closest("dialog").close(b.dataset.close);
});

function askNumber(title, text, value, withName = false) {
  return new Promise((resolve) => {
    const dlg = $("numdlg");
    $("num-title").textContent = title;
    $("num-text").innerHTML = esc(text) + (withName ? `<input id="num-name" class="desc" placeholder="Nome" style="margin-top:10px">` : "");
    $("num-value").value = numIn(value);
    dlg.onclose = () => resolve(dlg.returnValue === "ok"
      ? { value: parseAmount($("num-value").value) || 0, name: withName ? $("num-name").value.trim() : null } : null);
    dlg.returnValue = "";
    dlg.showModal();
  });
}

// ================= VIAGGI =================

let currentTrip = null;
let tripData = null;

async function loadTripsCache() {
  try {
    tripsCache = (await api("/api/trips")).trips;
    store.set("trips", tripsCache);
  } catch {}
  return tripsCache;
}

const fmtRange = (a, b) => {
  if (!a) return "Nessuna spesa ancora";
  const f = (d) => new Date(d).toLocaleDateString(LOCALE, { day: "numeric", month: "short" });
  return a === b ? f(a) : `${f(a)} – ${f(b)}`;
};

async function loadTrips(opts = {}) {
  if (opts.trip) return showTrip(opts.trip);
  currentTrip = null;
  $("trips-list").hidden = false;
  $("trip-detail").hidden = true;
  await loadTripsCache();
  $("trip-cards").innerHTML = tripsCache.length ? tripsCache.map((t, i) => {
    const pct = t.budget > 0 ? Math.min(100, (t.total / t.budget) * 100) : 0;
    return `<div class="trip-card" data-i="${i}"><span class="emoji">✈️</span>
      <div><b>${esc(t.name)}</b><span class="meta">${fmtRange(t.from, t.to)} · ${t.count} ${t.count === 1 ? "spesa" : "spese"}</span></div>
      <span class="amt">${eur(t.total)}${t.budget ? `<br><span class="meta">di ${eurB(t.budget)}</span>` : ""}</span>
      ${t.budget ? `<div class="progress"><i class="${t.total > t.budget ? "over" : ""}" style="width:${pct}%"></i></div>` : ""}</div>`;
  }).join("") : `<p class="empty">Nessun viaggio. Premi "＋ Nuovo" per crearne uno.</p>`;
}

$("trip-cards").addEventListener("click", (e) => {
  const c = e.target.closest(".trip-card"); if (!c) return;
  showTrip(tripsCache[+c.dataset.i].name);
});
$("trip-new-btn").addEventListener("click", () => {
  $("trip-new").hidden = !$("trip-new").hidden;
  // copia categorie e budget da un viaggio che ne ha (il primo è il più recente)
  const withBudget = tripsCache.filter((t) => t.budget > 0 || t.categories?.some((c) => !c.virtual));
  $("trip-copy-row").hidden = !withBudget.length;
  $("trip-copy-from").innerHTML = `<option value="">Nessuno</option>` +
    withBudget.map((t) => `<option value="${esc(t.name)}">${esc(t.name)}${t.budget ? ` · ${eurB(t.budget)}` : ""}</option>`).join("");
  if (!$("trip-new").hidden) $("trip-name").focus();
});
$("trip-create").addEventListener("click", async () => {
  const name = $("trip-name").value.trim();
  if (!name) return $("trip-name").focus();
  try {
    const r = await api("/api/trips", { method: "POST", body: { name, copy_from: $("trip-copy-from").value || null } });
    $("trip-name").value = ""; $("trip-new").hidden = true;
    toast(`✓ Viaggio ${r.name} creato (anche in Excel)`);
    await loadTripsCache();
    showTrip(r.name);
  } catch (err) { toast(failMsg(err)); }
});
$("trip-name").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("trip-create").click(); } });

async function showTrip(name) {
  currentTrip = name;
  $("trips-list").hidden = true;
  $("trip-detail").hidden = false;
  try { tripData = await api("/api/trip?name=" + encodeURIComponent(name)); }
  catch (err) { toast(failMsg(err)); return loadTrips(); }
  // spese del viaggio ancora sul telefono (Mac spento): contano già nei totali
  const tq = queue().filter((e) => e.trip === name).map((e) => ({ ...e, queued: true, trip: undefined }));
  if (tq.length) {
    tripData = JSON.parse(JSON.stringify(tripData));
    tripData.transactions = [...tq, ...tripData.transactions];
    const ts = tripData.summary;
    for (const t of tq) {
      let c = ts.categories.find((x) => !x.virtual && lc(x.category) === lc(t.category))
        || ts.categories.find((x) => x.virtual);
      if (!c) { c = { category: "Senza categoria", budget: 0, total: 0, left: 0, virtual: true }; ts.categories.push(c); }
      c.total = r2(c.total + t.amount); c.left = r2((c.budget || 0) - c.total);
      ts.total = r2(ts.total + t.amount); ts.count = (ts.count || 0) + 1;
      if (!ts.from || t.date < ts.from) ts.from = t.date;
      if (!ts.to || t.date > ts.to) ts.to = t.date;
    }
  }
  const s = tripData.summary;
  $("trip-title").textContent = "✈️ " + s.name;
  $("trip-cat-add").hidden = tripData.free_slots <= 0;
  $("trip-dates").textContent = `${fmtRange(s.from, s.to)} · ${s.count} ${s.count === 1 ? "spesa" : "spese"}`;
  const left = s.budget - s.total;
  $("trip-hero").innerHTML = s.budget > 0 ? `
      <p class="big-label">${left >= 0 ? "Ti restano per il viaggio" : "Hai superato il budget del viaggio di"}</p>
      <div class="big-num ${left < 0 ? "neg" : ""}">${eur(Math.abs(left))}</div>
      <div class="progress"><i class="${left < 0 ? "over" : ""}" style="width:${Math.min(100, (s.total / s.budget) * 100)}%"></i></div>
      <div class="meta"><span>Speso ${eur(s.total)} di ${eurB(s.budget)}</span></div>`
    : `<p class="big-label">Speso nel viaggio</p><div class="big-num">${eur(s.total)}</div>
      <div class="meta"><span>Imposta un budget toccando le categorie qui sotto.</span></div>`;
  $("trip-cats").innerHTML = s.categories.map(catRow).join("");
  const txs = tripData.transactions;
  $("trip-list").innerHTML = txs.length ? txs.map((t, i) => txRow(t, i)).join("")
    : `<li class="empty" style="display:block">Ancora nessuna spesa in questo viaggio.</li>`;
}

$("trip-list").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-i]"); if (!li) return;
  const t = tripData.transactions[+li.dataset.i];
  openDetail({ ...t, trip: undefined }, tripData.categories, true, () => { showTrip(currentTrip); loadTripsCache(); }, currentTrip);
});
$("trip-cats").addEventListener("click", async (e) => {
  const li = e.target.closest("li[data-cat]"); if (!li) return;
  const c = tripData.summary.categories.find((x) => x.category === li.dataset.cat);
  if (!c || c.virtual) return;
  const res = await editTripCategory(c);
  if (!res) return;
  try {
    if (res.action === "delete") {
      const r = await api("/api/trips/delete-category", { method: "POST", body: { trip: currentTrip, name: c.category, move_to: res.moveTo || null } });
      toast(`Categoria eliminata${r?.moved ? ` · ${r.moved} spese spostate in ${res.moveTo}` : ""}`);
    } else {
      if (res.budget === c.budget) return;
      await api("/api/trips/budget", { method: "PUT", body: { trip: currentTrip, category: c.category, budget: res.budget } });
    }
    showTrip(currentTrip);
    loadTripsCache();
  } catch (err) { toast(failMsg(err)); }
});

// Finestra di una categoria del viaggio: cambia il budget oppure elimina (le spese si spostano in un'altra categoria).
function editTripCategory(c) {
  return new Promise((resolve) => {
    const dlg = $("tcdlg");
    const others = tripData.categories.filter((x) => lc(x) !== lc(c.category));
    const n = tripData.transactions.filter((t) => lc(t.category) === lc(c.category)).length;
    $("tc-title").textContent = c.category;
    $("tc-text").textContent = `Quanto vuoi spendere per ${c.category.toLowerCase()} in questo viaggio?`;
    $("tc-budget").value = numIn(c.budget);
    $("tc-delete-box").hidden = true;
    $("tc-move").innerHTML = `<option value="">— lasciale senza categoria —</option>` + others.map((o) => `<option>${esc(o)}</option>`).join("");
    $("tc-delete").textContent = "Elimina";
    let deleting = false;
    $("tc-delete").onclick = (ev) => {
      ev.preventDefault();
      if (!deleting) {
        deleting = true;
        $("tc-delete-box").hidden = false;
        $("tc-move").closest("label").hidden = !n;
        $("tc-delete-text").textContent = n ? `In questa categoria ci sono ${n} ${n === 1 ? "spesa" : "spese"}: scegli dove spostarle, poi premi Conferma.`
          : "Nessuna spesa in questa categoria. Premi Conferma per eliminarla.";
        $("tc-delete").textContent = "Conferma";
        return;
      }
      dlg.close("delete");
    };
    dlg.onclose = () => {
      if (dlg.returnValue === "delete") return resolve({ action: "delete", moveTo: $("tc-move").value });
      if (dlg.returnValue === "ok") return resolve({ action: "save", budget: parseAmount($("tc-budget").value) || 0 });
      resolve(null);
    };
    dlg.returnValue = "";
    dlg.showModal();
  });
}
$("trip-cat-add").addEventListener("click", async () => {
  const res = await askNumber("Nuova categoria", `Nome e budget per il viaggio ${currentTrip} (il budget puoi lasciarlo a 0).`, 0, true);
  if (!res?.name) return;
  try {
    const r = await api("/api/trips/category", { method: "POST", body: { trip: currentTrip, name: res.name, budget: res.value || 0 } });
    toast(`Categoria ${r.name} aggiunta al viaggio`);
    showTrip(currentTrip);
    loadTripsCache();
  } catch (err) { toast(failMsg(err)); }
});
$("trip-copy-btn").addEventListener("click", async () => {
  const others = tripsCache.filter((t) => t.name !== currentTrip);
  if (!others.length) return toast("Non ci sono altri viaggi da cui copiare");
  $("copy-src").innerHTML = others.map((t) => `<option value="${esc(t.name)}">${esc(t.name)}${t.budget ? ` · ${eurB(t.budget)}` : ""}</option>`).join("");
  const dlg = $("copydlg");
  dlg.returnValue = "";
  dlg.showModal();
  await new Promise((r) => (dlg.onclose = r));
  if (dlg.returnValue !== "ok") return;
  try {
    const r = await api("/api/trips/copy-budget", { method: "POST", body: { trip: currentTrip, source: $("copy-src").value } });
    toast(`✓ Copiate ${r.copied} categorie da ${$("copy-src").value}`);
    showTrip(currentTrip);
    loadTripsCache();
  } catch (err) { toast(failMsg(err)); }
});
$("trip-back").addEventListener("click", () => loadTrips());
$("trip-rename").addEventListener("click", async () => {
  if (!online) return toast("Per cambiare il nome serve il Mac acceso");
  const old = currentTrip;
  const name = await askTripName(old);
  if (!name) return;
  try {
    const r = await api("/api/trips/rename", { method: "POST", body: { name: old, new_name: name } });
    // spese del viaggio ancora sul telefono: vanno nel viaggio col nome nuovo
    setQueue(queue().map((e) => (e.trip === old ? { ...e, trip: r.name } : e)));
    localStorage.removeItem(K.trip(old));
    toast(`✓ Ora il viaggio si chiama ${r.name}`);
    await loadTripsCache();
    showTrip(r.name);
    refresh();
  } catch (err) { toast(failMsg(err)); }
});
$("trip-add").addEventListener("click", async () => {
  await loadTripsCache();
  openAdd({ trip: currentTrip, onDone: () => showTrip(currentTrip) });
});
$("trip-delete").addEventListener("click", async () => {
  if (!(await askConfirm(`Eliminare il viaggio ${currentTrip}?`, "Spariscono il suo foglio Excel, le sue spese e le righe nei mesi. Non si può annullare."))) return;
  try {
    await api("/api/trips/delete", { method: "POST", body: { name: currentTrip } });
    toast("Viaggio eliminato");
    refresh();
    loadTrips();
  } catch (err) { toast(failMsg(err)); }
});

// ================= avvio =================

window.addEventListener("online", () => { flushQueue(); refresh(); });
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return savePlan();  // chiudi l'app mentre scrivi: salvo subito
  flushQueue();
  setTimeout(warmOffline, 3000);
  // rientrando nell'app (es. dopo una modifica in Excel) ricarico quello che stai guardando
  if (view === "home") refresh();
  else if (view === "history") (histMode === "year" ? loadYear() : monthData && showMonth(monthData.summary.sheet, true));
  else if (view === "budget" && budgetMode === "sav") loadSavings();
  else if (view === "trips") currentTrip ? showTrip(currentTrip) : loadTrips();
});
setInterval(flushQueue, 30000);

enableSwipe($("home-recent"), (li) => {
  const t = homeRows[+li.dataset.i];
  return t && !(t.trip && t.sheet && !t.queued) ? { t, after: refresh } : null;
});
enableSwipe($("cat-tx"), (li) => {
  const t = catFlat[+li.dataset.i];
  return t && !t.trip ? { t, after: loadCat } : null;
});
enableSwipe($("month-list"), (li) => {
  const t = monthFlat[+li.dataset.i];
  return t && !t.trip ? { t, after: () => showMonth(monthData.summary.sheet, true) } : null;
});
enableSwipe($("trip-list"), (li) => {
  const t = tripData?.transactions[+li.dataset.i];
  return t ? { t, trip: currentTrip, after: () => { showTrip(currentTrip); loadTripsCache(); } } : null;
});

$("desc-list").innerHTML = "";
renderStatus();
if (!openFromLink(true)) go((location.hash || "#" + prefs.start).slice(1));
window.__appStarted = true;
checkVersion();
$("boot")?.remove();
window.__diag?.("app partita · online " + online);
offlineStatus().then((st) => window.__diag?.("stato offline all'avvio: " + JSON.stringify(st)));
sendDiag();
refresh().then(() => {
  flushQueue();
  $("desc-list").innerHTML = (data?.descriptions || []).map((s) => `<option value="${esc(s)}">`).join("");
  setTimeout(warmOffline, 3000);  // dopo la prima schermata, per non rallentarla
});
loadQuick();
loadTripsCache();
loadOfflinePack();
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch((err) => window.__diag?.("registrazione sw fallita: " + err));
  // l'app si apre dalla copia salvata: quando arriva una versione nuova (sw nuovo attivo) ricarico una volta
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloaded || !$("sheet").hidden) return;  // primo avvio, o stai scrivendo una spesa
    reloaded = true;
    window.__diag?.("versione nuova: ricarico");
    location.reload();
  });
}
// chiedo a iOS di non cancellare la copia dell'app e dei dati per fare spazio
navigator.storage?.persist?.().then((ok) => window.__diag?.("archiviazione persistente: " + (ok ? "sì" : "no"))).catch(() => {});
