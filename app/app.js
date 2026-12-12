import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";
import { makeCatalog, parseDay, planFor, applyProfile, HAUPTBLOECKE, mergeCatalog, throwCount } from "../src/planungssprache.js";
import { readWorkbook, isoDay, TAGE } from "../src/excel.js";
import { DEFAULT_ARTEN, classify, parseTermin, mergeRuns } from "../src/saison.js";

const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const $app = document.getElementById("app");
const $who = document.getElementById("who");
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const toast = (t) => { const el = document.getElementById("toast"); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 3500); };
const dShort = (iso) => { const d = new Date(iso + "T12:00:00"); return `${TAGE[(d.getDay() + 6) % 7]} ${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.`; };
const RATE = ["leicht", "ok", "fordernd", "schwer", "am Limit"];
// Ab KW 45/2026: Belastungsskala 1–10; ältere Tage behalten die Skala 1–5
const SCALE10_FROM = "2026-11-02";
const RATE10 = [null, "sehr leicht", "leicht", "moderat", "etwas anstrengend", "anstrengend", "", "sehr anstrengend", "", "", "maximal"];
const RATED10 = new Set(["Sprünge", "Sprint", "Tempoläufe", "Ausdauer", "Zirkel"]); // Blockbewertung; Kraft Langhantel und Spezielle Kraft je Übung
const scaleOf = (iso) => (iso >= SCALE10_FROM ? 10 : 5);
const rateLabel = (v, sc) => v == null ? "" : sc === 10 ? `${v}/10${RATE10[v] ? " · " + RATE10[v] : ""}` : `${v} · ${RATE[v - 1]}`;
const rateColor = (v, sc) => sc === 10 ? (v <= 2 ? 1 : v <= 3 ? 2 : v <= 5 ? 3 : v <= 7 ? 4 : 5) : v;
const dot = (v, sc = 5) => v == null ? "" : `<span class="pill" style="background:var(--r${rateColor(v, sc)});color:${rateColor(v, sc) === 3 ? "#1d2320" : "#fff"}">${esc(rateLabel(v, sc))}</span>`;
const CHIPS_TECHNIK = ["müde", "unkonzentriert", "Technik gut umgesetzt", "powervoll", "Spaß gehabt"];
const CHIPS_NEBEN = ["wenig Schlaf", "Schule/Prüfung", "Ärger", "unglücklich", "kein Bock", "Alles supi!"];
const WD = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const isoDow = (iso) => ((new Date(iso + "T12:00:00").getDay() + 6) % 7) + 1;
const seesDay = (person, iso) => !person?.training_days?.length || person.training_days.includes(isoDow(iso));
const daysText = (d) => (d?.length ? d.slice().sort().map((x) => WD[x - 1]).join(", ") : "alle Tage");
const STATUS = ["fit", "müde", "gestresst", "Muskelkater"];
const ABSENCE = ["krank", "verletzt", "Urlaub", "Schule", "Sonstiges"];
const HEALTH = new Set(["krank", "verletzt"]);
// Kennzeichnung eines Eintrags für Trainer-Ansichten: Abwesenheit oder Befinden
const entryPills = (e) => e.absence ? `<span class="pill ${HEALTH.has(e.absence) ? "bad" : ""}">${esc(e.absence)}</span>`
  : (e.befinden?.length ? e.befinden : [e.status]).map((v) => v === "fit" ? `<span class="pill ok">fit</span>` : `<span class="pill ${HEALTH.has(v) ? "bad" : "warn"}">${esc(v)}</span>`).join(" ");
const SKIP_REASONS = ["Zeit", "Platz/Gerät", "passte heute nicht", "Sonstiges"];
const SET_RATED = new Set(["Spezielle Würfe"]); // zusätzlich zu allen Blöcken mit Doku „Set“

let catalog = null;
async function cat() {
  if (!catalog) catalog = makeCatalog(await (await fetch("../data/uebungskatalog.json")).json());
  return catalog;
}

// ───────────── Anmeldung ─────────────
async function start() {
  const { data: { session } } = await sb.auth.getSession();
  // Nur bei echtem Wechsel neu laden: Supabase meldet SIGNED_IN auch beim Wiederherstellen einer bestehenden Sitzung
  const hadSession = !!session;
  sb.auth.onAuthStateChange((ev) => {
    if (ev === "SIGNED_OUT" && hadSession) location.reload();
    if (ev === "SIGNED_IN" && !hadSession) location.reload();
  });
  if (!session) return showLogin();
  const { data: me, error } = await sb.from("people").select("*").eq("id", session.user.id).maybeSingle();
  $who.innerHTML = `<span>${esc(me?.name || session.user.email)}</span><button id="pwset">Passwort</button><button id="logout">Abmelden</button>`;
  document.getElementById("logout").onclick = () => sb.auth.signOut();
  document.getElementById("pwset").onclick = showPasswordForm;
  if (error) return ($app.innerHTML = `<div class="card"><p>Fehler beim Laden: ${esc(error.message)}</p></div>`);
  if (!me || !me.active) return showPending(session.user);
  if (me.role === "athletin") return athleteView(me);
  return trainerView(me);
}

function showLogin() {
  $app.innerHTML = `<div class="card" style="max-width:460px">
    <h1 id="lt">Anmelden</h1>
    <form id="lf" style="display:grid;gap:10px">
      <input id="email" type="email" required autocomplete="email" placeholder="E-Mail">
      <input id="pw" type="password" required minlength="8" autocomplete="current-password" placeholder="Passwort (mind. 8 Zeichen)">
      <button class="btn" id="lb">Anmelden</button>
    </form>
    <p class="small"><a href="#" id="toggle">Neu hier? Konto anlegen</a></p>
    <p class="small muted" id="lmsg"></p>
    <p class="small muted">Passwort vergessen? Dein Trainer setzt dir ein neues; deine Einträge bleiben erhalten.</p></div>`;
  let mode = "login";
  const $msg = document.getElementById("lmsg");
  document.getElementById("toggle").onclick = (e) => {
    e.preventDefault(); mode = mode === "login" ? "signup" : "login";
    document.getElementById("lt").textContent = mode === "login" ? "Anmelden" : "Konto anlegen";
    document.getElementById("lb").textContent = mode === "login" ? "Anmelden" : "Konto anlegen";
    document.getElementById("pw").autocomplete = mode === "login" ? "current-password" : "new-password";
    e.target.textContent = mode === "login" ? "Neu hier? Konto anlegen" : "Schon ein Konto? Anmelden";
    $msg.textContent = "";
  };
  document.getElementById("lf").onsubmit = async (e) => {
    e.preventDefault();
    const email = document.getElementById("email").value.trim(), password = document.getElementById("pw").value;
    $msg.textContent = "…";
    const { data, error } = mode === "login"
      ? await sb.auth.signInWithPassword({ email, password })
      : await sb.auth.signUp({ email, password });
    if (error) {
      $msg.textContent = /invalid login/i.test(error.message) ? "E-Mail oder Passwort stimmt nicht." : /already registered/i.test(error.message) ? "Diese E-Mail hat schon ein Konto. Bitte anmelden." : `Das hat nicht geklappt: ${error.message}`;
      return;
    }
    if (!data.session) { $msg.textContent = "Konto angelegt, aber noch nicht aktiv: In Supabase muss „Confirm email“ ausgeschaltet sein."; return; }
    location.reload();
  };
}

function showPasswordForm() {
  const box = document.createElement("div");
  box.className = "card"; box.style.maxWidth = "460px";
  box.innerHTML = `<h2>Passwort festlegen</h2><form id="pwf" class="row"><input id="npw" type="password" minlength="8" required autocomplete="new-password" placeholder="Neues Passwort (mind. 8 Zeichen)" style="flex:1"><button class="btn">Speichern</button></form>`;
  $app.prepend(box);
  box.querySelector("form").onsubmit = async (e) => {
    e.preventDefault();
    const { error } = await sb.auth.updateUser({ password: box.querySelector("#npw").value });
    if (error) return toast("Nicht gespeichert: " + error.message);
    toast("Passwort gespeichert"); box.remove();
  };
}

function showPending(user) {
  $app.innerHTML = `<div class="card" style="max-width:560px">
    <h1>Fast geschafft</h1>
    <p>Du bist angemeldet, aber noch nicht freigeschaltet. Schick deinem Trainer diesen Code:</p>
    <p><code id="uid">${esc(user.id)}</code></p>
    <div class="row"><button class="btn ghost" id="copy">Code kopieren</button></div>
  </div>`;
  document.getElementById("copy").onclick = async () => {
    try { await navigator.clipboard.writeText(user.id); toast("Kopiert"); } catch { getSelection().selectAllChildren(document.getElementById("uid")); }
  };
}

// ───────────── Athletin ─────────────
async function athleteView(me) {
  if (!me.consent_app_at) return consentScreen(me);
  const today = isoDay(new Date());
  const { data: units, error } = await sb.from("units").select("id,date,slot,kw,phase,week_hint,free,day_note").order("date", { ascending: false }).order("slot").limit(60);
  if (error) return ($app.innerHTML = `<div class="card">${esc(error.message)}</div>`);
  const { data: diaries } = await sb.from("diary_entries").select("unit_id,day_rating,absence").eq("athlete_id", me.id);
  const done = new Map((diaries || []).map((d) => [d.unit_id, d.day_rating != null || !!d.absence]));
  const cls = (id) => (done.has(id) ? (done.get(id) ? "done" : "part") : "");
  if (!units.length) return ($app.innerHTML = `<div class="card"><h2>Noch kein Training freigegeben</h2><p class="muted">Sobald dein Trainer den nächsten Tag freigibt, erscheint er hier.</p></div>`);
  let cur = units.find((u) => u.date === today) || units.find((u) => u.date <= today) || units[units.length - 1];
  let mode = "Training";
  const seg = () => `<div class="seg" role="tablist">${["Training", "Saison"].map((m) => `<button role="tab" aria-selected="${m === mode}" data-mode="${m}">${m}</button>`).join("")}</div>`;
  const wireSeg = () => $app.querySelectorAll(".seg button").forEach((b) => (b.onclick = () => { mode = b.dataset.mode; draw(); }));
  const draw = async () => {
    if (mode === "Saison") {
      $app.innerHTML = `${seg()}<div id="szhost"></div>`; wireSeg();
      return saisonView(document.getElementById("szhost"), me, { toTraining: (u) => { const t = units.find((x) => x.id === u.id) || units.find((x) => x.date === u.date); if (t) cur = t; mode = "Training"; draw(); window.scrollTo(0, 0); } });
    }
    $app.innerHTML = `${seg()}<div class="days" role="group" aria-label="Trainingstag">${units.slice().reverse().map((u) => `<button data-id="${u.id}" aria-pressed="${u.id === cur.id}" class="${u.free ? "free" : cls(u.id)}${u.date === today ? " today" : ""}">${dShort(u.date)}${u.slot === 2 ? " E2" : ""}<small>${u.free ? (u.date === today ? "heute frei" : "frei") : u.date === today ? "heute" : u.date > today ? "Vorschau" : "KW " + (u.kw ?? "")}</small></button>`).join("")}</div><div class="row" style="justify-content:flex-end"><button type="button" class="btn ghost small-btn" id="totoday">← zurück zu heute</button><button type="button" class="btn ghost small-btn" id="mymax">Meine Maximalwerte</button></div><div id="maxbox" hidden></div><div id="day"></div>`;
    // Leiste so scrollen, dass der gewählte Tag sichtbar bleibt (nicht immer zurück auf heute)
    const bar = $app.querySelector(".days"), sel = bar.querySelector('[aria-pressed="true"]');
    bar.scrollLeft = sel ? sel.offsetLeft - bar.offsetLeft - (bar.clientWidth - sel.offsetWidth) / 2 : bar.scrollWidth;
    const tu = units.find((u) => u.date === today);
    const $th = document.getElementById("totoday");
    if (tu && tu.id !== cur.id) $th.onclick = () => { cur = tu; draw(); }; else $th?.remove?.();
    $app.querySelectorAll(".days button").forEach((b) => (b.onclick = () => { cur = units.find((u) => u.id === +b.dataset.id); draw(); }));
    document.getElementById("mymax").onclick = () => myMax(me);
    wireSeg();
    if (cur.free) return freeDay(me, cur);
    await dayForm(me, cur, (rated) => {
      done.set(cur.id, rated);
      const b = $app.querySelector(`.days button[data-id="${cur.id}"]`); if (b) b.className = cls(cur.id);
    });
  };
  draw();
}

// Mehrere Satzgruppen untereinander: „2×10 (70 %) · 70 kg + 2×5 (80 %) · 80 kg“ → zwei Zeilen
const doseHTML = (d) => `<span class="dlw">${String(d || "").split(" + ").map((x) => `<span class="dl">${esc(x)}</span>`).join("")}</span>`;

// Ist-Vorbelegung aus der Dosierung ohne Prozentangabe: "4×10 (75 %) · 65 kg" → "4×10"
const istOf = (dose) => String(dose || "").split(" · ")[0].replace(/\s*\(\d+(?:,\d+)? %\)/g, "");

// Kleine Verlaufskurve (auch im Trainer-Reiter Maximalkraft)
const kgTxt = (v) => String(v).replace(".", ",");
function sparkSVG(h) {
  if (h.length < 2) return "";
  const vs = h.map((x) => x.value), lo = Math.min(...vs), hi = Math.max(...vs), w = 64, ht = 18;
  const pts = h.map((x, i) => `${(i / (h.length - 1)) * (w - 4) + 2},${hi === lo ? ht / 2 : ht - 2 - ((x.value - lo) / (hi - lo)) * (ht - 4)}`);
  return `<svg class="spark" viewBox="0 0 ${w} ${ht}" width="${w}" height="${ht}" aria-hidden="true"><polyline points="${pts.join(" ")}" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="${pts.at(-1).split(",")[0]}" cy="${pts.at(-1).split(",")[1]}" r="2.2" fill="currentColor"/></svg>`;
}
// Athletin: eigene Maximalwerte auf- und zuklappen
async function myMax(me) {
  const $b = document.getElementById("maxbox");
  if (!$b.hidden) { $b.hidden = true; return; }
  $b.hidden = false; $b.innerHTML = `<div class="card"><p class="muted">Lädt …</p></div>`;
  const [{ data: tests }, catalog] = await Promise.all([sb.from("tests").select("exercise_name,date,value,confirmed").eq("athlete_id", me.id).eq("test_type", "1RM").order("date"), cat()]);
  const H = new Map(); for (const t of tests || []) if (t.exercise_name) (H.get(t.exercise_name) || H.set(t.exercise_name, []).get(t.exercise_name)).push({ ...t, value: Number(t.value) });
  for (const h of H.values()) h.sort((x, y) => String(x.date).localeCompare(String(y.date)));
  const order = new Map((catalog?.entries || []).map((e, i) => [e.name, i]));
  const exs = [...H.keys()].sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999) || a.localeCompare(b, "de"));
  const yy = (d) => `${dShort(d).slice(3)}${String(d).slice(2, 4)}`;
  $b.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between"><h3>Meine Maximalwerte</h3><button type="button" class="btn ghost small-btn" id="maxclose">schließen</button></div>
    ${exs.length ? `<div class="maxlist">${exs.map((x) => { const h = H.get(x), l = h.at(-1), p = h.at(-2), d = p ? l.value - p.value : null;
      const cls = d == null ? "" : d > 0 ? "up" : d < 0 ? "down" : "same";
      return `<div class="maxrow"><span class="mx-n">${esc(x)}</span><span class="mx-v">${kgTxt(l.value)} kg${l.confirmed ? "" : ' <span class="pill warn" title="vom Trainer noch nicht bestätigt">?</span>'}</span>
        <span class="mx-d ${cls}">${d == null ? "erster Test" : `${d > 0 ? "▲ +" : d < 0 ? "▼ " : "= "}${kgTxt(+d.toFixed(1))} kg`}</span><span class="mx-t small muted">${yy(l.date)}</span><span class="${cls}">${sparkSVG(h)}</span></div>`; }).join("")}</div>
      <p class="small muted">Aus diesen Werten berechnet die App deine Gewichte (z. B. 75 % von 100 kg = 75 kg, auf 2,5 kg gerundet).</p>` : `<p class="muted">Noch keine Testwerte.</p>`}</div>`;
  document.getElementById("maxclose").onclick = () => ($b.hidden = true);
}

// Trainingsfreier Tag: kein Formular, dafür Erholungstipp und Rückblick auf die eigene Woche
const FREE_TIPS = [
  ["Schlaf", "Heute 30 Minuten früher ins Bett – im Schlaf passiert die Anpassung ans Training."],
  ["Trinken", "Über den Tag verteilt Wasser oder Tee, ruhig 2 Liter."],
  ["Locker bewegen", "Spaziergang oder entspanntes Radfahren bringen die Durchblutung in Gang, ohne zu belasten."],
  ["Mobi light", "10 Minuten Hüfte, Brustwirbelsäule und Schultern mobilisieren – ganz ohne Anstrengung."],
  ["Essen", "Eiweiß und Kohlenhydrate füllen die Speicher für die nächste Einheit."],
  ["Kopf frei", "Zeit mit Freunden, Familie oder einem Hobby – Abstand gehört dazu."],
  ["Rückblick", "Was ist dir diese Woche im Training richtig gut gelungen? Merk es dir für den nächsten Wettkampf."],
  ["Muskelkater", "Wärme und lockere Bewegung tun gut, Dehnen nur sanft."],
];
async function freeDay(me, unit) {
  const $d = document.getElementById("day");
  const n = Math.floor(new Date(unit.date + "T12:00:00").getTime() / 864e5) % FREE_TIPS.length, [tt, tx] = FREE_TIPS[n];
  const from = isoDay(new Date(new Date(unit.date + "T12:00:00").getTime() - 7 * 864e5));
  const { data: es } = await sb.from("diary_entries").select("day_rating,scale,absence,units!inner(date,free)").eq("athlete_id", me.id).gte("units.date", from).lt("units.date", unit.date);
  const trained = (es || []).filter((e) => !e.absence && !e.units?.free), r10 = trained.filter((e) => e.scale === 10 && e.day_rating != null).map((e) => e.day_rating);
  const avg = r10.length ? (r10.reduce((a, b) => a + b, 0) / r10.length).toFixed(1).replace(".", ",") : null;
  $d.innerHTML = `<div class="card freecard">
      <div class="free-head"><svg viewBox="0 0 48 48" width="44" height="44" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="var(--accent-soft)"/><path d="M30 14a11 11 0 1 0 4 15 9 9 0 0 1-4-15z" fill="var(--accent)"/></svg>
      <div><h2>Trainingsfrei</h2><p class="muted">${dShort(unit.date)}${unit.day_note ? " · " + esc(unit.day_note) : ""}</p></div></div>
      <p><b>Erholung ist Teil des Trainings.</b> Heute gibt es nichts zu dokumentieren.</p>
      <div class="free-tip"><span class="small muted">Tipp für heute</span><b>${esc(tt)}</b><span>${esc(tx)}</span></div>
      ${trained.length ? `<div class="free-week"><span class="small muted">Deine letzten 7 Tage</span><div class="row"><span class="pill ok">${trained.length} ${trained.length === 1 ? "Einheit" : "Einheiten"} dokumentiert</span>${avg ? `<span class="pill">Ø Tag gesamt ${avg}/10</span>` : ""}</div></div>` : ""}
    </div>`;
}

async function dayForm(me, unit, onSaved) {
  const $d = document.getElementById("day");
  const [{ data: lines }, { data: entry }, { data: cal }, { data: tests }] = await Promise.all([
    sb.from("plan_lines").select("*").eq("unit_id", unit.id),
    sb.from("diary_entries").select("*, diary_items(*)").eq("athlete_id", me.id).eq("unit_id", unit.id).maybeSingle(),
    sb.from("calendar_entries").select("*").lte("date_from", unit.date).gte("date_to", unit.date),
    sb.from("tests").select("exercise_name,value,date").eq("athlete_id", me.id).eq("test_type", "1RM").order("date", { ascending: false }),
  ]);
  const { data: devs } = await sb.from("deviations").select("*").eq("athlete_id", me.id).eq("unit_id", unit.id);
  const rm0 = {}, rmDate = {}; for (const t of tests || []) if (t.exercise_name && !(t.exercise_name in rm0)) { rm0[t.exercise_name] = Number(t.value); rmDate[t.exercise_name] = t.date; }
  const items0 = (lines || []).map((l) => ({ ...l.parsed, lineId: l.id, pos: l.position ?? l.parsed.pos, block: l.block }))
    .sort((a, b) => (a.pos ?? 99) - (b.pos ?? 99));
  const { data: prof } = me.profile_code ? await sb.from("profiles").select("*").eq("code", me.profile_code).maybeSingle() : { data: null };
  const pr = applyProfile(items0, prof, me.sex);
  const adj = applyDeviations(pr.items, rm0, devs || []);
  const plan = planFor(me.name, adj.items, adj.rm);
  const prev = new Map((entry?.diary_items || []).map((i) => [`${i.plan_line_id}|${i.actual?.name || ""}|${i.actual?.set || ""}`, i]));
  const bef0 = (entry?.befinden || []).filter((v) => STATUS.includes(v));
  const st = { absence: new Set(entry?.absence ? [entry.absence] : []), befinden: new Set(bef0.length ? bef0 : ["fit"]), day: entry?.day_rating ?? null, chips: new Set(entry?.chips || []), note: entry?.note || "", items: new Map() };

  // Blöcke in Planreihenfolge bündeln
  const blocks = [];
  for (const e of plan) { const l = blocks[blocks.length - 1]; if (l && l.block === e.block) l.items.push(e); else blocks.push({ block: e.block, doku: e.doku, items: [e] }); }
  const pills = [...(cal || []).map((c) => `<span class="pill ${c.kind === "Feiertag" ? "bad" : c.kind === "Schulferien" ? "warn" : "ok"}">${esc(c.title)}</span>`),
    unit.week_hint ? `<span class="pill">${esc(unit.week_hint)}</span>` : ""].join("");

  const sc = scaleOf(unit.date);
  const rateHTML = (key, val) => sc === 10
    ? `<div class="rate r10" data-key="${key}">${RATE10.map((r, v) => v === 0 ? "" : `<button type="button" data-v="${v}" style="--rc:var(--r${rateColor(v, 10)})" aria-pressed="${val === v}" title="${r || v}" aria-label="${v} ${r}">${v}</button>`).join("")}<span class="rlabel">${rateLabel(val, 10)}</span></div>`
    : `<div class="rate" data-key="${key}">${RATE.map((r, i) => `<button type="button" data-v="${i + 1}" aria-pressed="${val === i + 1}" title="${r}" aria-label="${i + 1} ${r}">${i + 1}</button>`).join("")}<span class="rlabel">${val ? RATE[val - 1] : ""}</span></div>`;
  const blockRated = (b) => sc === 10 ? RATED10.has(b.block) : b.doku === "Set" || SET_RATED.has(b.block);
  const chipHTML = (key, list, sel) => `<div class="chips" data-key="${key}">${list.map((c) => `<button type="button" data-v="${esc(c)}" aria-pressed="${sel.has(c)}">${esc(c)}</button>`).join("")}</div>`;

  let html = `<div class="row"><h2>${dShort(unit.date)}${unit.slot === 2 ? " · Einheit 2" : ""}</h2>${unit.date > isoDay(new Date()) ? '<span class="pill warn">Vorschau</span>' : ""}${pills}</div>`;
  if (adj.notes.length) html += `<div class="card adj"><h3>Für dich angepasst</h3>${adj.notes.map((n) => `<p>${esc(n)}</p>`).join("")}</div>`;
  html += `<div class="card"><h3>Heute nicht im Training?</h3>${chipHTML("absence", ABSENCE, st.absence)}<p class="small muted absent-only">Grund gewählt: Der Plan ist ausgeblendet. Bei Bedarf kurz kommentieren und speichern.</p></div>`;
  html += `<div class="card train"><h3>Wie geht's dir?</h3>${chipHTML("status", STATUS, st.befinden)}</div>`;
  blocks.forEach((b, bi) => {
    const skk = `${b.items[0].lineId}|SKIP:${b.block}|`, sk0 = prev.get(skk)?.actual;
    html += `<section class="blk train${sk0?.skip ? " skipped" : ""}" data-skipkey="${esc(skk)}" data-lines="${b.items.map((x) => x.lineId).join(",")}"><h3><span>${esc(b.block)} <small>${b.doku === "je Übung" ? "je Übung bewerten" : blockRated(b) ? "als Block bewerten" : b.doku === "Würfe" ? "Würfe eintragen" : "abhaken"}</small></span><button type="button" class="skipbtn" aria-pressed="${!!sk0?.skip}">✕ nicht gemacht</button></h3>
      <div class="item skipbox"><span class="small muted">Warum?</span>${chipHTML("s:" + skk, SKIP_REASONS, new Set(sk0?.reason ? [sk0.reason] : []))}<input data-skipnote="${esc(skk)}" placeholder="Kurz-Kommentar (freiwillig)" value="${esc(sk0?.note || "")}"></div>`;
    b.items.forEach((e, ii) => {
      const key = `${e.lineId}|${e.name}|`;
      const old = prev.get(key);
      const sk1 = old?.actual?.skip;
      html += `<div class="item${sk1 ? " iskipped" : ""}" data-ikey="${esc(key)}"><div class="ihead"><span class="iname">${e.replaced ? `<span class="tag">statt ${esc(e.replaced)}</span>` : ""}${esc(e.name)}</span><span class="idose">${doseHTML(e.dose)}<button type="button" class="iskip" aria-pressed="${!!sk1}" title="Übung nicht gemacht" aria-label="${esc(e.name)} nicht gemacht">✕</button></span></div>
        <div class="iskipbox"><span class="small">nicht gemacht</span><input data-iskipnote="${esc(key)}" placeholder="Warum? (Kommentar)" value="${esc(sk1 ? old?.actual?.note || "" : "")}"></div>`;
      if (e.detail || e.note) html += `<div class="idetail">${esc([e.detail, e.note].filter(Boolean).join(" · "))}</div>`;
      if (e.pauses) html += `<div class="idetail pause">Pause: ${esc(e.pauses)}</div>`;
      if (b.doku === "je Übung" && !e.test && rm0[e.name] != null && /%/.test(e.dose)) html += `<div class="idetail rmbase">Dein Max: <b>${kgTxt(rm0[e.name])} kg</b> · Test ${dShort(rmDate[e.name])}${String(rmDate[e.name]).slice(2, 4)}</div>`;
      if (b.doku === "je Übung" && !e.test) {
        // je Satzgruppe ein Ist/kg-Paar (erste Gruppe mit dem bisherigen Schlüssel, weitere mit @1, @2 …)
        const grs = String(e.dose || "").split(" + ");
        html += grs.map((g, gi) => { const k2 = gi ? `${key}@${gi}` : key, os = old?.actual?.sets?.[gi];
          const planKg = (g.match(/([\d]+(?:,\d+)?) kg/) || [])[1] || "";
          const vIst = os?.ist ?? (gi ? null : old?.actual?.ist) ?? istOf(g), vKg = os?.kg ?? (gi ? null : old?.actual?.kg) ?? planKg;
          return `<div class="ist">${grs.length > 1 ? `<span class="small muted sg">${gi + 1}.</span>` : ""}<label>Ist <input data-ist="${esc(k2)}" value="${esc(vIst)}"></label><label>kg <input data-kg="${esc(k2)}" inputmode="decimal" style="width:76px" placeholder="kg" value="${esc(vKg)}"></label></div>`; }).join("") + rateHTML("i:" + key, old?.rating ?? null);
      }
      else if (e.test) html += `<label class="ist">Maximalgewicht kg <input data-test="${esc(e.name)}" data-ist="${esc(key)}" inputmode="decimal" value="${esc(old?.actual?.ist ?? "")}"></label>`;
      else if (b.doku === "Würfe") {
        const rows = old?.actual?.wuerfe?.length ? old.actual.wuerfe : [{ form: "", geraet: "", n: "" }];
        html += `<div class="throws" data-throws="${esc(key)}">${rows.map((r) => `<div class="tr"><input placeholder="Wurfform" value="${esc(r.form)}"><input placeholder="Gerät" value="${esc(r.geraet)}"><input placeholder="Würfe, z. B. 3x10" value="${esc(r.n)}"></div>`).join("")}<button type="button" class="btn ghost" data-addrow>+ Wurfform</button></div>${chipHTML("t:" + key, CHIPS_TECHNIK, new Set(old?.chips || []))}`;
      }
      if (sc === 5 && b.doku !== "je Übung" && !e.test && b.doku !== "Set" && b.doku !== "Würfe" && !SET_RATED.has(b.block)) html += `<label class="check"><input type="checkbox" data-done="${esc(key)}" ${old?.actual?.done ? "checked" : ""}> erledigt</label>`;
      html += `</div>`;
    });
    if (sc === 10 && !blockRated(b) && b.doku !== "je Übung") { // ein Haken je Block
      const dk = `${b.items[0].lineId}|DONE:${b.block}|`;
      html += `<div class="item"><label class="check"><input type="checkbox" data-done="${esc(dk)}" ${prev.get(dk)?.actual?.done ? "checked" : ""}> ${b.items.length > 1 ? "Block erledigt" : "erledigt"}</label></div>`;
    }
    if (blockRated(b)) {
      const sk = `${b.items[0].lineId}|SET:${b.block}|`;
      html += `<div class="item setrate"><span class="small muted">Wie anstrengend war ${b.block === "Zirkel" ? "der Zirkel" : "der Block"}?</span>${rateHTML("i:" + sk, prev.get(sk)?.rating ?? null)}</div>`;
    }
    html += `</section>`;
  });
  html += `<div class="card"><div class="train stack"><h3>Trainingstag gesamt</h3>${rateHTML("day", st.day)}<h3>Was war los?</h3>${chipHTML("neben", CHIPS_NEBEN, st.chips)}</div><textarea id="note" placeholder="Kommentar (freiwillig)">${esc(st.note)}</textarea>
    <div class="row"><button class="btn" id="save">Speichern</button><span class="small muted" id="svst">${entry ? "gespeichert" : ""}</span></div>
    <p class="small muted train">Eingaben werden automatisch gespeichert, auch wenn das Handy zwischendurch in den Standby geht. „Tag gesamt“ kannst du am Ende ergänzen.</p></div>`;
  $d.innerHTML = html;

  // Interaktion
  const ratings = new Map(); const chipSel = new Map();
  const dkey = `draft:${me.id}:${unit.id}`;
  const $st = () => document.getElementById("svst");
  const setRate = (g, v) => {
    g.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(+x.dataset.v === v)));
    g.querySelector(".rlabel").textContent = sc === 10 ? rateLabel(v, 10) : v ? RATE[v - 1] : ""; ratings.set(g.dataset.key, v);
  };
  $d.querySelectorAll(".rate").forEach((g) => g.querySelectorAll("button").forEach((b) => (b.onclick = () => { setRate(g, +b.dataset.v); changed(); })));
  $d.querySelectorAll(".rate").forEach((g) => { const s = g.querySelector('[aria-pressed="true"]'); if (s) ratings.set(g.dataset.key, +s.dataset.v); });
  const setChips = (g, vals) => { const s = new Set(vals); chipSel.set(g.dataset.key, s); g.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(s.has(x.dataset.v)))); };
  $d.querySelectorAll(".chips").forEach((g) => {
    const isStatus = g.dataset.key === "status", isAbs = g.dataset.key === "absence" || g.dataset.key.startsWith("s:");
    chipSel.set(g.dataset.key, new Set([...g.querySelectorAll('[aria-pressed="true"]')].map((b) => b.dataset.v)));
    g.querySelectorAll("button").forEach((b) => (b.onclick = () => {
      const s = chipSel.get(g.dataset.key);
      if (s.has(b.dataset.v)) s.delete(b.dataset.v); else { if (isAbs) s.clear(); s.add(b.dataset.v); }
      if (isStatus) { // „fit“ schließt alles andere aus
        if (b.dataset.v === "fit" && s.has("fit")) [...s].forEach((v) => v !== "fit" && s.delete(v));
        if (b.dataset.v !== "fit") s.delete("fit");
      }
      setChips(g, [...s]); if (g.dataset.key === "absence") absentView(); changed();
    }));
  });
  // Abwesend: Plan, Befinden und Tagesbewertung ausblenden
  const absentNow = () => [...(chipSel.get("absence") || [])][0] || null;
  const absentView = () => { const a = absentNow(); $d.classList.toggle("absent", !!a);
    const n = document.getElementById("note"); if (n) n.placeholder = a === "Sonstiges" ? "Grund (bitte angeben)" : a ? "Kommentar (freiwillig, keine Diagnosen)" : "Kommentar (freiwillig)"; };
  absentView();
  const addRow = (box, r = {}) => {
    const row = document.createElement("div"); row.className = "tr";
    row.innerHTML = `<input placeholder="Wurfform" value="${esc(r.form || "")}"><input placeholder="Gerät" value="${esc(r.geraet || "")}"><input placeholder="Würfe, z. B. 3x10" value="${esc(r.n || "")}">`;
    box.querySelector("[data-addrow]").before(row); return row;
  };
  $d.querySelectorAll("[data-addrow]").forEach((b) => (b.onclick = () => { addRow(b.parentElement).querySelector("input").focus(); }));
  // Block nicht gemacht: Block einklappen, Grund und Kurz-Kommentar anbieten
  const setSkip = (sec, on) => { sec.classList.toggle("skipped", on); sec.querySelector(".skipbtn").setAttribute("aria-pressed", String(on)); };
  // Einzelne Übung nicht gemacht
  const setISkip = (it, on) => { it.classList.toggle("iskipped", on); it.querySelector(".iskip").setAttribute("aria-pressed", String(on)); };
  $d.querySelectorAll(".item[data-ikey]").forEach((it) => (it.querySelector(".iskip").onclick = () => { const on = !it.classList.contains("iskipped"); setISkip(it, on); if (on) it.querySelector("[data-iskipnote]").focus(); changed(); }));
  $d.querySelectorAll("section[data-skipkey]").forEach((sec) => (sec.querySelector(".skipbtn").onclick = () => { setSkip(sec, !sec.classList.contains("skipped")); changed(); }));

  // Zustand erfassen (für Entwurf und Speichern)
  const snapshot = () => ({
    ts: Date.now(),
    ratings: Object.fromEntries(ratings),
    chips: Object.fromEntries([...chipSel].map(([k, v]) => [k, [...v]])),
    ist: Object.fromEntries([...$d.querySelectorAll("[data-ist]")].map((i) => [i.dataset.ist, i.value])),
    kg: Object.fromEntries([...$d.querySelectorAll("[data-kg]")].map((i) => [i.dataset.kg, i.value])),
    done: Object.fromEntries([...$d.querySelectorAll("[data-done]")].map((i) => [i.dataset.done, i.checked])),
    throws: Object.fromEntries([...$d.querySelectorAll("[data-throws]")].map((w) => [w.dataset.throws,
      [...w.querySelectorAll(".tr")].map((r) => { const [a, b, c] = r.querySelectorAll("input"); return { form: a.value.trim(), geraet: b.value.trim(), n: c.value.trim() }; })])),
    note: document.getElementById("note").value,
    skip: Object.fromEntries([...$d.querySelectorAll("section[data-skipkey]")].map((x) => [x.dataset.skipkey, x.classList.contains("skipped")])),
    skipnote: Object.fromEntries([...$d.querySelectorAll("[data-skipnote]")].map((i) => [i.dataset.skipnote, i.value])),
    iskip: Object.fromEntries([...$d.querySelectorAll(".item[data-ikey]")].map((x) => [x.dataset.ikey, x.classList.contains("iskipped")])),
    iskipnote: Object.fromEntries([...$d.querySelectorAll("[data-iskipnote]")].map((i) => [i.dataset.iskipnote, i.value])),
    skiplines: [...$d.querySelectorAll("section.skipped[data-lines]")].flatMap((x) => x.dataset.lines.split(",").map(Number)),
  });
  const restore = (d) => {
    for (const [k, v] of Object.entries(d.ratings || {})) { const g = [...$d.querySelectorAll(".rate")].find((x) => x.dataset.key === k); if (g && v != null) setRate(g, v); }
    for (const [k, v] of Object.entries(d.chips || {})) { const g = [...$d.querySelectorAll(".chips")].find((x) => x.dataset.key === k); if (g) setChips(g, v); }
    $d.querySelectorAll("[data-ist]").forEach((i) => { if (i.dataset.ist in (d.ist || {})) i.value = d.ist[i.dataset.ist]; });
    $d.querySelectorAll("[data-kg]").forEach((i) => { if (i.dataset.kg in (d.kg || {})) i.value = d.kg[i.dataset.kg]; });
    $d.querySelectorAll("[data-done]").forEach((i) => { if (i.dataset.done in (d.done || {})) i.checked = d.done[i.dataset.done]; });
    $d.querySelectorAll("[data-throws]").forEach((w) => {
      const rows = d.throws?.[w.dataset.throws]; if (!rows) return;
      w.querySelectorAll(".tr").forEach((r) => r.remove()); (rows.length ? rows : [{}]).forEach((r) => addRow(w, r));
    });
    if (typeof d.note === "string") document.getElementById("note").value = d.note;
    $d.querySelectorAll("section[data-skipkey]").forEach((sec) => { if (sec.dataset.skipkey in (d.skip || {})) setSkip(sec, d.skip[sec.dataset.skipkey]); });
    $d.querySelectorAll("[data-skipnote]").forEach((i) => { if (i.dataset.skipnote in (d.skipnote || {})) i.value = d.skipnote[i.dataset.skipnote]; });
    $d.querySelectorAll(".item[data-ikey]").forEach((it) => { if (it.dataset.ikey in (d.iskip || {})) setISkip(it, d.iskip[it.dataset.ikey]); });
    $d.querySelectorAll("[data-iskipnote]").forEach((i) => { if (i.dataset.iskipnote in (d.iskipnote || {})) i.value = d.iskipnote[i.dataset.iskipnote]; });
    absentView();
  };
  try {
    const d = JSON.parse(localStorage.getItem(dkey) || "null");
    if (d && (!entry || d.ts > new Date(entry.updated_at).getTime())) { restore(d); toast("Nicht gespeicherte Eingaben wiederhergestellt"); setTimeout(() => persist(), 500); }
  } catch {}

  // Automatisch speichern: sofort auf dem Handy, nach kurzer Pause in der Datenbank
  let timer = null, busy = false, again = false;
  function changed() {
    try { localStorage.setItem(dkey, JSON.stringify(snapshot())); } catch {}
    if ($st()) $st().textContent = "wird gespeichert …";
    clearTimeout(timer); timer = setTimeout(() => persist(), 2500);
  }
  $d.addEventListener("input", changed);
  $d.addEventListener("change", changed);
  const flush = () => { if (timer) { clearTimeout(timer); timer = null; persist(); } };
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });
  window.addEventListener?.("online", () => { try { if (localStorage.getItem(dkey)) persist(); } catch {} });

  async function persist(manual = false) {
    timer = null;
    if (busy) { again = true; return; }
    busy = true;
    try {
      const snap = snapshot();
      const absence = (snap.chips.absence || [])[0] || null;
      if (manual && absence === "Sonstiges" && !snap.note.trim()) { toast("Bitte den Grund im Kommentar angeben"); document.getElementById("note")?.focus(); }
      const bef = (snap.chips.status || []).filter((v) => STATUS.includes(v));
      const status = absence ? (HEALTH.has(absence) ? absence : "abwesend") : bef.find((v) => v !== "fit") || "fit";
      const row = { athlete_id: me.id, unit_id: unit.id, status, absence, befinden: absence ? [] : bef.length ? bef : ["fit"], day_rating: absence ? null : snap.ratings.day ?? null, scale: sc,
        chips: absence ? [] : snap.chips.neben || [], note: snap.note.trim() || null, updated_at: new Date().toISOString() };
      const { data: saved, error } = await sb.from("diary_entries").upsert(row, { onConflict: "athlete_id,unit_id" }).select("id").single();
      if (error) throw error;
      const lineOf = (key) => +key.split("|")[0] || null;
      const nameOf = (key) => key.split("|")[1];
      const items = new Map();
      const get = (key) => { if (!items.has(key)) items.set(key, { diary_id: saved.id, plan_line_id: lineOf(key), actual: { name: nameOf(key) }, rating: null, chips: [] }); return items.get(key); };
      for (const [k, v] of Object.entries(snap.ratings)) if (k.startsWith("i:") && v != null) get(k.slice(2)).rating = v;
      // Satzgruppen: k oder k@1, k@2 … → actual.sets[]; actual.ist/kg bleiben die erste Gruppe (für ältere Auswertungen)
      const setOf = (k) => { const [b, g] = k.split("@"); const it = get(b); it.actual.sets = it.actual.sets || []; const gi = +(g || 0); return (it.actual.sets[gi] = it.actual.sets[gi] || {}); };
      for (const [k, v] of Object.entries(snap.ist)) { setOf(k).ist = v; if (!k.includes("@")) get(k).actual.ist = v; }
      for (const [k, v] of Object.entries(snap.kg)) { const n = v.trim() ? Number(v.replace(",", ".")) : null; setOf(k).kg = n; if (!k.includes("@")) get(k).actual.kg = n; }
      for (const it of items.values()) if (it.actual.sets && it.actual.sets.length < 2) delete it.actual.sets;
      for (const [k, v] of Object.entries(snap.done)) get(k).actual.done = v;
      for (const [k, v] of Object.entries(snap.throws)) { const it = get(k); it.actual.wuerfe = v.filter((r) => r.form || r.n).map((r) => ({ ...r, count: throwCount(r.n) })); /* "3x10" → count 30 */ it.chips = snap.chips["t:" + k] || []; }
      // Übersprungene Blöcke: Einzelangaben verwerfen, nur Vermerk mit Grund speichern
      const skipLines = new Set(snap.skiplines || []);
      for (const [k, it] of items) if (skipLines.has(it.plan_line_id)) items.delete(k);
      // Übersprungene Übungen: Einzelangaben verwerfen, nur Vermerk mit Kommentar
      for (const [k, on] of Object.entries(snap.iskip || {})) if (on) { const it = get(k); it.actual = { name: it.actual.name, skip: true, note: (snap.iskipnote?.[k] || "").trim() || null }; it.rating = null; it.chips = []; }
      for (const [k, on] of Object.entries(snap.skip || {})) if (on) Object.assign(get(k).actual, { skip: true, reason: (snap.chips["s:" + k] || [])[0] || null, note: (snap.skipnote?.[k] || "").trim() || null });
      await sb.from("diary_items").delete().eq("diary_id", saved.id);
      if (absence) items.clear();
      if (items.size) { const { error: e2 } = await sb.from("diary_items").insert([...items.values()]); if (e2) throw e2; }
      const testRows = [...$d.querySelectorAll("[data-test]")].filter((i) => i.value.trim() && !i.closest?.("section.skipped") && !i.closest?.(".item.iskipped")).map((i) => ({ athlete_id: me.id, date: unit.date, test_type: "1RM",
        exercise_name: i.dataset.test, value: Number(i.value.replace(",", ".")), unit: "kg", context: "Test", created_by: me.id }));
      if (testRows.length && !absence) { const { error: et } = await sb.from("tests").upsert(testRows, { onConflict: "athlete_id,date,test_type,exercise_name" }); if (et) throw et; }
      try { const d = JSON.parse(localStorage.getItem(dkey) || "null"); if (d && d.ts <= snap.ts) localStorage.removeItem(dkey); } catch {}
      const t = new Date();
      const ok = row.day_rating != null || !!absence;
      if ($st()) $st().textContent = `gespeichert ${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}${ok ? "" : " · Tag gesamt fehlt noch"}`;
      if (manual && !(absence === "Sonstiges" && !row.note)) toast(ok ? "Gespeichert" : "Gespeichert – Tag gesamt fehlt noch");
      onSaved(ok);
    } catch (e) {
      if ($st()) $st().textContent = navigator.onLine === false ? "offline – wird nachgeholt, deine Eingaben sind auf dem Handy gesichert" : "nicht gespeichert – erneuter Versuch …";
      if (manual) toast("Speichern fehlgeschlagen: " + (e.message || e));
      if (navigator.onLine !== false) timer = setTimeout(() => persist(), 15000);
    } finally {
      busy = false;
      if (again) { again = false; persist(); }
    }
  }
  document.getElementById("save").onclick = () => { clearTimeout(timer); persist(true); };
}

// ───────────── Trainer ─────────────
async function backupReminder() {
  const { data } = await sb.from("app_meta").select("value").eq("key", "last_backup").maybeSingle();
  const last = data?.value ? new Date(data.value) : null;
  const days = last ? Math.floor((Date.now() - last.getTime()) / 864e5) : null;
  if (last && days < 7) return "";
  return `<div class="card adj"><p><b>Sicherung fällig:</b> ${last ? `letzte vor ${days} Tagen` : "noch keine Sicherung gemacht"}. Reiter „Sicherung“ → herunterladen → im Vereinskonto ablegen.</p></div>`;
}

const canWrite = (me) => me.role === "planer" || (me.role === "cotrainer" && !!me.may_write);

async function trainerView(me) {
  const tabs = me.role === "planer" ? ["Rückmeldungen", "Tagebuch", "Plan", "Saison", "Maximalkraft", "Plan hochladen", "Freigabe", "Personen", "Sicherung"] : ["Rückmeldungen", "Tagebuch", "Plan", "Saison", "Maximalkraft"];
  let cur = tabs[0];
  let reminder = me.role === "planer" ? await backupReminder() : "";
  const draw = () => {
    $app.innerHTML = `${reminder}<div class="tabs" role="tablist">${tabs.map((t) => `<button role="tab" aria-selected="${t === cur}">${t}</button>`).join("")}</div><div id="pane"></div>`;
    $app.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => { cur = b.textContent; draw(); }));
    ({ "Rückmeldungen": feedbackPane, "Tagebuch": diaryPane, "Plan": planPane, "Saison": (m) => saisonView(document.getElementById("pane"), m, { trainer: true }), "Maximalkraft": strengthPane, "Plan hochladen": uploadPane, "Freigabe": releasePane, "Personen": peoplePane, "Sicherung": backupPane })[cur](me);
  };
  draw();
}

async function feedbackPane(me) {
  const $p = document.getElementById("pane");
  const since = isoDay(new Date(Date.now() - 28 * 864e5)); const today = isoDay(new Date());
  const [{ data: people }, { data: units }, { data: entries }] = await Promise.all([
    sb.from("people").select("id,name,role,active,training_days").eq("role", "athletin").eq("active", true).order("name"),
    sb.from("units").select("id,date,slot,released").gte("date", since).lte("date", today).eq("released", true).eq("free", false).order("date"),
    sb.from("diary_entries").select("*, units(date,slot)").gte("created_at", since + "T00:00:00").order("created_at", { ascending: false }),
  ]);
  const { data: openTests } = await sb.from("tests").select("*").eq("confirmed", false).order("date", { ascending: false });
  // Hinweis Wiedereinstieg: zusammenhängend nicht im Training (rückwärts ab der letzten Einheit)
  // krank/verletzt ab 3 Einheiten, sonst (Urlaub, Schule, Sonstiges, nicht dokumentiert) ab 5
  const hints = (people || []).map((p) => {
    const run = [];
    for (const u of (units || []).filter((u) => seesDay(p, u.date)).reverse()) {
      const e = (entries || []).find((x) => x.athlete_id === p.id && x.unit_id === u.id);
      if (e && !e.absence && !HEALTH.has(e.status)) break;
      run.push(e ? e.absence || e.status : "nicht dokumentiert");
    }
    const health = run.filter((r) => HEALTH.has(r)).length;
    const counts = Object.entries(run.reduce((m, r) => ((m[r] = (m[r] || 0) + 1), m), {})).map(([k, n]) => `${n}× ${k}`).join(", ");
    return { p, miss: run.length, health, counts };
  }).filter((h) => h.health >= 3 || h.miss >= 5);
  const name = (id) => (people || []).find((p) => p.id === id)?.name || "?";
  $p.innerHTML = `<div class="card" id="trend"><h3>Verlauf „Tag gesamt“</h3><p class="muted small">Lädt …</p></div>${hints.length ? `<div class="card"><h3>Wiedereinstieg prüfen</h3>${hints.map((h) => `<div class="row" style="justify-content:space-between"><p><b>${esc(h.p.name)}</b>: die letzten ${h.miss} Einheiten nicht im Training (${esc(h.counts)}).</p>${canWrite(me) ? `<button class="btn ghost" data-adjust="${esc(h.p.id)}">Anpassen</button>` : ""}</div>`).join("")}<div id="devform"></div></div>` : ""}
    ${(openTests || []).length ? `<div class="card"><h3>Neue Testwerte bestätigen</h3><div class="tablewrap"><table><thead><tr><th>Tag</th><th>Athletin</th><th>Übung</th><th>Wert</th><th></th></tr></thead><tbody>${openTests.map((t) => `<tr><td>${dShort(t.date)}</td><td>${esc(name(t.athlete_id))}</td><td>${esc(t.exercise_name || t.test_type)}</td><td>${esc(t.value)} ${esc(t.unit)}</td><td>${canWrite(me) ? `<button class="btn ghost" data-confirm="${t.id}">bestätigen</button>` : '<span class="small muted">offen</span>'}</td></tr>`).join("")}</tbody></table></div></div>` : ""}
    <div class="card"><h3>Rückmeldungen der letzten 4 Wochen</h3>${(entries || []).length ? `<div class="tablewrap"><table><thead><tr><th>Tag</th><th>Athletin</th><th>Status</th><th>Tag gesamt</th><th>Nebenfaktoren</th><th>Kommentar</th></tr></thead><tbody>${entries.map((e) => `<tr><td>${e.units ? dShort(e.units.date) : ""}</td><td>${esc(name(e.athlete_id))}</td><td>${entryPills(e)}</td><td>${esc(rateLabel(e.day_rating, e.scale ?? 5))}</td><td>${esc((e.chips || []).join(", "))}</td><td>${esc(e.note || "")}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">Noch keine Rückmeldungen.</p>`}</div>`;
  trendMap(document.getElementById("trend"));
  $p.querySelectorAll("[data-adjust]").forEach((b) => (b.onclick = () => deviationForm(document.getElementById("devform"), me, people, b.dataset.adjust, "Wiedereinstieg")));
  $p.querySelectorAll("[data-confirm]").forEach((b) => (b.onclick = async () => {
    const { error } = await sb.from("tests").update({ confirmed: true }).eq("id", +b.dataset.confirm);
    if (error) return toast(error.message); toast("Bestätigt"); feedbackPane(me);
  }));
}

// Verlauf „Tag gesamt“: Athletinnen × Einheiten, Farbe = Bewertung (nur Skala 1–10, ab Umstellung)
async function trendMap($el, weeks = trendMap.weeks || 6) {
  const today = isoDay(new Date());
  let since = isoDay(new Date(Date.now() - weeks * 7 * 864e5)); if (since < SCALE10_FROM) since = SCALE10_FROM;
  const [{ data: people }, { data: units }] = await Promise.all([
    sb.from("people").select("id,name,training_days,preview").eq("role", "athletin").eq("active", true).order("name"),
    sb.from("units").select("id,date,slot").gte("date", since).lte("date", today).eq("released", true).eq("free", false).order("date").order("slot"),
  ]);
  const ath = (people || []).filter((p) => !p.preview), us = units || [];
  const { data: entries } = us.length ? await sb.from("diary_entries").select("athlete_id,unit_id,day_rating,scale,absence,status,befinden,chips,note,diary_items(actual)").in("unit_id", us.map((u) => u.id)) : { data: [] };
  const E = new Map((entries || []).map((e) => [`${e.athlete_id}|${e.unit_id}`, e]));
  const ABBR = { krank: "K", verletzt: "V", Urlaub: "U", Schule: "S", Sonstiges: "–" };
  const cell = (p, u, wk = "") => {
    if (!seesDay(p, u.date)) return `<td class="hm-off${wk}"></td>`;
    const e = E.get(`${p.id}|${u.id}`);
    if (!e) return `<td class="${wk}"><span class="hm hm-miss" title="${dShort(u.date)}: nicht dokumentiert"></span></td>`;
    if (e.absence) return `<td class="${wk}"><span class="hm hm-abs${HEALTH.has(e.absence) ? " bad" : ""}" title="${dShort(u.date)}: ${esc(e.absence)}${e.note ? " – " + esc(e.note) : ""}">${ABBR[e.absence]}</span></td>`;
    const v = e.day_rating, bef = (e.befinden || []).filter((x) => x !== "fit"), skips = (e.diary_items || []).filter((i) => i.actual?.skip).length;
    const tip = [`${dShort(u.date)}: ${v != null ? rateLabel(v, 10) : "Tag gesamt fehlt"}`, bef.join(", "), (e.chips || []).join(", "), skips ? `${skips} Block nicht gemacht` : "", e.note ? `„${e.note}“` : ""].filter(Boolean).join(" · ");
    return `<td class="${wk}"><span class="hm${v == null ? " hm-nor" : ""}${bef.length ? " hm-bef" : ""}${skips ? " hm-skip" : ""}" style="${v != null ? `--c:var(--r${rateColor(v, 10)})` : ""}" title="${esc(tip)}">${v ?? "?"}</span></td>`;
  };
  const vals = (p) => us.map((u) => E.get(`${p.id}|${u.id}`)).filter((e) => e && !e.absence && e.day_rating != null).map((e) => e.day_rating);
  const avg = (a) => (a.length ? (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1).replace(".", ",") : "–");
  const grp = us.map((u) => { const a = ath.map((p) => E.get(`${p.id}|${u.id}`)).filter((e) => e && !e.absence && e.day_rating != null).map((e) => e.day_rating); return a.length ? a.reduce((x, y) => x + y, 0) / a.length : null; });
  const mon = (u, i) => i > 0 && isoDow(u.date) < isoDow(us[i - 1].date) ? " hm-wk" : "";
  $el.innerHTML = `<div class="row" style="justify-content:space-between"><h3>Verlauf „Tag gesamt“</h3><div class="chips" id="hmw">${[4, 6, 12].map((w) => `<button type="button" data-w="${w}" aria-pressed="${w === weeks}">${w} Wo.</button>`).join("")}</div></div>
    ${us.length ? `<div class="tablewrap"><table class="hmtab"><thead><tr><th></th>${us.map((u, i) => `<th class="${mon(u, i)}" title="${dShort(u.date)}">${dShort(u.date).slice(3, 6)}<br>${dShort(u.date).slice(0, 2)}</th>`).join("")}<th>Ø</th><th>doku</th></tr></thead><tbody>
    ${ath.map((p) => { const n = us.filter((u) => seesDay(p, u.date)).length, d = us.filter((u) => seesDay(p, u.date) && E.has(`${p.id}|${u.id}`)).length;
      return `<tr><th>${esc(p.name)}</th>${us.map((u, i) => cell(p, u, mon(u, i))).join("")}<td class="hm-sum">${avg(vals(p))}</td><td class="hm-sum">${d}/${n}</td></tr>`; }).join("")}
    <tr class="hm-grp"><th>Ø Gruppe</th>${grp.map((g, i) => `<td class="${mon(us[i], i)}">${g == null ? "" : `<span class="hm" style="--c:var(--r${rateColor(Math.round(g), 10)})">${g.toFixed(1).replace(".", ",")}</span>`}</td>`).join("")}<td></td><td></td></tr>
    </tbody></table></div>
    <p class="small muted hm-legend"><span class="hm" style="--c:var(--r1)">2</span> leicht … <span class="hm" style="--c:var(--r5)">9</span> maximal · <span class="hm hm-abs bad">K</span> krank/verletzt · <span class="hm hm-abs">U</span> Urlaub/Schule · <span class="hm hm-miss"></span> nicht dokumentiert · <span class="hm hm-bef" style="--c:var(--r3)">5</span> müde/gestresst/Muskelkater · <span class="hm hm-skip" style="--c:var(--r3)">5</span> Block ausgelassen. Antippen bzw. Maus drüber zeigt Details.</p>`
    : `<p class="muted small">Seit der Umstellung auf die Skala 1–10 (${dShort(SCALE10_FROM)}) wurde noch nichts freigegeben.</p>`}`;
  $el.querySelectorAll("#hmw button").forEach((b) => (b.onclick = () => { trendMap.weeks = +b.dataset.w; trendMap($el, +b.dataset.w); }));
  const tw = $el.querySelector(".tablewrap"); if (tw) tw.scrollLeft = tw.scrollWidth; // neueste Tage zuerst sichtbar
  $el.querySelectorAll(".hm[title]").forEach((x) => (x.onclick = () => toast(x.title)));
}

// Maximalkraft: Übung × Athletin, letzter Wert mit Veränderung zum vorigen Test
async function strengthPane() {
  const $p = document.getElementById("pane");
  const [{ data: people }, { data: tests }, catalog] = await Promise.all([
    sb.from("people").select("id,name,preview").eq("role", "athletin").eq("active", true).order("name"),
    sb.from("tests").select("athlete_id,exercise_name,date,value,confirmed").eq("test_type", "1RM").order("date"),
    cat(),
  ]);
  const ath = (people || []).filter((p) => !p.preview);
  const H = new Map(); // "ex|athlete" -> [{date,value,confirmed}] aufsteigend
  for (const t of tests || []) { if (!t.exercise_name) continue; const k = `${t.exercise_name}|${t.athlete_id}`; (H.get(k) || H.set(k, []).get(k)).push({ ...t, value: Number(t.value) }); }
  const order = new Map((catalog?.entries || catalog?.list || []).map((e, i) => [e.name, i]));
  const exs = [...new Set((tests || []).map((t) => t.exercise_name).filter(Boolean))].sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999) || a.localeCompare(b, "de"));
  const recent = isoDay(new Date(Date.now() - 21 * 864e5));
  const kg = (v) => String(v).replace(".", ",");
  const spark = (h) => {
    if (h.length < 2) return "";
    const vs = h.map((x) => x.value), lo = Math.min(...vs), hi = Math.max(...vs), w = 64, ht = 18;
    const pts = h.map((x, i) => `${(i / (h.length - 1)) * (w - 4) + 2},${hi === lo ? ht / 2 : ht - 2 - ((x.value - lo) / (hi - lo)) * (ht - 4)}`);
    return `<svg class="spark" viewBox="0 0 ${w} ${ht}" width="${w}" height="${ht}" aria-hidden="true"><polyline points="${pts.join(" ")}" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="${pts.at(-1).split(",")[0]}" cy="${pts.at(-1).split(",")[1]}" r="2.2" fill="currentColor"/></svg>`;
  };
  const cellOf = (h) => {
    if (!h?.length) return `<td class="mk-empty">–</td>`;
    const last = h.at(-1), prev = h.at(-2), first = h[0];
    const d = prev ? last.value - prev.value : null, pc = prev ? (d / prev.value) * 100 : null;
    const cls = d == null ? "" : d > 0 ? "up" : d < 0 ? "down" : "same";
    const tip = h.map((x) => `${dShort(x.date)} ${String(x.date).slice(2, 4)}: ${kg(x.value)} kg${x.confirmed ? "" : " (unbestätigt)"}`).join("\n") + (h.length > 2 ? `\nseit erstem Test: ${last.value - first.value >= 0 ? "+" : ""}${kg(+(last.value - first.value).toFixed(1))} kg (${(((last.value - first.value) / first.value) * 100).toFixed(0)} %)` : "");
    return `<td class="mk${last.date >= recent ? " mk-new" : ""}" title="${esc(tip)}"><div class="mk-v">${kg(last.value)}<small> kg</small>${last.confirmed ? "" : '<span class="pill warn" title="noch nicht bestätigt">?</span>'}</div>
      ${d != null ? `<div class="mk-d ${cls}">${d > 0 ? "▲ +" : d < 0 ? "▼ " : "= "}${kg(+d.toFixed(1))} kg · ${pc > 0 ? "+" : ""}${pc.toFixed(0)} %</div>` : `<div class="mk-d small muted">erster Test</div>`}
      <div class="mk-f"><span class="small muted">${dShort(last.date).slice(3)}${String(last.date).slice(2, 4)}</span><span class="${cls}">${spark(h)}</span></div></td>`;
  };
  $p.innerHTML = `<div class="card"><h3>Maximalkraft (1RM)</h3>
    <p class="small muted">Letzter Testwert je Übung; darunter die Veränderung zum vorigen Test und der Verlauf aller Tests. Grün hinterlegt: Test der letzten 3 Wochen. Antippen bzw. Maus drüber zeigt alle Werte.</p>
    ${exs.length ? `<div class="tablewrap"><table class="mktab"><thead><tr><th>Übung</th>${ath.map((p) => `<th>${esc(p.name)}</th>`).join("")}</tr></thead><tbody>
    ${exs.map((x) => `<tr><th>${esc(x)}</th>${ath.map((p) => cellOf(H.get(`${x}|${p.id}`))).join("")}</tr>`).join("")}</tbody></table></div>` : `<p class="muted">Noch keine Testwerte.</p>`}</div>`;
  $p.querySelectorAll("td.mk[title]").forEach((x) => (x.onclick = () => toast(x.title.replace(/\n/g, " · "))));
}

async function uploadPane(me) {
  const $p = document.getElementById("pane");
  $p.innerHTML = `<div class="card"><h3>Plan hochladen</h3><p class="muted">Excel-Datei wählen. Sie wird geprüft; erst wenn sie fehlerfrei ist, kannst du sie übernehmen. Kommende Tage werden durch den neuen Plan ersetzt. Vergangene und bereits dokumentierte Tage bleiben unverändert.</p>
    <input type="file" id="f" accept=".xlsx,.xlsm"><div id="res"></div></div>`;
  document.getElementById("f").onchange = async (ev) => {
    const file = ev.target.files[0]; if (!file) return;
    const $r = document.getElementById("res"); $r.innerHTML = `<p class="muted">Prüfe …</p>`;
    let data;
    try { data = readWorkbook(XLSX, XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: "array", cellDates: true })); }
    catch (e) { return ($r.innerHTML = `<p>Datei konnte nicht gelesen werden: ${esc(e.message)}</p>`); }
    const mc = mergeCatalog((await cat()).entries, data.catalog); // Blatt „Übungskatalog“ der Excel gilt, Position egal
    const c = makeCatalog(mc.entries);
    const { data: ppl } = await sb.from("people").select("name,preview").eq("role", "athletin");
    const athletes = (ppl || []).filter((p) => !p.preview).map((p) => p.name); // Testkonten (Vorschau) nicht prüfen
    const notYet = data.athletes.filter((n) => !athletes.includes(n));
    const days = []; const problems = [...mc.problems]; const todayIso = isoDay(new Date()); let pastHidden = 0;
    for (const w of data.weeks) w.days.forEach((d, di) => {
      const past = d.date && isoDay(d.date) < todayIso; // vergangene Tage werden nie überschrieben → Meldungen dazu ausblenden
      const push0 = problems.push.bind(problems); const problemsPush = (p) => (past ? pastHidden++ : push0(p));
      d.cells.filter((x) => !HAUPTBLOECKE.includes(x.block)).forEach((x) => problemsPush({ level: "Fehler", text: `Unbekannter Hauptblock „${x.block}“`, cell: x.cell, where: `KW ${w.kw} ${TAGE[di]}` }));
      const r = parseDay(d.cells, c, [...new Set([...athletes, ...data.athletes])]);
      r.problems.forEach((p) => problemsPush({ ...p, where: `KW ${w.kw} ${TAGE[di]}` }));
      if (d.date) days.push({ w, d, items: r.items });
      if (r.items.length && /^\s*frei\b/i.test(d.termine || "")) problemsPush({ level: "Hinweis", text: "Als „frei“ markiert, enthält aber Trainingsinhalte – die Inhalte werden übernommen", where: `KW ${w.kw} ${TAGE[di]}` });
    });
    const errs = problems.filter((p) => p.level === "Fehler");
    const lines = days.reduce((a, x) => a + x.items.length, 0);
    $r.innerHTML = `<p><b>${data.weeks.length}</b> Wochen · <b>${days.filter((x) => x.items.length).length}</b> Trainingstage · <b>${days.filter((x) => !x.items.length && /^\s*frei\b/i.test(x.d.termine || "")).length}</b> frei · <b>${lines}</b> Zeilen · <b>${errs.length}</b> Fehler · <b>${problems.length - errs.length}</b> Hinweise</p>
      ${notYet.length ? `<p class="small muted">Noch nicht freigeschaltet: ${esc(notYet.join(", "))}. Ihr Plan wird trotzdem übernommen und erscheint, sobald du sie unter „Personen“ freischaltest.</p>` : ""}${problems.map((p) => `<div class="prob"><span class="pill ${p.level === "Fehler" ? "bad" : "warn"}">${p.level}</span><span>${esc(p.where)}: ${esc(p.text)}</span><code>${esc(p.cell || "")}</code></div>`).join("")}
      ${pastHidden ? `<p class="small muted">${pastHidden} Meldung${pastHidden === 1 ? "" : "en"} zu vergangenen Tagen ausgeblendet (diese Tage werden nicht mehr verändert).</p>` : ""}
      <div class="row"><button class="btn" id="go" ${errs.length ? "disabled" : ""}>In die Datenbank übernehmen</button>${errs.length ? `<span class="small muted">Erst die Fehler in der Excel beheben.</span>` : ""}</div><p class="small muted" id="prog"></p>`;
    if (errs.length) return;
    document.getElementById("go").onclick = async () => {
      const btn = document.getElementById("go"); btn.disabled = true; const $g = document.getElementById("prog");
      const from = isoDay(days[0].d.date), to = isoDay(days[days.length - 1].d.date), today = isoDay(new Date());
      // Kalender (Ferien, Feiertage, Termine) ab heute ersetzen, Vergangenes bleibt
      const calFrom = from > today ? from : today;
      await sb.from("calendar_entries").delete().gte("date_from", calFrom).lte("date_from", to);
      // Termine zerlegen (Name, Ort, [Starterinnen], Link), nach Terminarten einordnen, gleiche Folgetage zusammenfassen
      const arten = data.arten || DEFAULT_ARTEN, kal = [], ter = [];
      for (const { d } of days) {
        const day = isoDay(d.date);
        if (day < calFrom) continue;
        if (d.kalender) kal.push({ key: d.kalender, date: day, ferien: /ferien/i.test(d.kalender) });
        if (d.termine) ter.push({ key: d.termine.trim(), date: day });
      }
      const calRows = [
        ...mergeRuns(kal.filter((k) => k.ferien), 3).map((r) => ({ date_from: r.from, date_to: r.to, kind: "Schulferien", title: r.key })),
        ...kal.filter((k) => !k.ferien).map((r) => ({ date_from: r.date, date_to: r.date, kind: "Feiertag", title: r.key })),
        ...mergeRuns(ter, 1).map((r) => { const p = parseTermin(r.key), a = classify(p.title, arten);
          return { date_from: r.from, date_to: r.to, kind: a.art, title: a.art === "frei" ? (p.title.replace(/^\s*frei\b[\s:–—-]*/i, "") || "trainingsfrei") : p.title, place: p.place, url: p.url, starters: p.starters, icon: a.icon || null, level: a.level || null, visible: a.visible !== false }; }),
      ].map((r) => ({ place: null, url: null, starters: null, icon: null, level: null, visible: true, ...r })); // alle Zeilen mit gleichen Spalten, sonst setzt die Datenbank fehlende auf null
      // Saisonwochen: Phase, Hinweis und geplante Wochentage für alle sichtbar (ohne Inhalte)
      const sw = new Map();
      for (const { w, d, items } of days) { const mon = isoDay(new Date(d.date.getTime() - ((d.date.getDay() + 6) % 7) * 864e5));
        const e = sw.get(mon) || sw.set(mon, { monday: mon, kw: w.kw ?? null, phase: w.phase || null, hint: w.hint || null, planned: [] }).get(mon);
        if (items.length) e.planned.push(((d.date.getDay() + 6) % 7) + 1); }
      if (sw.size) { const { error } = await sb.from("season_weeks").upsert([...sw.values()], { onConflict: "monday" }); if (error) return ($g.textContent = "Saisonwochen: " + error.message); }
      if (calRows.length) { const { error } = await sb.from("calendar_entries").insert(calRows); if (error) return ($g.textContent = "Kalender: " + error.message); }
      const { data: exist } = await sb.from("units").select("id,date,slot").gte("date", from).lte("date", to);
      const ids = (exist || []).map((u) => u.id);
      // Geschützt ist eine Einheit erst, wenn jemand Übungen dokumentiert hat. Nur Befinden oder Abwesenheit
      // (z. B. morgens „Schule“ eingetragen) blockiert die Aktualisierung nicht; der Eintrag bleibt erhalten.
      const { data: docd } = ids.length ? await sb.from("diary_entries").select("unit_id,athlete_id,diary_items(rating,chips,actual)").in("unit_id", ids) : { data: [] };
      // Vorbelegte Felder (Ist, kg, leere Haken) zählen nicht – nur echte Angaben
      const { data: pn } = await sb.from("people").select("id,name,preview");
      const testAcc = new Set((pn || []).filter((p) => p.preview).map((p) => p.id)); // Testkonten sperren nie
      const realDoc = (x) => !testAcc.has(x.athlete_id) && (x.diary_items || []).some((i) => i.rating != null || (i.chips || []).length || i.actual?.done === true || i.actual?.skip || (i.actual?.wuerfe || []).length);
      const prot = new Set((docd || []).filter(realDoc).map((x) => x.unit_id));
      const what = (x) => { const k = new Set(); for (const i of x.diary_items || []) { if (i.rating != null) k.add("Bewertung"); if ((i.chips || []).length) k.add("Chips"); if (i.actual?.done === true) k.add("erledigt"); if (i.actual?.skip) k.add("nicht gemacht"); if ((i.actual?.wuerfe || []).length) k.add("Würfe"); } return [...k].join("/"); };
      const whoDoc = (uid) => (docd || []).filter((x) => x.unit_id === uid && realDoc(x)).map((x) => `${(pn || []).find((p) => p.id === x.athlete_id)?.name || "?"}: ${what(x)}`).join(", ");
      const keptToday = [];
      let n = 0, skipped = 0, nFree = 0, removed = 0; const touched = new Set();
      const FREI = /^\s*frei\b[\s:–—-]*/i;
      for (const { w, d, items } of days) {
        const day = isoDay(d.date);
        if (!items.length && FREI.test(d.termine || "")) { // trainingsfreier Tag
          const ex = (exist || []).find((u) => u.date === day && u.slot === 1);
          if (ex && (day < today || prot.has(ex.id))) { skipped++; touched.add(ex.id); continue; }
          const { data: u, error } = await sb.from("units").upsert({ date: day, slot: 1, kw: w.kw, phase: w.phase, week_hint: w.hint, free: true, day_note: d.termine.replace(FREI, "").trim() || null }, { onConflict: "date,slot" }).select("id").single();
          if (error) return ($g.textContent = `${day}: ${error.message}`);
          touched.add(u.id); await sb.from("plan_lines").delete().eq("unit_id", u.id); nFree++; continue;
        }
        if (!items.length) continue;
        for (const slot of [...new Set(items.map((i) => i.slot || 1))]) {
          const its = items.filter((i) => (i.slot || 1) === slot);
          const ex = (exist || []).find((u) => u.date === isoDay(d.date) && u.slot === slot);
          if (ex && (isoDay(d.date) < today || prot.has(ex.id))) { skipped++; touched.add(ex.id); if (isoDay(d.date) >= today) keptToday.push({ label: `${dShort(isoDay(d.date))}${slot === 2 ? " E2" : ""} (${whoDoc(ex.id)})`, unitId: ex.id, its, w }); continue; } // vergangene oder mit Übungen dokumentierte Tage bleiben unverändert
          const { data: u, error } = await sb.from("units").upsert({ date: isoDay(d.date), slot, kw: w.kw, phase: w.phase, week_hint: w.hint, free: false, day_note: null }, { onConflict: "date,slot" }).select("id").single();
          touched.add(u?.id);
          if (error) return ($g.textContent = `${isoDay(d.date)}: ${error.message}`);
          await sb.from("plan_lines").delete().eq("unit_id", u.id);
          const { error: e2 } = await sb.from("plan_lines").insert(its.map((p) => ({ unit_id: u.id, position: p.pos, block: p.block, raw_text: p.raw, parsed: p, author_id: me.id, source_cell: p.cell })));
          if (e2) return ($g.textContent = `${isoDay(d.date)}: ${e2.message}`);
          n++; $g.textContent = `${n} Einheiten übernommen …`;
        }
      }
      // Künftige, undokumentierte Einheiten, die im neuen Plan nicht mehr vorkommen, entfernen
      const hasEntry = new Set((docd || []).map((x) => x.unit_id)); // Einheiten mit irgendeinem Eintrag nie löschen
      const stale = (exist || []).filter((u) => !touched.has(u.id) && u.date >= today && !hasEntry.has(u.id)).map((u) => u.id);
      if (stale.length) { await sb.from("plan_lines").delete().in("unit_id", stale); await sb.from("units").delete().in("id", stale); removed = stale.length; }
      $g.textContent = `Fertig: ${n} Einheiten übernommen${nFree ? `, ${nFree} trainingsfreie Tage` : ""}${removed ? `, ${removed} nicht mehr geplante Einheiten entfernt` : ""}${skipped ? `, ${skipped} unverändert gelassen (vergangen oder schon dokumentiert)` : ""}. Unter „Freigabe“ gibst du neue Tage frei.${keptToday.length ? ` ⚠ Nicht aktualisiert, weil schon Übungen dokumentiert sind: ${keptToday.map((k) => k.label).join("; ")}.` : ""}`;
      if (keptToday.length) { // Trainer entscheidet: trotzdem ersetzen
        const fb = document.createElement("button"); fb.className = "btn ghost"; fb.textContent = "Trotzdem aktualisieren";
        const fh = document.createElement("p"); fh.className = "small muted"; fh.textContent = "Ersetzt den Plan dieser Tage. Bereits eingetragene Bewertungen, Haken und Würfe zu den alten Übungen erscheinen danach nicht mehr; Befinden, Abwesenheit und Kommentar bleiben.";
        $g.after(fb, fh);
        fb.onclick = async () => {
          fb.disabled = true;
          for (const k of keptToday) {
            await sb.from("units").update({ kw: k.w.kw, phase: k.w.phase, week_hint: k.w.hint, free: false, day_note: null }).eq("id", k.unitId);
            await sb.from("plan_lines").delete().eq("unit_id", k.unitId);
            const { error } = await sb.from("plan_lines").insert(k.its.map((p) => ({ unit_id: k.unitId, position: p.pos, block: p.block, raw_text: p.raw, parsed: p, author_id: me.id, source_cell: p.cell })));
            if (error) { fh.textContent = error.message; return; }
          }
          fh.textContent = `Aktualisiert: ${keptToday.map((k) => k.label.split(" (")[0]).join(", ")}.`; fb.remove();
        };
      } toast("Plan übernommen");
    };
  };
}

// ───────────── Saison (Kalender) für Athletinnen und Trainer ─────────────
const PHASEN = { AT: { n: "Allgemeines Training", l: 7 }, MK: { n: "Maximalkraft", l: 6 }, SK: { n: "Schnellkraft", l: 5 }, WA: { n: "Wettkampfannäherung", l: 4 }, UWV: { n: "Unmittelbare Wettkampfvorbereitung", l: 3 }, WK: { n: "Wettkampfphase", l: 2 }, "ÜP": { n: "Übergangsperiode", l: 1 } };
const phColor = (p) => (p ? `var(--p-${p === "ÜP" ? "UEP" : p})` : "var(--p-none)");
const MONATE = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const SVG = {
  Medaille: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 3l4 6 4-6"/><circle cx="12" cy="15" r="5"/><path d="M12 13v4"/></svg>',
  Zelt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 20l9-15 9 15z"/><path d="M12 20v-6l-3 6"/></svg>',
  Hantel: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 9v6M7 7v10M17 7v10M20 9v6M7 12h10"/></svg>',
  Stern: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z"/></svg>',
  Mond: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20 15A8 8 0 1 1 9 4a7 7 0 0 0 11 11z"/></svg>',
};
const darkMode = () => matchMedia("(prefers-color-scheme: dark)").matches;
function evIcon(e) {
  const i = e.icon || classify(e.title).icon;
  if (i === "DLV") return '<span class="ic"><img src="icons/dlv.png" alt="DLV"></span>';
  if (i === "WLV") return '<span class="ic"><img src="icons/wlv.png" alt="WLV"></span>';
  if (i === "VfL") return `<span class="ic"><img src="icons/${darkMode() ? "vfl-hell" : "vfl"}.png" alt="VfL"></span>`;
  if (i === "BW-Flagge") return '<span class="ic flagic"><span class="flag"></span></span>';
  const col = e.kind === "Wettkampf" ? "var(--mark)" : e.kind === "frei" ? "var(--muted)" : "var(--accent)";
  return `<span class="ic" style="color:${col}">${SVG[i] || SVG.Medaille}</span>`;
}

async function saisonView($host, me, { trainer = false, toTraining = null } = {}) {
  $host.innerHTML = `<p class="muted">Lädt …</p>`;
  const today = isoDay(new Date());
  const [{ data: weeks }, { data: cal }] = await Promise.all([
    sb.from("season_weeks").select("*").order("monday"),
    sb.from("calendar_entries").select("*").order("date_from"),
  ]);
  const W = (weeks || []).map((w) => ({ ...w, days: Array.from({ length: 7 }, (_, j) => isoDay(new Date(new Date(w.monday + "T12:00:00").getTime() + j * 864e5))) }));
  if (!W.length) return ($host.innerHTML = `<div class="card"><p class="muted">Die Saison erscheint nach dem nächsten Plan-Upload.</p></div>`);
  // eigene Doku und sichtbare Einheiten (nur Athletin)
  let doneDates = new Set(), unitByDate = new Map();
  if (!trainer) {
    const [{ data: en }, { data: us }] = await Promise.all([
      sb.from("diary_entries").select("day_rating,absence,units!inner(date)").eq("athlete_id", me.id),
      sb.from("units").select("id,date,slot,free").order("date"),
    ]);
    for (const e of en || []) if (!e.absence && e.units?.date) doneDates.add(e.units.date);
    for (const u of us || []) if (!unitByDate.has(u.date)) unitByDate.set(u.date, u);
  }
  // Termine aufbereiten (ältere Einträge ohne Symbol werden nachträglich eingeordnet), gleiche Folgetage zusammenfassen
  const raw = (cal || []).map((c) => { const a = c.icon ? null : classify(c.title); return { ...c, icon: c.icon || a?.icon, level: c.level || a?.level, kind: c.kind === "Termin" && a ? a.art : c.kind }; });
  const ferien = mergeRuns(raw.filter((c) => c.kind === "Schulferien").flatMap((c) => { const o = []; for (let d = new Date(c.date_from + "T12:00:00"); isoDay(d) <= c.date_to; d = new Date(d.getTime() + 864e5)) o.push({ key: c.title, date: isoDay(d) }); return o; }), 3);
  const feiertag = new Map(raw.filter((c) => c.kind === "Feiertag").map((c) => [c.date_from, c.title]));
  const evs = mergeRuns(raw.filter((c) => !["Schulferien", "Feiertag"].includes(c.kind)).flatMap((c) => { const o = []; for (let d = new Date(c.date_from + "T12:00:00"); isoDay(d) <= c.date_to; d = new Date(d.getTime() + 864e5)) o.push({ key: c.title + "|" + c.kind, date: isoDay(d), c }); return o; }), 1)
    .map((r) => ({ ...r.c, from: r.from, to: r.to }));
  const inFerien = (iso) => ferien.find((f) => f.from <= iso && f.to >= iso);
  const evOn = (iso) => evs.filter((e) => e.from <= iso && e.to >= iso);
  const mine = (e) => !trainer && e.starters?.some((n) => n.toLowerCase() === String(me.name).split(" ")[0].toLowerCase());
  const span = (e) => (e.from === e.to ? dShort(e.from) : `${dShort(e.from)}–${dShort(e.to)}`);
  // reguläre Trainingstage: die der Athletin, sonst alle Wochentage, an denen laut Excel je geplant wurde
  const allPlanned = new Set(W.flatMap((w) => w.planned || []));
  const tdays = (!trainer && me.training_days?.length) ? new Set(me.training_days) : allPlanned;
  const curW = Math.max(0, W.findIndex((w) => w.days.includes(today)));
  const nextWk = evs.find((e) => e.kind === "Wettkampf" && e.from > today);
  const weeksTo = nextWk ? Math.round((new Date(nextWk.from) - new Date(today)) / 864e5 / 7) : 0;
  const used = [...new Set(W.map((w) => w.phase).filter((p) => PHASEN[p]))].sort((a, b) => PHASEN[b].l - PHASEN[a].l);
  const bow = (cls = "") => `<div class="bow ${cls}" style="--n:${W.length}">${W.map((w, i) => `<i title="KW ${w.kw ?? ""}${w.phase ? " · " + esc(w.phase) : ""}" style="--c:${phColor(w.phase)}" class="${i === curW ? "now" : i < curW ? "past" : ""}"></i>`).join("")}</div>`;
  const monthsLab = () => { const L = []; let last = -1; W.forEach((w, i) => { const m = new Date(w.monday + "T12:00:00").getMonth(); if (m !== last && m % 2 === 0) { L.push(`<span style="left:${(i / W.length) * 100}%">${MONATE[m].slice(0, 3)}</span>`); } last = m; }); return `<div class="bowlab">${L.join("")}</div>`; };
  const nxPh = W.slice(curW).find((w) => w.phase && w.phase !== W[curW].phase);
  let h = `<div class="card sz-head"><div class="row" style="justify-content:space-between"><h2>Saison</h2><span class="small muted">KW ${W[0].kw ?? ""} – KW ${W[W.length - 1].kw ?? ""}</span></div>
    ${bow()}${monthsLab()}
    <div class="legend">${used.map((p) => `<span class="lg"><b style="--c:${phColor(p)}"></b>${esc(p)} <span class="load" title="Anstrengung">${[1, 2, 3, 4, 5, 6, 7].map((i) => `<span class="${i <= PHASEN[p].l ? "on" : ""}"></span>`).join("")}</span></span>`).join("")}</div>
    <p class="small" style="margin:10px 0 0">Jetzt: <b>${esc(PHASEN[W[curW].phase]?.n || W[curW].phase || "–")}</b>${nxPh ? ` · ab KW ${nxPh.kw}: ${esc(PHASEN[nxPh.phase]?.n || nxPh.phase)}` : ""}</p></div>
    ${nextWk ? `<div class="card sz-next">${evIcon(nextWk)}<div><b>${esc(nextWk.title)}</b>${nextWk.place ? ` <span class="muted">· ${esc(nextWk.place)}</span>` : ""}<div class="small muted">${span(nextWk)} · in ${weeksTo} ${weeksTo === 1 ? "Woche" : "Wochen"}${mine(nextWk) ? " · <b>du startest</b>" : ""}</div></div></div>` : ""}`;
  let lastM = -1;
  W.forEach((w, i) => {
    const m0 = new Date(w.monday + "T12:00:00").getMonth();
    if (m0 !== lastM) { h += `<div class="sz-month">${MONATE[m0]} ${new Date(w.monday + "T12:00:00").getFullYear()}</div>`; lastM = m0; }
    const first = i === 0 || W[i - 1].phase !== w.phase, planned = (w.planned || []).length > 0;
    const wev = evs.filter((e) => w.days.includes(e.from) || (i === 0 && e.from < w.days[0] && e.to >= w.days[0]));
    const wfe = ferien.filter((f) => w.days.includes(f.from));
    h += `<div class="sz-wk${i === curW ? " cur" : ""}" style="--c:${phColor(w.phase)}" ${i === curW ? 'id="sznow"' : ""}><div class="ps"></div>
      <div class="kw"><b>KW ${w.kw ?? ""}</b>${w.phase ? (first ? `<span class="ptag" style="--c:${phColor(w.phase)}">${esc(w.phase)}</span>` : `<span class="small muted">${esc(w.phase)}</span>`) : ""}</div>
      <div><div class="sz-days">${w.days.map((d, j) => {
        const e = evOn(d).filter((x) => x.kind !== "frei")[0], free = evOn(d).some((x) => x.kind === "frei"), dow = j + 1;
        const plannedDay = (w.planned || []).includes(dow);
        const st = plannedDay && !free ? (trainer ? "tr" : doneDates.has(d) ? "done" : "tr") : (tdays.has(dow) && (free || planned)) ? "free" : "none";
        return `<button class="szd${inFerien(d) ? " fer" : ""}${d === today ? " today" : ""}" data-d="${d}"><span class="wd">${TAGE[j]}</span><span class="n">${new Date(d + "T12:00:00").getDate()}</span>${feiertag.has(d) ? `<span class="hol" title="${esc(feiertag.get(d))}"></span>` : ""}${e ? `<span class="evi${mine(e) ? " mine" : ""}">${evIcon(e)}</span>` : `<span class="dot ${st}"></span>`}</button>`; }).join("")}</div>
      ${wev.length || wfe.length || w.hint ? `<div class="wkx">${wfe.map((f) => `<span class="chip ferien">${esc(f.key)} · ${dShort(f.from)}–${dShort(f.to)}</span>`).join("")}${wev.map((e) => `<span class="chip ${e.kind === "Wettkampf" ? "cwk" : e.kind === "Trainingslager" ? "ctl" : ""}${mine(e) ? " mine" : ""}${e.visible === false ? " merker" : ""}">${evIcon(e)}${esc(e.title)}${e.from !== e.to ? " · " + span(e) : ""}${e.visible === false ? " · nur Trainer" : ""}</span>`).join("")}${w.hint ? `<span class="hint">${esc(w.hint)}</span>` : ""}</div>` : ""}</div></div>`;
  });
  $host.innerHTML = `<div class="sz-stick" id="szstick"></div>${h}`;
  // mitlaufende Kopfleiste
  const st = $host.querySelector("#szstick");
  st.innerHTML = `${bow()}<div class="sl"><span><span class="ptag" style="--c:${phColor(W[curW].phase)}">${esc(W[curW].phase || "–")}</span> ${esc(PHASEN[W[curW].phase]?.n || "")}</span>${nextWk ? `<span class="row" style="gap:5px">${evIcon(nextWk)}<b>${esc(nextWk.title)}</b><span class="muted">· ${weeksTo} Wo.</span></span>` : ""}</div>`;
  const topH = () => document.querySelector(".top")?.getBoundingClientRect().bottom || 0;
  st.style.top = topH() + "px";
  const ref = $host.querySelector(".sz-next") || $host.querySelector(".sz-head");
  if ("IntersectionObserver" in window) new IntersectionObserver(([e]) => st.classList.toggle("on", !e.isIntersecting && e.boundingClientRect.top < 0 + topH()), { rootMargin: `-${Math.round(topH())}px 0px 0px 0px` }).observe(ref);
  document.getElementById("sznow")?.scrollIntoView({ block: "start" });
  // Tag antippen → Blatt
  $host.querySelectorAll(".szd").forEach((b) => (b.onclick = () => {
    const d = b.dataset.d, w = W.find((x) => x.days.includes(d)), ev = evOn(d), u = unitByDate.get(d), f = inFerien(d);
    const plannedDay = (w.planned || []).includes(((new Date(d + "T12:00:00").getDay() + 6) % 7) + 1);
    const sh = document.createElement("div"); sh.className = "sz-sheet"; sh.setAttribute("role", "dialog");
    sh.innerHTML = `<div class="grip"></div><div class="row" style="justify-content:space-between"><h3>${dShort(d)} ${d.slice(0, 4)}</h3>${w.phase ? `<span class="ptag" style="--c:${phColor(w.phase)}">${esc(w.phase)} · ${esc(PHASEN[w.phase]?.n || "")}</span>` : ""}</div>
      <div style="display:grid;gap:10px;margin-top:12px">${f ? `<span class="chip ferien">${esc(f.key)}</span>` : ""}${feiertag.has(d) ? `<span class="chip">${esc(feiertag.get(d))}</span>` : ""}
      ${ev.map((e) => `<div class="row" style="align-items:flex-start;flex-wrap:nowrap">${evIcon(e)}<div><b>${esc(e.title)}</b>${e.place ? `<div class="small">${esc(e.place)}</div>` : ""}<div class="small muted">${esc(e.level || e.kind)}${e.from !== e.to ? " · " + span(e) : ""}${e.visible === false ? " · nur für Trainer" : ""}</div>
        ${e.starters?.length ? `<div class="small">${mine(e) ? "<b>Du startest</b> · " : ""}Starterinnen: ${esc(e.starters.join(", "))}</div>` : ""}
        ${e.url ? `<a class="btn ghost small-btn" style="display:inline-block;margin-top:6px" href="${esc(e.url)}" target="_blank" rel="noopener">Ausschreibung & Zeitplan ↗</a>` : ""}</div></div>`).join("")}
      ${!f && !feiertag.has(d) && !ev.length ? `<p class="small muted" style="margin:0">${plannedDay ? "Trainingstag" : "Kein Training geplant"}</p>` : ""}</div>
      ${!trainer && u && !u.free ? `<button class="btn" id="szgo" style="width:100%;margin-top:14px">Zum Training dieses Tages →</button>` : !trainer && plannedDay && d >= today ? `<p class="small muted" style="margin-top:12px">Der Trainingsplan erscheint, sobald dein Trainer den Tag freigibt.</p>` : ""}
      <button class="btn ghost" id="szcl" style="width:100%;margin-top:10px">Schließen</button>`;
    const scrim = document.createElement("div"); scrim.className = "sz-scrim";
    document.body.append(scrim, sh); requestAnimationFrame(() => { sh.classList.add("open"); scrim.classList.add("open"); });
    const close = () => { sh.remove(); scrim.remove(); };
    scrim.onclick = close; sh.querySelector("#szcl").onclick = close;
    const go = sh.querySelector("#szgo"); if (go) go.onclick = () => { close(); toTraining?.(u); };
  }));
}

// Planansicht für Trainer: Woche für Woche, als Gruppe oder genau so, wie eine Athletin sie sieht (nur lesen)
const planState = { monday: null, view: "Gruppe" };
async function planPane() {
  const $p = document.getElementById("pane");
  const mondayOf = (d) => { const x = new Date(d); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
  if (!planState.monday) planState.monday = mondayOf(new Date());
  const mon = planState.monday, from = isoDay(mon), to = isoDay(new Date(mon.getTime() + 6 * 864e5)), today = isoDay(new Date());
  const [{ data: people }, { data: units }, { data: cal }] = await Promise.all([
    sb.from("people").select("id,name,role,active,training_days,profile_code,sex,preview").eq("role", "athletin").eq("active", true).order("name"),
    sb.from("units").select("*").gte("date", from).lte("date", to).order("date").order("slot"),
    sb.from("calendar_entries").select("*").lte("date_from", to).gte("date_to", from),
  ]);
  const ath = (people || []).filter((p) => !p.preview), us = units || [], ids = us.map((u) => u.id);
  const [{ data: lines }, { data: entries }] = await Promise.all([
    ids.length ? sb.from("plan_lines").select("*").in("unit_id", ids) : { data: [] },
    ids.length ? sb.from("diary_entries").select("unit_id,athlete_id,day_rating,scale,absence").in("unit_id", ids) : { data: [] },
  ]);
  const A = ath.find((p) => p.id === planState.view);
  let rm = {}, prof = null, devs = [];
  if (A) {
    const [{ data: tests }, { data: pf }, { data: dv }] = await Promise.all([
      sb.from("tests").select("exercise_name,value,date").eq("athlete_id", A.id).eq("test_type", "1RM").order("date", { ascending: false }),
      A.profile_code ? sb.from("profiles").select("*").eq("code", A.profile_code).maybeSingle() : { data: null },
      ids.length ? sb.from("deviations").select("*").eq("athlete_id", A.id).in("unit_id", ids) : { data: [] },
    ]);
    for (const t of (tests || []).slice().sort((a, b) => String(b.date).localeCompare(String(a.date)))) if (t.exercise_name && !(t.exercise_name in rm)) rm[t.exercise_name] = Number(t.value);
    prof = pf; devs = dv || [];
  }
  const kw = us.find((u) => u.kw)?.kw, phase = us.find((u) => u.phase)?.phase, hint = us.find((u) => u.week_hint)?.week_hint;
  const days = Array.from({ length: 7 }, (_, i) => isoDay(new Date(mon.getTime() + i * 864e5)));
  const calOf = (d) => (cal || []).filter((c) => c.date_from <= d && c.date_to >= d && c.kind !== "frei");
  const blockList = (items, render) => { const bl = []; for (const e of items) { const l = bl[bl.length - 1]; if (l && l.block === e.block) l.items.push(e); else bl.push({ block: e.block, items: [e] }); }
    return bl.map((b) => `<div class="pv-blk"><div class="pv-bn">${esc(b.block)}</div>${b.items.map(render).join("")}</div>`).join(""); };
  const unitHTML = (u) => {
    const ls = (lines || []).filter((l) => l.unit_id === u.id).map((l) => ({ ...l.parsed, lineId: l.id, pos: l.position ?? l.parsed?.pos, block: l.block, raw: l.raw_text })).sort((a, b) => (a.pos ?? 99) - (b.pos ?? 99));
    const badges = [u.free ? '<span class="pill ok">trainingsfrei</span>' : u.released ? '<span class="pill ok">freigegeben</span>' : '<span class="pill warn">nicht freigegeben</span>', u.slot === 2 ? '<span class="pill">Einheit 2</span>' : ""];
    let body = "";
    if (u.free) body = `<p class="small muted">${esc(u.day_note || "Erholung")}</p>`;
    else if (!A) {
      body = blockList(ls, (e) => `<div class="pv-line">${esc(String(e.raw || "").replace(/^\s*\d+\)\s*/, ""))}</div>`);
      const n = (entries || []).filter((x) => x.unit_id === u.id).length; if (n) badges.push(`<span class="pill">${n} dokumentiert</span>`);
    } else if (!seesDay(A, u.date)) body = `<p class="small muted">kein Trainingstag von ${esc(A.name)}</p>`;
    else {
      const pr = applyProfile(ls, prof, A.sex), adj = applyDeviations(pr.items, rm, devs.filter((d) => d.unit_id === u.id)), plan = planFor(A.name, adj.items, adj.rm);
      body = (adj.notes.length ? `<p class="small"><span class="pill warn">angepasst</span> ${esc(adj.notes.join(" · "))}</p>` : "") +
        blockList(plan, (e) => `<div class="pv-item"><span>${e.replaced ? `<span class="tag">statt ${esc(e.replaced)}</span>` : ""}${esc(e.name)}</span><span class="pv-dose">${doseHTML(e.dose)}</span></div>${e.pauses ? `<div class="small muted">Pause: ${esc(e.pauses)}</div>` : ""}`) || `<p class="small muted">für ${esc(A.name)} nichts geplant</p>`;
      const en = (entries || []).find((x) => x.unit_id === u.id && x.athlete_id === A.id);
      if (en) badges.push(en.absence ? `<span class="pill ${HEALTH.has(en.absence) ? "bad" : ""}">${esc(en.absence)}</span>` : en.day_rating != null ? dot(en.day_rating, en.scale ?? 5) : '<span class="pill">angefangen</span>');
    }
    return `<div class="pv-unit">${badges.join(" ")}${body}</div>`;
  };
  $p.innerHTML = `<div class="card pv-head">
      <div class="row" style="justify-content:space-between"><div class="row"><button class="btn ghost small-btn" id="pvprev" aria-label="Woche zurück">←</button><b>KW ${kw ?? "–"} · ${dShort(from)}–${dShort(to)}</b><button class="btn ghost small-btn" id="pvnext" aria-label="Woche vor">→</button><button class="btn ghost small-btn" id="pvtoday">diese Woche</button></div>
      <select id="pvview"><option value="Gruppe">Gruppe (wie geplant)</option>${ath.map((p) => `<option value="${esc(p.id)}" ${p.id === planState.view ? "selected" : ""}>${esc(p.name)}${p.profile_code ? " (" + esc(p.profile_code) + ")" : ""}</option>`).join("")}</select></div>
      ${phase || hint ? `<p class="small muted">${phase ? "Phase " + esc(phase) : ""}${phase && hint ? " · " : ""}${hint ? esc(hint) : ""}</p>` : ""}
      ${A ? `<p class="small muted">So sieht ${esc(A.name)} den Plan: mit Profil${A.profile_code ? " " + esc(A.profile_code) : ""}, Gewichten aus ihren Maximalwerten und deinen Abweichungen.</p>` : ""}
    </div>
    <div class="pv-week">${days.map((d) => { const du = us.filter((u) => u.date === d), c = calOf(d);
      return `<div class="pv-day${d === today ? " pv-today" : ""}${!du.length ? " pv-empty" : ""}"><div class="pv-date">${dShort(d)}${d === today ? ' <span class="pill ok">heute</span>' : ""}</div>
        ${c.map((x) => `<div class="pv-cal pv-${esc(x.kind)}">${esc(x.title || x.kind)}</div>`).join("")}
        ${du.length ? du.map(unitHTML).join("") : '<p class="small muted">kein Plan</p>'}</div>`; }).join("")}</div>`;
  const go = (dd) => { planState.monday = new Date(planState.monday.getTime() + dd * 864e5); planPane(); };
  document.getElementById("pvprev").onclick = () => go(-7);
  document.getElementById("pvnext").onclick = () => go(7);
  document.getElementById("pvtoday").onclick = () => { planState.monday = null; planPane(); };
  document.getElementById("pvview").value = A ? A.id : "Gruppe";
  document.getElementById("pvview").onchange = (e) => { planState.view = e.target.value; planPane(); };
}

async function releasePane() {
  const $p = document.getElementById("pane");
  const today = isoDay(new Date());
  const { data: units } = await sb.from("units").select("id,date,slot,kw,released,free").gte("date", isoDay(new Date(Date.now() - 7 * 864e5))).order("date").order("slot").limit(40);
  $p.innerHTML = `<div class="card"><h3>Freigabe</h3><p class="muted">Athletinnen sehen freigegebene Tage bis einschließlich heute, nie künftige. Du kannst also ruhig im Voraus freigeben.</p>
    <div class="row"><label>Freigeben bis <input type="date" id="upto" value="${today}"></label><button class="btn" id="rel">Freigeben</button></div>
    <div class="tablewrap"><table><thead><tr><th>Tag</th><th>KW</th><th>Status</th></tr></thead><tbody>${(units || []).map((u) => `<tr><td>${dShort(u.date)}${u.slot === 2 ? " E2" : ""}${u.free ? ' <span class="pill">frei</span>' : ""}</td><td>${u.kw ?? ""}</td><td>${u.released ? `<span class="pill ok">freigegeben</span>` : `<span class="pill">nicht freigegeben</span>`}</td></tr>`).join("") || `<tr><td colspan="3" class="muted">Noch keine Einheiten. Erst unter „Plan hochladen“ übernehmen.</td></tr>`}</tbody></table></div></div>`;
  document.getElementById("rel").onclick = async () => {
    const upto = document.getElementById("upto").value;
    const { error } = await sb.from("units").update({ released: true, released_at: new Date().toISOString() }).lte("date", upto).eq("released", false);
    if (error) return toast(error.message);
    toast("Freigegeben"); releasePane();
  };
}

async function peoplePane() {
  const $p = document.getElementById("pane");
  const { data: people } = await sb.from("people").select("*").order("role").order("name");
  const { data: profiles } = await sb.from("profiles").select("*").order("code");
  const PROF = (profiles || []).map((x) => x.code);
  const IMPL = ["Kugel", "Diskus", "Speer", "Hammer"];
  $p.innerHTML = `<div class="card"><h3>Personen</h3>
    <div class="tablewrap"><table><thead><tr><th>Name</th><th>Rolle</th><th>Trainingstage</th><th>Profil · w/m</th><th>Einwilligung Papier</th><th>App bestätigt</th><th>aktiv</th><th></th></tr></thead><tbody>${(people || []).map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.role)}</td><td>${x.role === "athletin" ? `<div class="chips daysel" data-pid="${esc(x.id)}">${WD.map((w, i) => `<button type="button" data-d="${i + 1}" aria-pressed="${!!x.training_days?.includes(i + 1)}">${w}</button>`).join("")}</div><span class="small muted">${daysText(x.training_days)}</span><label class="check small"><input type="checkbox" class="pv" data-pid="${esc(x.id)}" ${x.preview ? "checked" : ""}> Vorschau künftiger Tage</label>` : x.role === "cotrainer" ? `<label class="check small"><input type="checkbox" class="mw" data-pid="${esc(x.id)}" ${x.may_write ? "checked" : ""}> darf Abweichungen festlegen und Tests bestätigen</label>` : ""}</td><td>${x.role === "athletin" ? `<select class="psel" data-pid="${esc(x.id)}" data-f="profile_code"><option value="">–</option>${PROF.map((c) => `<option ${c === x.profile_code ? "selected" : ""}>${esc(c)}</option>`).join("")}</select> <select class="psel" data-pid="${esc(x.id)}" data-f="sex"><option value="">w/m</option><option value="w" ${x.sex === "w" ? "selected" : ""}>w</option><option value="m" ${x.sex === "m" ? "selected" : ""}>m</option></select>` : ""}</td><td>${esc(x.consent_on || "")}</td><td>${x.consent_app_at ? esc(x.consent_app_at.slice(0, 10)) : x.role === "athletin" ? '<span class="pill warn">offen</span>' : ""}</td><td>${x.active ? "ja" : "nein"}</td><td>${x.role !== "planer" ? `<button class="btn ghost" data-reset="${esc(x.id)}" data-name="${esc(x.name)}">Passwort zurücksetzen</button>` : ""}</td></tr>`).join("")}</tbody></table></div>
    <form id="rf" class="row" hidden><span id="rname"></span><input id="rpw" minlength="8" required placeholder="Vorläufiges Passwort (mind. 8 Zeichen)" style="flex:1"><button class="btn">Setzen</button></form></div>
    <div class="card"><h3>Person freischalten</h3><p class="muted small">Die Athletin meldet sich einmal mit ihrer E-Mail an und schickt dir den angezeigten Code.</p>
    <form id="pf" class="row"><input id="pid" required placeholder="Code (ID)" style="flex:2 1 240px"><input id="pname" required placeholder="Name wie im Plan" style="flex:1 1 120px">
    <select id="prole"><option value="athletin">Athletin</option><option value="cotrainer">Co-Trainer</option></select>
    <span class="small">Tage</span><div class="chips" id="pdays">${WD.map((w, i) => `<button type="button" data-d="${i + 1}" aria-pressed="false">${w}</button>`).join("")}</div><select id="pprof"><option value="">Profil</option>${PROF.map((c) => `<option>${esc(c)}</option>`).join("")}</select><select id="psex"><option value="">w/m</option><option value="w">w</option><option value="m">m</option></select><label class="small">Einwilligung <input type="date" id="pcons"></label><button class="btn">Freischalten</button></form></div>
    <div class="card"><h3>Profile</h3><p class="small muted">Umfang: Wiederholungen bei Kraft und Sprüngen in Prozent des Gruppenplans. Prozentwerte der Last bleiben gleich und beziehen sich auf den eigenen Maximaltest. Geräte erscheinen bei der Technik passend zu w/m.</p>
    <div class="tablewrap"><table><thead><tr><th>Profil</th><th>Umfang %</th>${IMPL.map((i) => `<th>${i} w / m</th>`).join("")}<th>gesperrte Übungen</th><th></th></tr></thead><tbody>${(profiles || []).map((x) => `<tr data-code="${esc(x.code)}"><td><b>${esc(x.code)}</b></td><td><input class="pf-f" type="number" step="5" value="${Math.round(Number(x.volume_factor) * 100)}" style="width:70px"></td>${IMPL.map((i) => `<td><input class="pf-i" data-i="${i}" data-s="w" value="${esc(x.implements?.[i]?.w || "")}" style="width:64px"> <input class="pf-i" data-i="${i}" data-s="m" value="${esc(x.implements?.[i]?.m || "")}" style="width:64px"></td>`).join("")}<td><input class="pf-b" value="${esc((x.blocked || []).join(", "))}" placeholder="Name wie im Katalog"></td><td><button class="btn ghost pf-save">Speichern</button></td></tr>`).join("")}</tbody></table></div></div>`;
  let resetId = null;
  $p.querySelectorAll("[data-reset]").forEach((b) => (b.onclick = () => {
    resetId = b.dataset.reset; const f = document.getElementById("rf"); f.hidden = false;
    document.getElementById("rname").textContent = `Neues Passwort für ${b.dataset.name}:`; document.getElementById("rpw").focus();
  }));
  document.getElementById("rf").onsubmit = async (e) => {
    e.preventDefault();
    const { error } = await sb.rpc("reset_password", { target: resetId, new_password: document.getElementById("rpw").value });
    if (error) return toast("Nicht gesetzt: " + error.message);
    toast("Passwort gesetzt. Gib es der Athletin weiter; sie kann es danach unter „Passwort“ ändern.");
    document.getElementById("rf").hidden = true; document.getElementById("rpw").value = "";
  };
  document.querySelectorAll("#pdays button").forEach((b) => (b.onclick = () => b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"))));
  $p.querySelectorAll(".daysel").forEach((g) => g.querySelectorAll("button").forEach((b) => (b.onclick = async () => {
    b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"));
    const days = [...g.querySelectorAll('[aria-pressed="true"]')].map((x) => +x.dataset.d);
    const { error } = await sb.from("people").update({ training_days: days.length ? days : null }).eq("id", g.dataset.pid);
    if (error) return toast("Nicht gespeichert: " + error.message);
    g.nextElementSibling.textContent = daysText(days); toast("Trainingstage gespeichert");
  })));
  $p.querySelectorAll(".mw").forEach((cb) => (cb.onchange = async () => {
    const { error } = await sb.from("people").update({ may_write: cb.checked }).eq("id", cb.dataset.pid);
    toast(error ? "Nicht gespeichert: " + error.message : cb.checked ? "Schreibrecht an" : "Schreibrecht aus: nur noch lesen");
  }));
  $p.querySelectorAll(".pv").forEach((cb) => (cb.onchange = async () => {
    const { error } = await sb.from("people").update({ preview: cb.checked }).eq("id", cb.dataset.pid);
    toast(error ? "Nicht gespeichert: " + error.message : cb.checked ? "Vorschau an: sieht alle freigegebenen Tage" : "Vorschau aus");
  }));
  $p.querySelectorAll(".psel").forEach((sel) => (sel.onchange = async () => {
    const { error } = await sb.from("people").update({ [sel.dataset.f]: sel.value || null }).eq("id", sel.dataset.pid);
    toast(error ? "Nicht gespeichert: " + error.message : "Gespeichert");
  }));
  $p.querySelectorAll(".pf-save").forEach((b) => (b.onclick = async () => {
    const tr = b.closest("tr"); const impl = {};
    tr.querySelectorAll(".pf-i").forEach((i) => { if (i.value.trim()) (impl[i.dataset.i] ||= {})[i.dataset.s] = i.value.trim(); });
    const row = { volume_factor: Number(tr.querySelector(".pf-f").value) / 100, implements: impl, blocked: tr.querySelector(".pf-b").value.split(",").map((x) => x.trim()).filter(Boolean) };
    const { error } = await sb.from("profiles").update(row).eq("code", tr.dataset.code);
    toast(error ? "Nicht gespeichert: " + error.message : `Profil ${tr.dataset.code} gespeichert`);
  }));
  document.getElementById("pf").onsubmit = async (e) => {
    e.preventDefault();
    const row = { id: document.getElementById("pid").value.trim(), name: document.getElementById("pname").value.trim(), role: document.getElementById("prole").value,
      profile_code: document.getElementById("pprof").value || null, sex: document.getElementById("psex").value || null, consent_on: document.getElementById("pcons").value || null,
      training_days: [...document.querySelectorAll('#pdays [aria-pressed="true"]')].map((b) => +b.dataset.d) };
    if (!row.training_days.length) row.training_days = null;
    const { error } = await sb.from("people").insert(row);
    if (error) return toast("Nicht gespeichert: " + error.message);
    toast(`${row.name} freigeschaltet`); peoplePane();
  };
}

// ───────────── Einwilligung ─────────────
function consentScreen(me) {
  $app.innerHTML = `<div class="card" style="max-width:620px">
    <h1>Bevor es losgeht</h1>
    <p>In dieser App führst du dein Trainingstagebuch. Dafür werden gespeichert:</p>
    <ul><li>dein Name, deine E-Mail und dein Geburtsjahr,</li><li>deine Trainingsdoku: Bewertungen, Gewichte, Würfe, Kommentare,</li><li>dein Befinden, auch <b>krank oder verletzt</b>,</li><li>Testwerte und Wettkampfergebnisse (die sieht die ganze Gruppe).</li></ul>
    <p>Tagebuch und Befinden sehen nur du und deine Trainer. Die Daten liegen auf einem Server in Frankfurt. Du kannst die Einwilligung jederzeit beim Trainer widerrufen.</p>
    <p><a href="../docs/einwilligung.html" target="_blank" rel="noopener">Vollständigen Text lesen</a></p>
    <label class="check" style="color:var(--ink)"><input type="checkbox" id="ok"> Ich habe den Text gelesen und willige ein.</label>
    <p class="small muted">Unter 18? Dann brauchst du zusätzlich die unterschriebene Einwilligung deiner Eltern auf Papier.</p>
    <button class="btn" id="go" disabled>Einwilligen und weiter</button></div>`;
  const ok = document.getElementById("ok"), go = document.getElementById("go");
  ok.onchange = () => (go.disabled = !ok.checked);
  go.onclick = async () => {
    const { error } = await sb.rpc("accept_consent");
    if (error) return toast("Nicht gespeichert: " + error.message);
    me.consent_app_at = new Date().toISOString(); athleteView(me);
  };
}

// ───────────── Abweichungen ─────────────
const DEV_KINDS = { last_prozent: "Last ändern (%)", umfang_prozent: "Umfang ändern (%)", block_weglassen: "Hauptblock weglassen", hinweis: "Nur Hinweis an die Athletin" };
const REASONS = ["Wiedereinstieg", "krank", "verletzt", "Wettkampf", "Schule", "Test", "Sonstiges"];
const devText = (d) => d.kind === "last_prozent" ? `Last ${d.value?.v > 0 ? "+" : ""}${d.value?.v} %` : d.kind === "umfang_prozent" ? `Umfang ${d.value?.v > 0 ? "+" : ""}${d.value?.v} %` : d.kind === "block_weglassen" ? `ohne ${d.value?.block}` : "Hinweis";

/** Abweichungen auf die geparsten Planzeilen anwenden (vor planFor) */
function applyDeviations(items, rm, devs) {
  let out = items.map((i) => JSON.parse(JSON.stringify(i)));
  const rmAdj = { ...rm }; const notes = [];
  for (const d of devs) {
    const v = Number(d.value?.v) || 0;
    if (d.kind === "last_prozent") {
      for (const k in rmAdj) rmAdj[k] = rmAdj[k] * (1 + v / 100);
      out.forEach((i) => { if (i.type === "strength") i.note = [i.note, `Last ${v > 0 ? "+" : ""}${v} %`].filter(Boolean).join(" · "); });
    } else if (d.kind === "umfang_prozent") {
      const f = 1 + v / 100, r = (x) => Math.max(1, Math.round(x * f));
      out.forEach((i) => {
        if (i.setGroups) i.setGroups = i.setGroups.map((g) => ({ ...g, sets: r(g.sets) }));
        if (i.type === "series" || i.type === "circuit" || i.type === "sequence") i.rounds = r(i.rounds);
        if (i.type === "runs") i.runs = r(i.runs);
        if (i.type === "count") i.count = Math.round(i.count * f);
      });
    } else if (d.kind === "block_weglassen") out = out.filter((i) => i.block !== d.value?.block);
    notes.push(`${devText(d)} · ${d.reason}${d.note ? " · " + d.note : ""}`);
  }
  return { items: out, rm: rmAdj, notes };
}

async function deviationForm(box, me, people, athleteId = null, reason = "Wiedereinstieg") {
  const today = isoDay(new Date());
  const { data: units } = await sb.from("units").select("id,date,slot").gte("date", today).order("date").order("slot").limit(30);
  if (!(units || []).length) return (box.innerHTML = `<p class="muted">Es sind noch keine kommenden Einheiten hochgeladen.</p>`);
  box.innerHTML = `<form class="card" id="dvf" style="margin-top:8px">
    <h3>Abweichung festlegen</h3>
    <div class="row"><label>Athletin <select id="dva">${(people || []).map((p) => `<option value="${esc(p.id)}" ${p.id === athleteId ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>
      <label>ab <select id="dvu">${units.map((u) => `<option value="${u.id}">${dShort(u.date)}${u.slot === 2 ? " E2" : ""}</option>`).join("")}</select></label>
      <label>für <select id="dvn">${[1, 2, 3, 4, 5].map((n) => `<option value="${n}">${n} Einheit${n > 1 ? "en" : ""}</option>`).join("")}</select></label></div>
    <div class="row"><label>Art <select id="dvk">${Object.entries(DEV_KINDS).map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select></label>
      <label id="dvvl">Wert <input id="dvv" type="number" step="5" value="-10" style="width:80px"> %</label>
      <label id="dvbl" hidden>Block <select id="dvb">${HAUPTBLOECKE.map((b) => `<option>${esc(b)}</option>`).join("")}</select></label>
      <label>Anlass <select id="dvr">${REASONS.map((r) => `<option ${r === reason ? "selected" : ""}>${r}</option>`).join("")}</select></label></div>
    <input id="dvt" placeholder="Notiz an die Athletin (freiwillig)">
    <div class="row"><button class="btn">Speichern</button><span class="small muted">Die Athletin sieht die Anpassung oben in ihrem Tag; gesammelt werden daraus später deine Faustregeln.</span></div></form>`;
  const kind = document.getElementById("dvk");
  kind.onchange = () => { document.getElementById("dvvl").hidden = !kind.value.endsWith("prozent"); document.getElementById("dvbl").hidden = kind.value !== "block_weglassen"; };
  document.getElementById("dvf").onsubmit = async (e) => {
    e.preventDefault();
    const start = units.findIndex((u) => u.id === +document.getElementById("dvu").value);
    const sel = units.slice(start, start + +document.getElementById("dvn").value);
    const k = kind.value;
    const value = k.endsWith("prozent") ? { v: Number(document.getElementById("dvv").value) } : k === "block_weglassen" ? { block: document.getElementById("dvb").value } : null;
    const rows = sel.map((u) => ({ athlete_id: document.getElementById("dva").value, unit_id: u.id, kind: k, value, reason: document.getElementById("dvr").value, note: document.getElementById("dvt").value.trim() || null, author_id: me.id }));
    const { error } = await sb.from("deviations").insert(rows);
    if (error) return toast("Nicht gespeichert: " + error.message);
    toast(`Gespeichert für ${rows.length} Einheit${rows.length > 1 ? "en" : ""}`); box.innerHTML = "";
  };
}

// ───────────── Tagebuch je Athletin (Trainer) ─────────────
async function diaryPane(me) {
  const $p = document.getElementById("pane");
  const { data: people } = await sb.from("people").select("id,name,training_days,profile_code,sex").eq("role", "athletin").eq("active", true).order("name");
  const { data: profiles } = await sb.from("profiles").select("*");
  if (!(people || []).length) return ($p.innerHTML = `<div class="card"><p class="muted">Noch keine Athletinnen freigeschaltet.</p></div>`);
  let sel = diaryPane.sel && people.find((p) => p.id === diaryPane.sel) ? diaryPane.sel : people[0].id;
  $p.innerHTML = `<div class="row"><div class="chips" id="dpa">${people.map((p) => `<button type="button" data-id="${esc(p.id)}" aria-pressed="${p.id === sel}">${esc(p.name)}</button>`).join("")}</div>
    ${canWrite(me) ? '<button class="btn ghost" id="dpdev">Abweichung festlegen</button>' : ""}</div><div id="dpform"></div><div id="dplist" style="display:grid;gap:12px"><p class="muted">Lädt …</p></div>`;
  $p.querySelectorAll("#dpa button").forEach((b) => (b.onclick = () => { diaryPane.sel = b.dataset.id; diaryPane(me); }));
  if (canWrite(me)) document.getElementById("dpdev").onclick = () => deviationForm(document.getElementById("dpform"), me, people, sel, "Sonstiges");
  const ath = people.find((p) => p.id === sel);
  const since = isoDay(new Date(Date.now() - 21 * 864e5)), today = isoDay(new Date());
  const { data: allUnits } = await sb.from("units").select("id,date,slot,free,day_note").gte("date", since).lte("date", today).eq("released", true).order("date", { ascending: false }).order("slot");
  const units = (allUnits || []).filter((u) => seesDay(ath, u.date));
  const ids = units.map((u) => u.id);
  if (!ids.length) return (document.getElementById("dplist").innerHTML = `<p class="muted">In den letzten drei Wochen wurde nichts freigegeben.</p>`);
  const [{ data: lines }, { data: entries }, { data: tests }, { data: devs }] = await Promise.all([
    sb.from("plan_lines").select("*").in("unit_id", ids),
    sb.from("diary_entries").select("*, diary_items(*)").eq("athlete_id", sel).in("unit_id", ids),
    sb.from("tests").select("exercise_name,value,date").eq("athlete_id", sel).eq("test_type", "1RM").order("date", { ascending: false }),
    sb.from("deviations").select("*").eq("athlete_id", sel).in("unit_id", ids),
  ]);
  const rm0 = {}; for (const t of tests || []) if (t.exercise_name && !(t.exercise_name in rm0)) rm0[t.exercise_name] = Number(t.value);
  document.getElementById("dplist").innerHTML = units.map((u) => {
    if (u.free) return `<div class="card free-mini"><p><b>${dShort(u.date)}</b> · trainingsfrei${u.day_note ? " – " + esc(u.day_note) : ""}</p></div>`;
    const e = (entries || []).find((x) => x.unit_id === u.id);
    const its = (lines || []).filter((l) => l.unit_id === u.id).map((l) => ({ ...l.parsed, lineId: l.id, pos: l.position ?? l.parsed.pos, block: l.block })).sort((a, b) => (a.pos ?? 99) - (b.pos ?? 99));
    const pr = applyProfile(its, (profiles || []).find((x) => x.code === ath.profile_code), ath.sex);
    const adj = applyDeviations(pr.items, rm0, (devs || []).filter((d) => d.unit_id === u.id));
    const plan = planFor(ath.name, adj.items, adj.rm);
    const di = new Map((e?.diary_items || []).map((i) => [`${i.plan_line_id}|${i.actual?.name || ""}`, i]));
    const rsc = e?.scale ?? scaleOf(u.date);
    const blocks = []; for (const x of plan) { const l = blocks[blocks.length - 1]; if (l && l.block === x.block) l.items.push(x); else blocks.push({ block: x.block, items: [x] }); }
    const head = `<div class="row" style="justify-content:space-between"><h3>${dShort(u.date)}${u.slot === 2 ? " E2" : ""}</h3>${e ? `<span class="row">${entryPills(e)}${e.absence ? "" : e.day_rating != null ? dot(e.day_rating, rsc) : '<span class="pill">Tag gesamt fehlt</span>'}</span>` : `<span class="pill warn">nicht dokumentiert</span>`}</div>`;
    const meta = e ? `${(e.chips || []).length ? `<p class="small">${esc(e.chips.join(" · "))}</p>` : ""}${e.note ? `<p class="small">„${esc(e.note)}“</p>` : ""}` : "";
    const body = blocks.map((b) => {
      const doneI = di.get(`${b.items[0].lineId}|DONE:${b.block}`)?.actual;
      const setI = di.get(`${b.items[0].lineId}|SET:${b.block}`), skI = di.get(`${b.items[0].lineId}|SKIP:${b.block}`)?.actual;
      if (skI?.skip) return `<div class="blk"><h3>${esc(b.block)}<span class="pill bad">✕ nicht gemacht${skI.reason ? " · " + esc(skI.reason) : ""}</span></h3>${skI.note ? `<div class="item idetail">„${esc(skI.note)}“</div>` : ""}</div>`;
      return `<div class="blk"><h3>${esc(b.block)}${setI?.rating != null ? dot(setI.rating, rsc) : ""}${doneI?.done ? '<span class="pill ok">✓ erledigt</span>' : ""}</h3>${b.items.map((x) => {
        const i = di.get(`${x.lineId}|${x.name}`); const a = i?.actual || {};
        if (a.skip) return `<div class="item"><div class="ihead"><span class="iname" style="text-decoration:line-through;opacity:.7">${esc(x.name)}</span><span class="pill bad">✕ nicht gemacht</span></div>${a.note ? `<div class="idetail">„${esc(a.note)}“</div>` : ""}</div>`;
        const ist = [a.sets?.length > 1 ? "Ist " + a.sets.map((g) => `${g.ist || "–"}${g.kg != null ? " · " + String(g.kg).replace(".", ",") + " kg" : ""}`).join(" + ") : "",
          !(a.sets?.length > 1) && a.ist && istOf(a.ist) !== istOf(x.dose) ? `Ist ${a.ist}` : "", !(a.sets?.length > 1) && a.kg != null ? `${String(a.kg).replace(".", ",")} kg` : "", a.done === true ? "✓" : a.done === false ? "nicht erledigt" : "",
          (a.wuerfe || []).map((w) => { const c = w.count ?? throwCount(w.n); return `${w.form || "Würfe"}${w.geraet ? " (" + w.geraet + ")" : ""}: ${w.n}${c != null && String(c) !== String(w.n).trim() ? " = " + c : ""}`; }).join(" · "), (i?.chips || []).join(", ")].filter(Boolean).join(" · ");
        return `<div class="item"><div class="ihead"><span class="iname">${x.replaced ? `<span class="tag">statt ${esc(x.replaced)}</span>` : ""}${esc(x.name)}</span><span class="idose">${doseHTML(x.dose)}</span></div>${ist || i?.rating != null ? `<div class="idetail">${i?.rating != null ? dot(i.rating, rsc) + " " : ""}${esc(ist)}</div>` : ""}</div>`;
      }).join("")}</div>`;
    }).join("");
    return `<div class="card">${head}${adj.notes.length ? `<p class="small"><span class="pill warn">angepasst</span> ${esc(adj.notes.join(" · "))}</p>` : ""}${meta}${e?.absence ? "" : body}</div>`;
  }).join("");
}

// ───────────── Sicherung ─────────────
async function backupPane() {
  const $p = document.getElementById("pane");
  $p.innerHTML = `<div class="card"><h3>Sicherung</h3><p class="muted">Lädt alle Daten als Excel-Datei herunter: Personen, Pläne, Tagebuch, Tests, Ergebnisse, Abweichungen und Kalender. Am besten wöchentlich im Vereinskonto ablegen.</p>
    <div class="row"><button class="btn" id="bk">Sicherung herunterladen</button><span class="small muted" id="bkm"></span></div></div>`;
  document.getElementById("bk").onclick = async () => {
    const $m = document.getElementById("bkm"); const wb = XLSX.utils.book_new();
    const tables = ["app_meta", "profiles", "exercises", "people", "units", "plan_lines", "diary_entries", "diary_items", "tests", "results", "deviations", "calendar_entries", "rules", "comments"];
    for (const t of tables) {
      $m.textContent = `Lese ${t} …`;
      let rows = [], from = 0;
      for (;;) {
        const { data, error } = await sb.from(t).select("*").range(from, from + 999);
        if (error) return ($m.textContent = `${t}: ${error.message}`);
        rows = rows.concat(data); if (data.length < 1000) break; from += 1000;
      }
      const flat = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v !== null && typeof v === "object" ? JSON.stringify(v) : v])));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(flat.length ? flat : [{ leer: "" }]), t.slice(0, 31));
    }
    XLSX.writeFile(wb, `Trainingsplanung_Sicherung_${isoDay(new Date())}.xlsx`);
    await sb.from("app_meta").upsert({ key: "last_backup", value: new Date().toISOString(), updated_at: new Date().toISOString() });
    $m.textContent = "Fertig. Datei im Vereinskonto ablegen.";
  };
}

// ───────────── Als App installieren ─────────────
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
let installEvt = null;
window.addEventListener?.("beforeinstallprompt", (e) => { e.preventDefault(); installEvt = e; installHint(); });
function installHint() {
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone;
  let dismissed = false; try { dismissed = localStorage.getItem("installHint") === "weg"; } catch {}
  if (standalone || dismissed || document.getElementById("inst")) return;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (!installEvt && !ios) return;
  const box = document.createElement("div");
  box.id = "inst"; box.className = "card install";
  box.innerHTML = installEvt
    ? `<p><b>Als App aufs Handy:</b> Symbol auf den Startbildschirm legen, dann öffnet sich die App direkt.</p><div class="row"><button class="btn" id="instgo">Installieren</button><button class="btn ghost" id="instno">Später</button></div>`
    : `<p><b>Als App aufs Handy:</b> In Safari unten auf <b>Teilen</b> <span aria-hidden="true">⬆︎</span> tippen, dann <b>„Zum Home-Bildschirm“</b>.</p><div class="row"><button class="btn ghost" id="instno">Verstanden</button></div>`;
  document.getElementById("app").prepend(box);
  const go = document.getElementById("instgo");
  if (go) go.onclick = async () => { installEvt.prompt(); await installEvt.userChoice; installEvt = null; box.remove(); };
  document.getElementById("instno").onclick = () => { try { localStorage.setItem("installHint", "weg"); } catch {} box.remove(); };
}

start().then(() => setTimeout(installHint, 800));
