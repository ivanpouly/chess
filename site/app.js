// Site statique : lit data/games.json (résumés) et data/games/<id>.json (détail d'une partie),
// ou data/joueurs/<slug>/… pour un autre joueur (?joueur=<slug>).
// Les statistiques sont calculées ici, dans le navigateur, pour que tes annotations
// (misclicks confirmés ou rejetés) les modifient immédiatement.

const S = {
  meta: {}, games: [], labels: {},
  sort: { key: "end_time", dir: -1 },
  game: null, ply: 0,
};
// Joueur affiché : le joueur principal (data/) ou un autre (?joueur=<slug>, data/joueurs/<slug>/).
// Les annotations, le répertoire et l'entraînement sont gardés à part pour chaque joueur.
const PLAYER = new URLSearchParams(location.search).get("joueur");
const DATA = PLAYER ? `data/joueurs/${encodeURIComponent(PLAYER)}/` : "data/";
const KEY_SUFFIX = PLAYER ? ":" + PLAYER : "";
const LS_KEY = "chess-labels-v1" + KEY_SUFFIX;
const $ = (sel) => document.querySelector(sel);

// ---------------------------------------------------------------- utilitaires
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmt = (x, d = 0) => (x === null || x === undefined || Number.isNaN(x) ? "–" : x.toFixed(d));
const signed = (x, d = 0) => (x === null || x === undefined ? "–" : (x > 0 ? "+" : "") + x.toFixed(d));
const mean = (a) => { a = a.filter((x) => x !== null && x !== undefined); return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null; };
const se = (a) => { a = a.filter((x) => x !== null && x !== undefined); if (a.length < 2) return null; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1) / a.length); };
const pct = (k, n) => (n ? (100 * k) / n : null);
const date = (t) => new Date(t * 1000).toLocaleDateString("fr-CH");
const clockStr = (s) => (s === null || s === undefined ? "–" : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`);
const T = () => S.meta.thresholds || {};

function chip(delta) {
  if (delta === null || delta === undefined) return `<span class="chip zero">–</span>`;
  const t = T().SIGNAL_THRESHOLD ?? 10;
  const cls = delta >= t ? "pos" : delta <= -t ? "neg" : "zero";
  return `<span class="chip ${cls}" title="variation de ton % de gain pendant la phase">${signed(delta)}</span>`;
}

// ---------------------------------------------------------------- annotations
function loadLabels(base) {
  let local = {};
  try { local = JSON.parse(localStorage.getItem(LS_KEY) || "{}"); } catch (e) { /* stockage indisponible */ }
  S.labels = { ...base, ...local };
}
function saveLabels() { try { localStorage.setItem(LS_KEY, JSON.stringify(S.labels)); } catch (e) { /* ignore */ } }
function labelOf(id) { return (S.labels[id] = S.labels[id] || { mc: {}, note: "" }); }

// Un coup est-il un misclick ? Ton annotation l'emporte sur la détection automatique.
function isMisclick(g, b) {
  const v = S.labels[g.id]?.mc?.[b.ply];
  return v === undefined ? b.kind === "misclick" : v;
}
function realBlunders(g) { return g.blunders.filter((b) => !isMisclick(g, b)); }
function misclicks(g) { return g.blunders.filter((b) => isMisclick(g, b)); }

// ---------------------------------------------------------------- filtres globaux
function filtered() {
  const tc = $("#f-tc").value, since = $("#f-since").value, rated = $("#f-rated").checked;
  const sinceT = since ? new Date(since + "-01").getTime() / 1000 : 0;
  return S.games.filter((g) => (!tc || g.time_class === tc) && g.end_time >= sinceT && (!rated || g.rated));
}

function parseHash() {
  const [path, query] = (location.hash || "#/ouvertures").slice(2).split("?");
  return { parts: path.split("/"), params: new URLSearchParams(query || "") };
}

// ---------------------------------------------------------------- démarrage
async function init() {
  const res = await fetch(DATA + "games.json", { cache: "no-cache" });
  if (!res.ok) { $("#view").innerHTML = "<p>Pas de données : lance d'abord <code>python3 run.py</code>.</p>"; return; }
  const data = await res.json();
  S.meta = data.meta; S.games = data.games;
  let base = {};
  if (!PLAYER) try { const r = await fetch("data/labels.json", { cache: "no-cache" }); if (r.ok) base = await r.json(); } catch (e) { /* facultatif */ }
  loadLabels(base);
  await playerPicker();

  const classes = [...new Set(S.games.map((g) => g.time_class))];
  $("#f-tc").innerHTML += classes.map((c) => `<option>${c}</option>`).join("");
  for (const id of ["#f-tc", "#f-since", "#f-rated"]) $(id).addEventListener("change", route);
  $("#export-labels").onclick = exportLabels;
  $("#import-labels").onchange = importLabels;
  const t = T();
  const per = S.meta.period;
  $("#footer").textContent = `${S.meta.username}${per ? ` (${per[0] ?? "début"} → ${per[1] ?? "aujourd'hui"})` : ""} · ${S.games.length} parties analysées · mis à jour ${S.meta.generated_at} · ` +
    `Stockfish profondeur ${t.ENGINE_DEPTH} · gaffe = perte ≥ ${t.BLUNDER} pts de % de gain · ouverture = ${t.OPENING_END_PLY / 2} premiers coups`;
  window.addEventListener("hashchange", route);
  document.addEventListener("keydown", onKey);
  route();
}

// Sélecteur de joueur (data/joueurs.json, écrit par run.py), affiché s'il y a plusieurs joueurs.
async function playerPicker() {
  if (PLAYER) $("header h1").textContent = `Parties de ${S.meta.username}`;
  let list = [];
  try { const r = await fetch("data/joueurs.json", { cache: "no-cache" }); if (r.ok) list = await r.json(); } catch (e) { /* facultatif */ }
  if (list.length < 2) return;
  const label = document.createElement("label");
  label.innerHTML = `Joueur <select id="f-player">${list.map((p) => `<option value="${esc(p.slug ?? "")}" ${(p.slug ?? null) === PLAYER ? "selected" : ""}>
    ${esc(p.name)}${p.since || p.until ? ` (${esc(p.since ?? "…")} → ${esc(p.until ?? "…")})` : ""}</option>`).join("")}</select>`;
  $(".filters").prepend(label);
  $("#f-player").onchange = (e) => {
    const slug = e.target.value;
    location.href = location.pathname + (slug ? `?joueur=${encodeURIComponent(slug)}` : "") + location.hash;
  };
}

function exportLabels() {
  const blob = new Blob([JSON.stringify(S.labels, null, 1)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = "labels.json"; a.click();
}
async function importLabels(ev) {
  const file = ev.target.files[0]; if (!file) return;
  S.labels = { ...S.labels, ...JSON.parse(await file.text()) }; saveLabels(); route();
}

function route() {
  const { parts, params } = parseHash();
  document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("active", a.getAttribute("href") === "#/" + parts[0]));
  if (parts[0] === "parties") return viewGames(params);
  if (parts[0] === "partie") return viewGame(parts[1], params);
  if (parts[0] === "temps") return viewTime();
  if (parts[0] === "repertoire") return viewRepertoire(params);
  if (parts[0] === "arbre") return viewTree(params);
  if (parts[0] === "bilan") {  // bilan.js est un module, chargé après app.js
    if (window.Bilan) return window.Bilan.view(params);
    $("#view").innerHTML = "<p>Chargement…</p>";
    return window.addEventListener("bilan-ready", route, { once: true });
  }
  if (parts[0] === "entrainement") {  // trainer.js est un module, chargé après app.js
    if (window.Trainer) return window.Trainer.view(params);
    $("#view").innerHTML = "<p>Chargement…</p>";
    return window.addEventListener("trainer-ready", route, { once: true });
  }
  if (parts[0] === "construire") {  // builder.js est un module, chargé après app.js
    if (window.Builder) return window.Builder.view(params);
    $("#view").innerHTML = "<p>Chargement…</p>";
    return window.addEventListener("builder-ready", route, { once: true });
  }
  return viewOpenings();
}

// ---------------------------------------------------------------- vue Ouvertures
function aggregate(list) {
  const n = list.length;
  const od = list.map((g) => g.phases.opening?.delta);
  const exits = list.filter((g) => g.book_exit);
  return {
    n,
    score: pct(list.reduce((s, g) => s + g.score, 0), n),
    open: mean(od), openSe: se(od),
    plus: pct(list.filter((g) => g.phases.opening?.signal === 1).length, n),
    minus: pct(list.filter((g) => g.phases.opening?.signal === -1).length, n),
    exitMove: mean(exits.map((g) => Math.ceil(g.book_exit.ply / 2))),
    exitMe: pct(exits.filter((g) => g.book_exit.me).length, exits.length),
    openErr: mean(list.map((g) => g.opening_errors.filter((e) => e.loss >= (T().MISTAKE ?? 20)).length)),
    openAcc: mean(list.map((g) => g.phases.opening?.accuracy)),
    mid: mean(list.map((g) => g.phases.middlegame?.delta)),
    blunders: mean(list.map((g) => realBlunders(g).length)),
  };
}

function aggCells(a) {
  const small = a.n < 20 ? ` <span class="small-n" title="moins de 20 parties : très bruité">⚠</span>` : "";
  return `<td>${a.n}${small}</td><td>${fmt(a.score)} %</td>
    <td>${chip(a.open)} <span class="muted">±${fmt(a.openSe)}</span></td>
    <td><span class="pos">${fmt(a.plus)}</span> / <span class="neg">${fmt(a.minus)}</span></td>
    <td>${fmt(a.exitMove, 1)} <span class="muted">(${fmt(a.exitMe)} % par toi)</span></td>
    <td>${fmt(a.openErr, 2)}</td><td>${fmt(a.openAcc)}</td>
    <td>${chip(a.mid)}</td><td>${fmt(a.blunders, 2)}</td>`;
}

function viewOpenings() {
  const games = filtered();
  const head = `<tr><th class="left">Ouverture</th><th>Parties</th><th>Score</th>
    <th title="Variation moyenne de ton % de gain sur les ${T().OPENING_END_PLY / 2} premiers coups, ± erreur-type">Δ ouverture</th>
    <th title="% de parties où tu sors de l'ouverture nettement mieux / nettement moins bien">+ / − %</th>
    <th title="Coup moyen de sortie de la théorie (premier coup joué dans moins de ${T().MASTERS_MIN_GAMES} parties de maîtres ; lignes nommées en repli), et qui en sort">Sortie théorie</th>
    <th title="Erreurs (perte ≥ ${T().MISTAKE} pts) par partie dans l'ouverture">Err. ouv./partie</th>
    <th>Précision ouv.</th><th title="Variation moyenne de ton % de gain pendant le milieu de jeu">Δ milieu</th>
    <th title="Gaffes par partie, misclicks exclus">Gaffes/partie</th></tr>`;
  let html = `<p class="note">Une ouverture est jugée sur <b>Δ ouverture</b> : de combien ton % de gain a monté ou baissé pendant les
    ${T().OPENING_END_PLY / 2} premiers coups (+10 ≈ +0,6 pion à partir de l'égalité). C'est bien moins bruité que le score, qui dépend surtout du milieu de jeu et des gaffes.
    Le ± est l'erreur-type : un écart plus petit que 2× ce nombre n'est pas distinguable du hasard. ⚠ = moins de 20 parties. Clique sur une ligne pour voir les parties.</p>`;
  for (const [color, title] of [["white", "Avec les Blancs"], ["black", "Avec les Noirs"]]) {
    const mine = games.filter((g) => g.color === color);
    html += `<h2>${title} — ${mine.length} parties</h2><table>${head}<tr class="group"><td>Total</td>${aggCells(aggregate(mine))}</tr>`;
    const structs = groupBy(mine, (g) => g.structure);
    for (const [st, list] of sortedGroups(structs)) {
      html += `<tr class="group click" data-q="color=${color}&structure=${encodeURIComponent(st)}"><td>${esc(st)}</td>${aggCells(aggregate(list))}</tr>`;
      for (const [fam, fl] of sortedGroups(groupBy(list, (g) => g.family))) {
        html += `<tr class="sub click" data-q="color=${color}&family=${encodeURIComponent(fam)}"><td>${esc(fam)}</td>${aggCells(aggregate(fl))}</tr>`;
      }
    }
    html += `</table>`;
  }
  $("#view").innerHTML = html;
  document.querySelectorAll("tr[data-q]").forEach((tr) => (tr.onclick = () => (location.hash = "#/parties?" + tr.dataset.q)));
}

function groupBy(list, key) {
  const m = new Map();
  for (const x of list) { const k = key(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return m;
}
const sortedGroups = (m) => [...m.entries()].sort((a, b) => b[1].length - a[1].length);

// ---------------------------------------------------------------- vue Parties
// Genre de partie (pipeline/story.py) : libellé court pour la liste et le filtre.
const STORY_TYPES = {
  domination: "Domination", serree: "Serrée", retournement: "Retournement", remontee: "Remontée / gâchée",
  montagnes: "Montagnes russes", nulle: "Nulle", rebondissements: "Nulle à rebondissements",
  gachee: "Nulle (gain laissé)", sauvee: "Nulle sauvée",
};
const storyLabel = (g) => {
  const st = g.story; if (!st) return "–";
  if (st.type === "domination") return g.result === "W" ? "Domination" : "Dominé";
  if (st.type === "remontee") return g.result === "W" ? "Remontée" : "Victoire gâchée";
  return STORY_TYPES[st.type] || st.type;
};
const storyTags = (st) => (st && st.tags.length ? st.tags.map((t) => `<span class="tag t-${esc(t.k.split("-")[0])}">${esc(t.t)}</span>`).join(" ") : "");

const COLS = [
  ["end_time", "Date", (g) => date(g.end_time), (g) => g.end_time],
  ["time_class", "Cadence", (g) => g.time_control, (g) => g.time_class],
  ["color", "Couleur", (g) => (g.color === "white" ? "♔" : "♚"), (g) => g.color],
  ["opponent", "Adversaire", (g) => `${esc(g.opponent)} <span class="muted">${g.opp_elo ?? ""}</span>`, (g) => g.opp_elo],
  ["family", "Ouverture", (g) => `<span title="${esc(g.opening)}">${esc(g.family)}</span>`, (g) => g.family],
  ["result", "Rés.", (g) => `<span class="res-${g.result}">${{ W: "1", D: "½", L: "0" }[g.result]}</span> <span class="muted">${esc(g.reason)}</span>`, (g) => g.score],
  ["story", "Genre", (g) => `<span title="${esc(g.story?.headline ?? "")}">${esc(storyLabel(g))}</span>`, (g) => storyLabel(g)],
  ["open", "Δ ouverture", (g) => chip(g.phases.opening?.delta), (g) => g.phases.opening?.delta ?? -999],
  ["mid", "Δ milieu", (g) => chip(g.phases.middlegame?.delta), (g) => g.phases.middlegame?.delta ?? -999],
  ["end", "Δ finale", (g) => chip(g.phases.endgame?.delta), (g) => g.phases.endgame?.delta ?? -999],
  ["exit", "Sortie théorie", (g) => (g.book_exit ? `${esc(g.book_exit.move)} <span class="muted">${g.book_exit.me ? "toi" : "adv."}</span>` : "–"), (g) => g.book_exit?.ply ?? 999],
  ["oerr", "Pire erreur ouv.", (g) => worstOpening(g), (g) => -Math.max(0, ...g.opening_errors.map((e) => e.loss))],
  ["bl", "Gaffes", (g) => { const r = realBlunders(g).length, m = misclicks(g).length; return `${r}${m ? ` <span class="muted">+${m} misclick</span>` : ""}`; }, (g) => realBlunders(g).length],
  ["acc", "Précision", (g) => fmt(g.accuracy), (g) => g.accuracy],
];

function worstOpening(g) {
  if (!g.opening_errors.length) return `<span class="muted">aucune</span>`;
  const e = g.opening_errors.reduce((a, b) => (b.loss > a.loss ? b : a));
  return `${esc(e.move)} <span class="neg">−${fmt(e.loss)}</span>`;
}

function viewGames(params) {
  let games = filtered();
  const f = Object.fromEntries(params.entries());
  if (f.color) games = games.filter((g) => g.color === f.color);
  if (f.family) games = games.filter((g) => g.family === f.family);
  if (f.opening) games = games.filter((g) => g.opening === f.opening);
  if (f.structure) games = games.filter((g) => g.structure === f.structure);
  if (f.result) games = games.filter((g) => g.result === f.result);
  if (f.ligne) { const pre = f.ligne.split(" "); games = games.filter((g) => g.moves && pre.every((m, i) => g.moves[i] === m)); }
  if (f.story) games = games.filter((g) => storyLabel(g) === f.story);
  if (f.signal) games = games.filter((g) => String(g.phases.opening?.signal) === f.signal);
  const col = COLS.find((c) => c[0] === S.sort.key) || COLS[0];
  games = [...games].sort((a, b) => { const x = col[3](a), y = col[3](b); return (x > y ? 1 : x < y ? -1 : 0) * S.sort.dir; });

  const families = [...new Set(S.games.map((g) => g.family))].sort();
  const sel = (name, label, opts) => `<select data-f="${name}"><option value="">${label}</option>${opts.map(([v, l]) => `<option value="${esc(v)}" ${f[name] === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
  let html = `<div class="filters" style="margin-bottom:10px">
    ${sel("color", "couleur", [["white", "Blancs"], ["black", "Noirs"]])}
    ${sel("result", "résultat", [["W", "gagnées"], ["D", "nulles"], ["L", "perdues"]])}
    ${sel("family", "ouverture", families.map((x) => [x, x]))}
    ${sel("story", "genre", [...new Set(S.games.map(storyLabel))].sort().map((x) => [x, x]))}
    ${sel("signal", "signal ouverture", [["1", "ouverture +"], ["0", "ouverture ="], ["-1", "ouverture −"]])}
    ${f.structure ? `<span class="chip zero">${esc(f.structure)}</span>` : ""}
    ${f.opening ? `<span class="chip zero">${esc(f.opening)}</span>` : ""}
    ${f.ligne ? `<span class="chip zero">${esc(lineStr(f.ligne.split(" ")))}</span>` : ""}
    <span class="muted">${games.length} parties</span></div>`;
  html += `<table><tr>${COLS.map((c) => `<th class="sortable ${["color", "opponent", "family", "story", "exit", "oerr"].includes(c[0]) ? "left" : ""}" data-k="${c[0]}">${c[1]}${S.sort.key === c[0] ? (S.sort.dir > 0 ? " ▲" : " ▼") : ""}</th>`).join("")}</tr>`;
  for (const g of games) {
    html += `<tr class="click" data-id="${g.id}">${COLS.map((c, i) => `<td class="${["color", "opponent", "family", "story", "exit", "oerr"].includes(c[0]) ? "left" : ""}">${c[2](g)}</td>`).join("")}</tr>`;
  }
  $("#view").innerHTML = html + "</table>";
  document.querySelectorAll("tr[data-id]").forEach((tr) => (tr.onclick = () => (location.hash = "#/partie/" + tr.dataset.id)));
  document.querySelectorAll("th[data-k]").forEach((th) => (th.onclick = () => {
    S.sort = { key: th.dataset.k, dir: S.sort.key === th.dataset.k ? -S.sort.dir : -1 }; route();
  }));
  document.querySelectorAll("select[data-f]").forEach((s) => (s.onchange = () => {
    if (s.value) params.set(s.dataset.f, s.value); else params.delete(s.dataset.f);
    location.hash = "#/parties?" + params.toString();
  }));
}

// ---------------------------------------------------------------- vue Répertoire
// Une ligne par ouverture (famille ou variante), avec : score, sortie de théorie,
// ce qui se passe entre la sortie et la fin de l'ouverture, puis le milieu de jeu.
S.rep = { sort: "n", dir: -1 };

function midBlunders(g) {
  const m = g.phases.middlegame;
  return m ? realBlunders(g).filter((b) => b.ply > m.start && b.ply <= m.end).length : null;
}

function repAggregate(list) {
  const n = list.length, exits = list.filter((g) => g.book_exit);
  const mine = exits.filter((g) => g.book_exit.me);
  const openEnd = (g) => g.phases.opening?.end ?? 0;
  // après la sortie : variation de mon % de gain entre la sortie et la fin de l'ouverture
  const after = exits.filter((g) => g.book_exit.wp !== undefined && g.phases.opening && g.book_exit.ply < openEnd(g))
    .map((g) => g.phases.opening.wp_end - g.book_exit.wp);
  const mids = list.filter((g) => g.phases.middlegame);
  return {
    n, w: list.filter((g) => g.result === "W").length, d: list.filter((g) => g.result === "D").length,
    l: list.filter((g) => g.result === "L").length,
    score: pct(list.reduce((s, g) => s + g.score, 0), n),
    exitMove: mean(exits.map((g) => Math.ceil(g.book_exit.ply / 2))),
    exitMe: pct(mine.length, exits.length),
    exitCost: mean(mine.map((g) => g.book_exit.loss)),
    exitWp: mean(exits.map((g) => g.book_exit.wp)),
    after: mean(after),
    open: mean(list.map((g) => g.phases.opening?.delta)),
    openWp: mean(list.map((g) => g.phases.opening?.wp_end)),
    mid: mean(mids.map((g) => g.phases.middlegame.delta)),
    midPlus: pct(mids.filter((g) => g.phases.middlegame.signal === 1).length, mids.length),
    midMinus: pct(mids.filter((g) => g.phases.middlegame.signal === -1).length, mids.length),
    midBl: mean(mids.map(midBlunders)),
  };
}

const wpCell = (x) => (x === null ? "–" : `<span class="${x >= 60 ? "pos" : x <= 40 ? "neg" : ""}">${fmt(x)} %</span>`);
const REP_COLS = [
  ["n", "Parties", (a) => `${a.n}${a.n < 10 ? ` <span class="small-n" title="moins de 10 parties : très bruité">⚠</span>` : ""}`],
  ["score", "Score", (a) => `<b>${fmt(a.score)} %</b> <span class="muted">${a.w}/${a.d}/${a.l}</span>`, "Score, puis victoires / nulles / défaites"],
  ["exitMove", "Sortie au coup", (a) => fmt(a.exitMove, 1), "Coup moyen de sortie de théorie (moins de " + "MMG parties de maîtres)"],
  ["exitMe", "Sortie par toi", (a) => `${fmt(a.exitMe)} %`, "% des parties où c'est toi qui quittes la théorie"],
  ["exitCost", "Coût de ta sortie", (a) => (a.exitCost === null ? "–" : `<span class="${a.exitCost >= 10 ? "neg" : ""}">−${fmt(a.exitCost, 1)}</span>`), "Perte moyenne de % de gain sur ton coup de sortie (quand c'est toi qui sors)"],
  ["exitWp", "% gain à la sortie", (a) => wpCell(a.exitWp), "Ton % de gain moyen juste après la sortie de théorie"],
  ["after", "Δ sortie → coup 15", (a) => chip(a.after), "Ce que tu gagnes ou perds entre la sortie de théorie et la fin de l'ouverture"],
  ["openWp", "% gain coup 15", (a) => wpCell(a.openWp), "Ton % de gain moyen à la fin de l'ouverture"],
  ["mid", "Δ milieu", (a) => chip(a.mid), "Variation moyenne de ton % de gain pendant le milieu de jeu"],
  ["midPlus", "Milieu + / −", (a) => `<span class="pos">${fmt(a.midPlus)}</span> / <span class="neg">${fmt(a.midMinus)}</span>`, "% des milieux de jeu gagnés nettement / perdus nettement (±10 pts)"],
  ["midBl", "Gaffes milieu", (a) => fmt(a.midBl, 2), "Gaffes par partie pendant le milieu de jeu (misclicks exclus)"],
];

function viewRepertoire(params) {
  const level = params.get("niveau") || "famille", minN = +(params.get("min") || 1);
  const key = level === "variante" ? (g) => g.opening : (g) => g.family;
  const sortVal = (a) => (S.rep.sort === "midPlus" ? (a.midPlus ?? 0) - (a.midMinus ?? 0) : a[S.rep.sort]) ?? -Infinity;
  const setParam = (k, v) => { params.set(k, v); location.hash = "#/repertoire?" + params.toString(); };
  const games = filtered();

  let html = `<p class="note">Toutes tes ouvertures, avec ton score et l'histoire de la partie en trois temps :
    <b>la sortie de théorie</b> (quand, par qui, ce qu'elle t'a coûté, où tu en étais),
    <b>la fin de l'ouverture</b> (coup 15 : as-tu gagné ou perdu du terrain après la théorie ?),
    puis <b>le milieu de jeu</b>. Les % de gain sont de ton point de vue (50 % = égalité).
    Survole les titres pour le détail, clique dessus pour trier, clique sur une ligne pour voir les parties.</p>
    <div class="filters" style="margin-bottom:10px">
      <label>Regrouper par <select id="rep-level"><option value="famille">famille</option><option value="variante" ${level === "variante" ? "selected" : ""}>variante</option></select></label>
      <label>Au moins <select id="rep-min">${[1, 3, 5, 10, 20].map((k) => `<option ${k === minN ? "selected" : ""}>${k}</option>`).join("")}</select> parties</label>
    </div>`;
  const mmg = T().MASTERS_MIN_GAMES ?? 5;
  const head = `<tr class="phase-head"><th></th><th colspan="2">Résultat</th><th colspan="6">Sortie de théorie → fin de l'ouverture</th><th colspan="3">Milieu de jeu</th></tr>
    <tr><th class="left">Ouverture</th>${REP_COLS.map(([k, label, , tip]) =>
    `<th class="sortable" data-rk="${k}" title="${esc((tip || "").replace("MMG", mmg))}">${label}${S.rep.sort === k ? (S.rep.dir > 0 ? " ▲" : " ▼") : ""}</th>`).join("")}</tr>`;

  for (const [color, title] of [["white", "Avec les Blancs"], ["black", "Avec les Noirs"]]) {
    const mine = games.filter((g) => g.color === color);
    const rows = [...groupBy(mine, key).entries()].filter(([, l]) => l.length >= minN)
      .map(([name, l]) => [name, repAggregate(l)])
      .sort((x, y) => (sortVal(x[1]) > sortVal(y[1]) ? 1 : sortVal(x[1]) < sortVal(y[1]) ? -1 : 0) * S.rep.dir);
    html += `<h2>${title} — ${mine.length} parties, ${rows.length} ouvertures</h2><table class="rep">${head}
      <tr class="group"><td>Total</td>${REP_COLS.map((c) => `<td>${c[2](repAggregate(mine))}</td>`).join("")}</tr>`;
    for (const [name, a] of rows) {
      html += `<tr class="click" data-q="color=${color}&${level === "variante" ? "opening" : "family"}=${encodeURIComponent(name)}">
        <td class="left">${esc(name)}</td>${REP_COLS.map((c) => `<td>${c[2](a)}</td>`).join("")}</tr>`;
    }
    html += `</table>`;
  }
  $("#view").innerHTML = html;
  $("#rep-level").onchange = (e) => setParam("niveau", e.target.value);
  $("#rep-min").onchange = (e) => setParam("min", e.target.value);
  document.querySelectorAll("th[data-rk]").forEach((th) => (th.onclick = () => {
    S.rep = { sort: th.dataset.rk, dir: S.rep.sort === th.dataset.rk ? -S.rep.dir : -1 }; route();
  }));
  document.querySelectorAll("tr[data-q]").forEach((tr) => (tr.onclick = () => (location.hash = "#/parties?" + tr.dataset.q)));
}

// ---------------------------------------------------------------- vue Arbre
// Tes ouvertures coup par coup. Pour chaque ligne : ta position au coup 15 comparée à ta moyenne
// avec cette couleur (critère principal, peu bruité), et ton score comparé au score attendu
// d'après l'Elo (le score seul mélange la force des adversaires et la suite de la partie).
const WP_PLY = () => T().OPENING_END_PLY ?? 30;
const expectedScore = (g) => (g.my_elo && g.opp_elo ? 1 / (1 + 10 ** ((g.opp_elo - g.my_elo) / 400)) : null);
const moveLabel = (i, san, force) => (i % 2 === 0 ? `${i / 2 + 1}.${san}` : force ? `${(i + 1) / 2}…${san}` : san);
const lineStr = (line) => line.map((m, i) => moveLabel(i, m, i === 0)).join(" ");

// Moyenne, erreur-type.
function meanSe(a) {
  a = a.filter((x) => x !== null && x !== undefined);
  return { m: mean(a), se: se(a), n: a.length };
}

// Statistiques d'un groupe de parties, `base` = moyenne de ta couleur (% de gain au coup 15).
function treeStats(list, base) {
  const wp = meanSe(list.filter((g) => g.plies >= WP_PLY() && g.phases.opening).map((g) => g.phases.opening.wp_end));
  const withElo = list.filter((g) => expectedScore(g) !== null);
  const over = meanSe(withElo.map((g) => 100 * (g.score - expectedScore(g))));
  const st = {
    n: list.length, wp, over,
    diff: wp.m === null ? null : wp.m - base,
    score: pct(list.reduce((s, g) => s + g.score, 0), list.length),
    expected: withElo.length ? 100 * mean(withElo.map(expectedScore)) : null,
    eloGap: mean(withElo.map((g) => g.opp_elo - g.my_elo)),
  };
  // significatif = au moins 2 erreurs-types et un écart qui compte aux échecs
  st.wpSig = st.diff !== null && wp.se !== null && Math.abs(st.diff) >= 4 && Math.abs(st.diff) >= 2 * wp.se;
  st.overSig = over.m !== null && over.se !== null && Math.abs(over.m) >= 6 && Math.abs(over.m) >= 2 * over.se;
  return st;
}

function treeBadges(st) {
  let b = "";
  if (st.wpSig) b += st.diff < 0 ? `<span class="verdict bad">position faible</span> ` : `<span class="verdict ok">bonne position</span> `;
  if (st.overSig) b += st.over.m < 0 ? `<span class="verdict bad">sous-performe</span> ` : `<span class="verdict ok">surperforme</span> `;
  return b;
}

const pm = (x, e, d = 1) => (x === null ? "–" : `${signed(x, d)}${e !== null && e !== undefined ? ` <span class="muted">±${fmt(e, d)}</span>` : ""}`);

// Phrase de bilan, comme une analyse écrite.
function treeVerdict(st, colorName) {
  if (!st.n) return "";
  const parts = [];
  if (st.wp.m !== null) {
    const sig = st.wpSig ? (st.diff < 0 ? "nettement moins bien que d'habitude" : "nettement mieux que d'habitude")
      : "pas distinguable de ta moyenne";
    parts.push(`Au coup ${WP_PLY() / 2}, tu es en moyenne à <b>${fmt(st.wp.m, 1)} %</b> de gain (ta moyenne avec les ${colorName} : ${fmt(st.wp.m - st.diff, 1)} %),
      soit ${pm(st.diff, st.wp.se)} : ${sig}.`);
  }
  if (st.over.m !== null) {
    const sig = st.overSig ? (st.over.m < 0 ? "tu marques nettement moins que prévu" : "tu marques nettement plus que prévu") : "dans la marge d'erreur";
    parts.push(`Tu marques <b>${fmt(st.score)} %</b> pour ${fmt(st.expected)} % attendus selon l'Elo
      (adversaires ${signed(st.eloGap, 0)} Elo par rapport à toi), soit ${pm(st.over.m, st.over.se, 0)} points : ${sig}.`);
  }
  if (st.wpSig && st.overSig && st.diff < 0 && st.over.m > 0) parts.push("La position est moins bonne mais tu gagnes quand même : les adversaires s'y trompent, mais la ligne est à réparer.");
  if (st.wpSig && st.overSig && st.diff > 0 && st.over.m < 0) parts.push("Tu sors bien de l'ouverture mais tu ne convertis pas : c'est le milieu de jeu qui suit qu'il faut travailler.");
  return parts.join(" ");
}

function viewTree(params) {
  const color = params.get("couleur") === "black" ? "black" : "white";
  const line = (params.get("ligne") || "").split(" ").filter(Boolean);
  const minN = +(params.get("min") || 8);
  const colorName = color === "white" ? "Blancs" : "Noirs";
  const set = (k, v) => { if (v === "" || v === null) params.delete(k); else params.set(k, v); location.hash = "#/arbre?" + params.toString(); };

  const all = filtered().filter((g) => g.color === color && g.moves);
  const baseWp = mean(all.filter((g) => g.plies >= WP_PLY() && g.phases.opening).map((g) => g.phases.opening.wp_end)) ?? 50;
  const startsWith = (g, pre) => pre.every((m, i) => g.moves[i] === m);
  const here = all.filter((g) => startsWith(g, line));
  const st = treeStats(here, baseWp);

  // coups suivants
  const kids = sortedGroups(groupBy(here.filter((g) => g.moves.length > line.length), (g) => g.moves[line.length]));
  const meToMove = (line.length % 2 === 0) === (color === "white");

  // points faibles / forts du sous-arbre : toutes les lignes (jusqu'au coup 15) avec assez de parties
  const findings = [];
  const walk = (list, pre) => {
    if (pre.length >= WP_PLY() || list.length < minN) return;
    for (const [san, l] of groupBy(list.filter((g) => g.moves.length > pre.length), (g) => g.moves[pre.length])) {
      if (l.length < minN) continue;
      const p = [...pre, san], s = treeStats(l, baseWp);
      if (s.wpSig || s.overSig) findings.push({ line: p, st: s });
      walk(l, p);
    }
  };
  walk(here, line);
  // une ligne n'est gardée que si elle dit plus que sa ligne mère (sinon toute la descendance répète la même chose)
  const key = (f) => f.line.join(" ");
  const byKey = new Map(findings.map((f) => [key(f), f]));
  const informative = findings.filter((f) => {
    const parent = byKey.get(f.line.slice(0, -1).join(" "));
    if (!parent) return true;
    return (f.st.wpSig && (!parent.st.wpSig || Math.abs(f.st.diff - parent.st.diff) >= 4))
      || (f.st.overSig && (!parent.st.overSig || Math.abs(f.st.over.m - parent.st.over.m) >= 6));
  });
  const impact = (f) => f.st.n * Math.max(f.st.wpSig ? Math.abs(f.st.diff) : 0, f.st.overSig ? Math.abs(f.st.over.m) / 2 : 0);
  const weak = informative.filter((f) => (f.st.wpSig && f.st.diff < 0) || (f.st.overSig && f.st.over.m < 0)).sort((a, b) => impact(b) - impact(a)).slice(0, 12);
  const strong = informative.filter((f) => (f.st.wpSig && f.st.diff > 0) || (f.st.overSig && f.st.over.m > 0)).sort((a, b) => impact(b) - impact(a)).slice(0, 8);

  const lineLink = (p) => `<a href="#/arbre?${new URLSearchParams({ couleur: color, ligne: p.join(" "), min: minN })}">${esc(lineStr(p))}</a>`;
  const crumbs = [`<a href="#/arbre?${new URLSearchParams({ couleur: color, min: minN })}">début</a>`]
    .concat(line.map((m, i) => `<a href="#/arbre?${new URLSearchParams({ couleur: color, ligne: line.slice(0, i + 1).join(" "), min: minN })}">${esc(moveLabel(i, m, true))}</a>`));
  const findingRow = (f) => `<tr><td class="left">${lineLink(f.line)}</td><td>${f.st.n}</td><td>${fmt(f.st.wp.m, 1)} %</td>
    <td>${pm(f.st.diff, f.st.wp.se)}</td><td>${fmt(f.st.score)} % <span class="muted">/ ${fmt(f.st.expected)}</span></td><td>${pm(f.st.over.m, f.st.over.se, 0)}</td><td class="left">${treeBadges(f.st)}</td></tr>`;
  const fHead = `<tr><th class="left">Ligne</th><th>Parties</th><th>% gain coup ${WP_PLY() / 2}</th><th>vs ta moyenne</th><th>Score / attendu</th><th>Sur/sous-perf.</th><th></th></tr>`;

  let html = `<p class="note">Tes ouvertures coup par coup, sur tes parties analysées (filtres du haut). Deux mesures pour chaque ligne :
    <b>ta position au coup ${WP_PLY() / 2}</b> comparée à ta moyenne avec cette couleur (le critère principal : peu bruité, il juge l'ouverture elle-même),
    et <b>ton score comparé au score attendu selon l'Elo</b> (le score seul dépend surtout de la force des adversaires et de la suite de la partie).
    Le ± est l'erreur-type ; un écart n'est signalé que s'il dépasse 2 erreurs-types (et 4 pts de % de gain, ou 6 pts de score).
    Le % de gain au coup ${WP_PLY() / 2} ne compte que les parties qui y arrivent.</p>
    <div class="filters" style="margin-bottom:10px">
      <label>Couleur <select id="t-color"><option value="white">Blancs</option><option value="black" ${color === "black" ? "selected" : ""}>Noirs</option></select></label>
      <label>Lignes signalées à partir de <select id="t-min">${[5, 8, 10, 15, 20, 30].map((k) => `<option ${k === minN ? "selected" : ""}>${k}</option>`).join("")}</select> parties</label>
    </div>
    <div class="card"><div class="crumbs">${crumbs.join(" ")}</div>
      <h3 style="margin:6px 0">${line.length ? esc(lineStr(line)) : `Toutes tes parties avec les ${colorName}`} — ${st.n} parties</h3>
      <p>${treeVerdict(st, colorName) || "Aucune partie analysée dans cette ligne."} ${treeBadges(st)}</p>
      <p class="small">${line.length ? `<a href="#/parties?${new URLSearchParams({ color, ligne: line.join(" ") })}">voir les parties</a> ·
        <a href="#/construire?${new URLSearchParams({ couleur: color, ligne: line.join(" ") })}">ouvrir dans Construire</a>` : ""}</p>
    </div>`;

  html += `<div class="card"><h3 style="margin-top:0">${meToMove ? "Tes coups" : "Réponses de l'adversaire"} ici</h3>` + (kids.length ? `<table>
    <tr><th class="left">Coup</th><th>Parties</th><th>% gain coup ${WP_PLY() / 2}</th><th>vs ta moyenne</th><th>Score</th><th>Attendu (Elo)</th><th>Sur/sous-perf.</th><th></th></tr>` +
    kids.map(([san, l]) => {
      const s = treeStats(l, baseWp), p = [...line, san];
      const small = l.length < minN ? ` <span class="small-n" title="moins de ${minN} parties : très bruité">⚠</span>` : "";
      return `<tr class="click" data-line="${esc(p.join(" "))}"><td class="left"><b>${esc(moveLabel(line.length, san, true))}</b></td><td>${l.length}${small}</td>
        <td>${fmt(s.wp.m, 1)} %</td><td>${pm(s.diff, s.wp.se)}</td><td>${fmt(s.score)} %</td><td>${fmt(s.expected)} %</td><td>${pm(s.over.m, s.over.se, 0)}</td>
        <td class="left">${l.length >= minN ? treeBadges(s) : ""}</td></tr>`;
    }).join("") + "</table>" : `<p class="muted">Aucune partie ne continue au-delà.</p>`) + `</div>`;

  html += `<div>
    <div class="card"><h3 style="margin-top:0">Points faibles ${line.length ? "dans cette ligne" : `avec les ${colorName}`}</h3>
      <p class="muted small">Lignes d'au moins ${minN} parties où ta position au coup ${WP_PLY() / 2} est nettement moins bonne que d'habitude, ou où tu marques nettement moins que prévu.
        Une sous-ligne n'apparaît que si elle dit plus que sa ligne mère. Classées par importance (écart × nombre de parties).</p>
      ${weak.length ? `<table>${fHead}${weak.map(findingRow).join("")}</table>` : `<p class="muted">Rien de significatif.</p>`}</div>
    <div class="card"><h3 style="margin-top:0">Points forts</h3>
      ${strong.length ? `<table>${fHead}${strong.map(findingRow).join("")}</table>` : `<p class="muted">Rien de significatif.</p>`}</div>
  </div>`;

  $("#view").innerHTML = html;
  $("#t-color").onchange = (e) => { params.delete("ligne"); set("couleur", e.target.value); };
  $("#t-min").onchange = (e) => set("min", e.target.value);
  document.querySelectorAll("tr[data-line]").forEach((tr) => (tr.onclick = () => set("ligne", tr.dataset.line)));
}

// ---------------------------------------------------------------- mythe : trop réfléchir = gaffer ?
// Chaque coup mesuré (pipeline : report.py, clé time.think) est rangé selon la difficulté de la
// position (dure = un seul coup tient, et ce n'est ni une reprise ni une parade d'échec) et le temps passé rapporté au
// temps habituel du joueur dans la partie. On compare « long » (≥ LONG_THINK×) à « normal ».
const THINK = ["rapide", "normal", "long", "très long"];

function thinkTotals(list) {
  const tot = { hard: {}, easy: {} };
  for (const cls of ["hard", "easy"]) for (const k of THINK) tot[cls][k] = [0, 0, 0];
  for (const g of list) for (const cls of ["hard", "easy"])
    for (const [k, v] of Object.entries(g.time?.think?.[cls] || {})) if (tot[cls][k]) v.forEach((x, i) => (tot[cls][k][i] += x));
  return tot;
}
const addB = (...bs) => bs.reduce((a, b) => a.map((x, i) => x + b[i]), [0, 0, 0]);

// Différence de deux taux (gaffes/100), intervalle à 95 %.
function compareRates(a, b) {
  const [n1, k1] = [a[0], a[2]], [n2, k2] = [b[0], b[2]];
  if (n1 < 30 || n2 < 30) return null;
  const p1 = k1 / n1, p2 = k2 / n2;
  const half = 1.96 * Math.sqrt(p1 * (1 - p1) / n1 + p2 * (1 - p2) / n2);
  return { r1: 100 * p1, r2: 100 * p2, diff: 100 * (p1 - p2), lo: 100 * (p1 - p2 - half), hi: 100 * (p1 - p2 + half), ratio: p2 ? p1 / p2 : null };
}

function mythVerdict(cmp) {
  if (!cmp) return `<span class="muted">pas assez de coups pour conclure (il en faut 30 de chaque côté).</span>`;
  const nums = `<b>${fmt(cmp.r1, 1)}</b> gaffes pour 100 coups après une longue réflexion, contre <b>${fmt(cmp.r2, 1)}</b> en temps normal
    <span class="muted">(écart ${signed(cmp.diff, 1)}, intervalle à 95 % : ${signed(cmp.lo, 1)} à ${signed(cmp.hi, 1)})</span>`;
  if (cmp.lo > 0) return `${nums}. <b class="neg">Le mythe se vérifie</b> : ${cmp.ratio ? `${fmt(cmp.ratio, 1)} fois plus de gaffes` : "plus de gaffes"} quand tu réfléchis longtemps.`;
  if (cmp.hi < 0) return `${nums}. <b class="pos">C'est l'inverse du mythe</b> : réfléchir longtemps te fait moins gaffer.`;
  return `${nums}. <b>Pas de différence nette</b> : l'écart reste dans le bruit statistique.`;
}

function mythSection(list) {
  const t = T(), L = t.LONG_THINK ?? 2;
  const tot = thinkTotals(list);
  const all = Object.fromEntries(THINK.map((k) => [k, addB(tot.hard[k], tot.easy[k])]));
  const n = (cls) => THINK.reduce((s, k) => s + cls[k][0], 0);
  if (!n(all)) return `<h2>Trop réfléchir fait-il gaffer ?</h2><p class="muted">La difficulté des positions n'est pas encore calculée pour ces parties (relance <code>run.py</code>).</p>`;
  const long = (cls) => addB(cls["long"], cls["très long"]);
  const labels = { rapide: "rapide (< ½×)", normal: `normal (½–${L}×)`, long: `long (${L}–${2 * L}×)`, "très long": `très long (≥ ${2 * L}×)` };
  const cell = (b, tot) => `<td>${b[0]} <span class="muted">(${fmt(pct(b[0], tot))} %)</span></td><td>${b[0] >= 30 ? fmt(pct(b[2], b[0]), 1) : `<span class="muted">${fmt(pct(b[2], b[0]), 1)}</span>`}</td>`;
  const nE = n(tot.easy), nH = n(tot.hard), nA = n(all);
  const rows = THINK.map((k) => `<tr><td>${labels[k]}</td>${cell(tot.easy[k], nE)}${cell(tot.hard[k], nH)}${cell(all[k], nA)}</tr>`).join("");
  // part des longues réflexions qui tombent en position dure : c'est le biais qui fausse la comparaison naïve
  const hardShareLong = pct(long(tot.hard)[0], long(all)[0]), hardShareNormal = pct(tot.hard.normal[0], all.normal[0]);
  const bl = list.flatMap((g) => realBlunders(g).map((b) => ({ g, b })));
  const blHard = bl.filter((x) => x.b.hard === true), blEasy = bl.filter((x) => x.b.hard === false);
  const examples = blEasy.filter((x) => x.b.think >= L).sort((x, y) => y.b.think - x.b.think).slice(0, 12);
  return `<h2>Trop réfléchir fait-il gaffer ?</h2>
    <p class="note">Le mythe : quand on réfléchit très longtemps sur un coup, on finit par jouer une gaffe. Le piège pour le vérifier :
      on réfléchit justement plus longtemps dans les positions difficiles, où l'on gaffe plus de toute façon. Les coups sont donc séparés en deux :
      <b>position dure</b> = un seul coup tient (le 2<sup>e</sup> meilleur coup perd déjà ≥ ${t.HARD_GAP ?? 10} pts de % de gain)
      <i>et</i> ce coup n'est ni une parade d'échec ni une simple reprise sur la case où l'adversaire vient de prendre ;
      <b>position simple</b> = tout le reste (plusieurs coups tiennent, ou le seul bon coup est une reprise ou une parade d'échec).
      Le temps passé est rapporté à <b>ton temps habituel</b> dans la partie (médiane de tes coups), pour comparer bullet, blitz et rapide.
      Sont exclus : les ${(t.DIFFICULTY_FROM_PLY ?? 11) >> 1} premiers coups, les positions déjà perdues (< ${t.DIFFICULTY_MIN_WP ?? 30} % de gain), le zeitnot (le temps n'y est plus un choix),
      les misclicks détectés et les coups forcés. Gaffe = perte ≥ ${t.BLUNDER} pts.</p>
    <div class="card">
      <p><b>En position simple</b> : ${mythVerdict(compareRates(long(tot.easy), tot.easy.normal))}</p>
      <p><b>En position dure</b> : ${mythVerdict(compareRates(long(tot.hard), tot.hard.normal))}</p>
      <p class="muted">Sans séparer les positions, on lirait : ${mythVerdict(compareRates(long(all), all.normal))}
        Positions dures : ${fmt(hardShareLong)} % de tes longues réflexions, ${fmt(hardShareNormal)} % de tes coups joués en temps normal
        ${hardShareLong - hardShareNormal >= 3 ? "(tu réfléchis plus quand c'est dur, ce qui gonfle la comparaison naïve)." : "."}</p>
    </div>
    <div class="grid2"><div>
      <table><tr><th class="left" rowspan="2">Temps passé<br><span class="muted">× ton temps habituel</span></th><th colspan="2">Position simple</th><th colspan="2">Position dure</th><th colspan="2">Toutes</th></tr>
        <tr><th>Coups</th><th>Gaffes /100</th><th>Coups</th><th>Gaffes /100</th><th>Coups</th><th>Gaffes /100</th></tr>${rows}
        <tr class="group"><td>Total</td>${cell(addB(...THINK.map((k) => tot.easy[k])), nE)}${cell(addB(...THINK.map((k) => tot.hard[k])), nH)}${cell(addB(...THINK.map((k) => all[k])), nA)}</tr></table>
      <p class="muted small">Grisé : moins de 30 coups, trop peu pour lire le taux. Les pourcentages entre parenthèses répartissent les coups de chaque colonne selon le temps passé.</p>
    </div><div>
      <table><tr><th class="left">Tes gaffes (misclicks exclus)</th><th>Nombre</th><th>Part</th></tr>
        <tr><td>en position dure</td><td>${blHard.length}</td><td>${fmt(pct(blHard.length, blHard.length + blEasy.length))} %</td></tr>
        <tr><td>en position simple</td><td>${blEasy.length}</td><td>${fmt(pct(blEasy.length, blHard.length + blEasy.length))} %</td></tr>
        <tr><td class="muted">difficulté non mesurée</td><td class="muted">${bl.length - blHard.length - blEasy.length}</td><td></td></tr></table>
      ${examples.length ? `<h3>Gaffes en position simple après une longue réflexion</h3><table><tr><th class="left">Partie</th><th class="left">Coup</th><th>Temps</th><th>Perte</th><th class="left">Il fallait</th></tr>
        ${examples.map(({ g, b }) => `<tr class="click" data-goto="${g.id}/${b.ply}"><td class="left">${date(g.end_time)} vs ${esc(g.opponent)}</td><td class="left">${esc(b.move)}</td>
          <td>${fmt(b.spent, 0)} s <span class="muted">(${fmt(b.think, 1)}×)</span></td><td class="neg">−${fmt(b.loss)}</td><td class="left">${esc(b.best ?? "?")}</td></tr>`).join("")}</table>` : ""}
    </div></div>`;
}

// ------------------------------------------- le temps fait-il gagner ? (data/clock.json)
// Ligne : [end_time, time_class, rated, time_control, score, fin au temps, écart Elo, [avance], [% de gain]]
// avance = ma pendule − pendule adverse, en % du temps initial, après les coups 10/20/30/40 puis à la fin.
const LEAD_MOVES = [10, 20, 30, 40];
const LEAD_MIN = 2; // en dessous, les pendules sont considérées égales

function clockRows() {
  const tc = $("#f-tc").value, since = $("#f-since").value, rated = $("#f-rated").checked;
  const sinceT = since ? new Date(since + "-01").getTime() / 1000 : 0;
  return (S.clock || []).filter((r) => (!tc || r[1] === tc) && r[0] >= sinceT && (!rated || r[2]));
}

// Vue du camp qui a le plus de temps : { lead, score } ou null si pendules égales ou partie finie.
function leaderView(r, i) {
  const d = r[7][i];
  if (d === null || d === undefined || Math.abs(d) < LEAD_MIN) return null;
  return d > 0 ? { lead: d, score: r[4], wp: r[8] } : { lead: -d, score: 1 - r[4], wp: r[8].map((w) => (w === null ? null : 100 - w)) };
}

// Régression logistique (IRLS) : résultat ~ éval (log-odds Stockfish) + avance au temps + écart Elo.
function logistic(X, y) {
  const k = X[0].length;
  let w = new Array(k).fill(0);
  for (let it = 0; it < 25; it++) {
    const H = Array.from({ length: k }, () => new Array(k).fill(0)), g = new Array(k).fill(0);
    for (let n = 0; n < X.length; n++) {
      const x = X[n], p = 1 / (1 + Math.exp(-x.reduce((s, v, j) => s + v * w[j], 0)));
      for (let a = 0; a < k; a++) { g[a] += (y[n] - p) * x[a]; for (let b = 0; b < k; b++) H[a][b] += p * (1 - p) * x[a] * x[b]; }
    }
    // résout H·δ = g (pivot de Gauss)
    const M = H.map((row, a) => [...row, g[a]]);
    for (let c = 0; c < k; c++) {
      let piv = c; for (let r = c + 1; r < k; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
      [M[c], M[piv]] = [M[piv], M[c]];
      if (Math.abs(M[c][c]) < 1e-12) return null;
      for (let r = 0; r < k; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let j = c; j <= k; j++) M[r][j] -= f * M[c][j]; }
    }
    const d = M.map((row, a) => row[k] / row[a]);
    w = w.map((v, j) => v + d[j]);
    if (d.every((v) => Math.abs(v) < 1e-7)) break;
  }
  return w;
}

function clockSection() {
  const rows = clockRows();
  const title = `<h2>Le joueur qui a le plus de temps gagne-t-il ?</h2>`;
  if (!S.clock) return title + `<p class="muted">Données de pendule absentes (relance <code>run.py</code>).</p>`;
  if (rows.length < 50) return title + `<p class="muted">Trop peu de parties avec ces filtres.</p>`;
  const cnt = (n, min = 30) => (n < min ? ` class="muted"` : "");
  const p = (k, n, d = 0) => (n ? `${fmt(pct(k, n), d)} %` : "–");

  // 1. à chaque moment de la partie
  const moments = [...LEAD_MOVES.map((m) => `coup ${m}`), "fin de partie"].map((label, i) => {
    let n = 0, w = 0, nT = 0, wT = 0, draws = 0, all = 0;
    for (const r of rows) {
      const v = leaderView(r, i);
      if (!v) continue;
      all++;
      if (v.score === 0.5) { draws++; continue; }
      n++; w += v.score;
      if (!r[5]) { nT++; wT += v.score; }
    }
    return `<tr><td>${label}</td><td>${n}</td><td${cnt(n)}><b>${p(w, n)}</b></td><td${cnt(nT)}>${p(wT, nT)} <span class="muted">(${nT})</span></td><td>${p(draws, all)}</td></tr>`;
  }).join("");

  // 2. selon l'ampleur de l'avance
  const LB = [[2, 10], [10, 20], [20, 35], [35, Infinity]];
  const lbl = ([lo, hi]) => (hi === Infinity ? `≥ ${lo} %` : `${lo}–${hi} %`);
  const size = LB.map((b) => {
    const cells = [1, 2].map((i) => {
      let n = 0, s = 0;
      for (const r of rows) { const v = leaderView(r, i); if (v && v.lead >= b[0] && v.lead < b[1]) { n++; s += v.score; } }
      return `<td${cnt(n)}>${p(s, n)} <span class="muted">(${n})</span></td>`;
    }).join("");
    return `<tr><td>${lbl(b)}</td>${cells}</tr>`;
  }).join("");

  // 3. temps contre échiquier, au coup 30 (parties analysées)
  const EB = [[0, 20, "perdant (< 20 %)"], [20, 40, "difficile (20–40 %)"], [40, 60, "équilibré (40–60 %)"], [60, 80, "favorable (60–80 %)"], [80, 101, "gagnant (> 80 %)"]];
  const TB = [[0, 5], [5, 15], [15, 30], [30, Infinity]];
  const cross = (mi) => EB.map(([elo, ehi, name]) => `<tr><td>${name}</td>` + TB.map(([tlo, thi]) => {
    let n = 0, s = 0;
    for (const r of rows) {
      const d = r[7][mi], wpMe = r[8][mi - 1];
      if (d === null || wpMe === null) continue;
      const lead = Math.abs(d), wp = d >= 0 ? wpMe : 100 - wpMe, sc = d >= 0 ? r[4] : 1 - r[4];
      if (lead >= tlo && lead < thi && wp >= elo && wp < ehi) { n++; s += sc; }
    }
    return `<td${cnt(n)}>${p(s, n)} <span class="muted">(${n})</span></td>`;
  }).join("") + "</tr>").join("");
  const nEval = rows.filter((r) => r[8][0] !== null).length;

  // 4. régression : combien de centipions vaut 10 % du temps initial ?
  const reg = [1, 2].map((mi) => {
    const X = [], y = [];
    for (const r of rows) {
      const d = r[7][mi], wp = r[8][mi - 1];
      if (d === null || wp === null || r[4] === 0.5) continue;
      const q = Math.min(99, Math.max(1, wp)) / 100;
      X.push([1, Math.log(q / (1 - q)), d / 10, r[6] / 100]); y.push(r[4]);
    }
    if (X.length < 200) return null;
    const w = logistic(X, y);
    return w && w[1] > 0 ? { move: LEAD_MOVES[mi], n: X.length, cp: w[2] / w[1] / 0.00368208, odds: Math.exp(w[2]) } : null;
  }).filter(Boolean);

  // 5. par cadence, coup 20
  const byTc = new Map();
  for (const r of rows) {
    const v = leaderView(r, 1);
    if (!v || v.score === 0.5) continue;
    const b = byTc.get(r[3]) || [0, 0, 0, 0]; byTc.set(r[3], b);
    b[0]++; b[1] += v.score; if (!r[5]) { b[2]++; b[3] += v.score; }
  }
  const tcLabel = (tc) => { const [b, i] = tc.split("+"); return `${+b / 60 >= 1 ? +b / 60 : (+b / 60).toFixed(1)}+${i || 0}`; };
  const tcRows = [...byTc].sort((a, b) => b[1][0] - a[1][0]).filter(([, b]) => b[0] >= 30).slice(0, 8)
    .map(([tc, b]) => `<tr><td>${esc(tcLabel(tc))}</td><td>${b[0]}</td><td>${p(b[1], b[0])}</td><td${cnt(b[2])}>${p(b[3], b[2])}</td></tr>`).join("");

  // 6. toi : en avance ou en retard au coup 20
  const me = [[1, "tu as plus de temps"], [-1, "l'adversaire a plus de temps"]].map(([sg, label]) => {
    let n = 0, s = 0;
    for (const r of rows) { const d = r[7][1]; if (d === null || d * sg < LEAD_MIN || r[4] === 0.5) continue; n++; s += r[4]; }
    return `<tr><td>${label}</td><td>${n}</td><td${cnt(n)}>${p(s, n)}</td></tr>`;
  }).join("");

  const tbHead = TB.map(([lo, hi]) => `<th>${hi === Infinity ? `≥ ${lo} %` : `${lo}–${hi} %`}</th>`).join("");
  return title + `
    <p class="note">Toutes les parties avec pendule, analysées ou non (${rows.length} avec ces filtres). L'avance au temps est l'écart entre les deux pendules,
      en % du temps initial ; sous ${LEAD_MIN} %, les pendules sont considérées égales et la partie n'est pas comptée. Les parties qui finissent par une perte au temps
      sont gagnées par définition par le camp en avance, d'où une colonne sans elles. Attention, ce n'est pas forcément une cause :
      on joue aussi plus vite quand la position est facile, d'où le croisement avec l'éval Stockfish.</p>
    ${reg.length ? `<div class="card">${reg.map((x) => `<p>Au coup <b>${x.move}</b>, à éval Stockfish et écart Elo égaux, <b>10 % du temps initial d'avance valent environ ${fmt(x.cp)} centipions</b>
      <span class="muted">(chances de gain ×${fmt(x.odds, 2)}, régression logistique sur ${x.n} parties décisives analysées)</span>.</p>`).join("")}</div>` : ""}
    <div class="grid2"><div>
      <table><tr><th class="left">Moment</th><th>Parties décisives</th><th>Le camp en avance gagne</th><th>Hors pertes au temps</th><th>Nulles</th></tr>${moments}</table>
      <p class="muted small">Coup N : la partie continue après le N-ième coup des deux camps. Fin : dernière pendule de chaque camp.</p>
      <h3>Selon l'ampleur de l'avance</h3>
      <table><tr><th class="left">Avance</th><th>Score au coup 20</th><th>Score au coup 30</th></tr>${size}</table>
      <p class="muted small">Score du camp en avance (nulle = ½), nombre de parties entre parenthèses.</p>
    </div><div>
      <h3 style="margin-top:0">Toi, au coup 20</h3>
      <table><tr><th class="left">Pendules</th><th>Parties décisives</th><th>Tu gagnes</th></tr>${me}</table>
      <h3>Par cadence, au coup 20</h3>
      <table><tr><th class="left">Cadence</th><th>Parties</th><th>Le camp en avance gagne</th><th>Hors pertes au temps</th></tr>${tcRows}</table>
    </div></div>
    <h3>Le temps contre l'échiquier</h3>
    <p class="note">Score du camp qui a le plus de temps, selon sa position (% de gain Stockfish) et son avance, sur les ${nEval} parties analysées qui durent au moins 20 coups.
      À position égale, lire la ligne de gauche à droite montre ce que vaut le temps seul.</p>
    <div class="grid2">${[[1, 20], [2, 30]].map(([mi, m]) => `<div><table><tr><th class="left">Coup ${m} : position du camp en avance</th>${tbHead}</tr>${cross(mi)}</table></div>`).join("")}</div>
    <p class="muted small">Grisé : moins de 30 parties.</p>`;
}

// ---------------------------------------------------------------- vue Temps
async function viewTime() {
  if (S.clock === undefined) {
    S.clock = null;
    try { const res = await fetch(DATA + "clock.json", { cache: "no-cache" }); if (res.ok) S.clock = await res.json(); } catch (e) { /* absent */ }
    if (parseHash().parts[0] !== "temps") return; // l'utilisateur a changé d'onglet entre-temps
  }
  const games = filtered().filter((g) => g.time);
  let html = mythSection(games) + clockSection() + `<h2>Pendule</h2><p class="note">Pendule en % du temps initial. Zeitnot = passer sous ${T().ZEITNOT_PCT} % du temps initial.
    Les deux derniers tableaux comptent tes erreurs (perte ≥ ${T().MISTAKE} pts) et gaffes (≥ ${T().BLUNDER} pts) pour 100 coups, selon le temps qui te restait et le temps passé sur le coup.</p>`;
  for (const [tc, list] of sortedGroups(groupBy(games, (g) => g.time_class))) {
    const lostTime = list.filter((g) => g.result === "L" && g.reason === "timeout");
    const wonTime = list.filter((g) => g.result === "W" && g.reason === "timeout");
    const ph = (k, who) => mean(list.map((g) => g.phases[k]?.[who]));
    html += `<h2>${esc(tc)} — ${list.length} parties</h2><div class="grid2"><div>
      <table><tr><th class="left"></th><th>Toi</th><th>Adversaire</th></tr>
      <tr><td>Pendule après le coup 15</td><td>${fmt(mean(list.map((g) => g.time.me_pct_15)))} %</td><td>${fmt(mean(list.map((g) => g.time.opp_pct_15)))} %</td></tr>
      <tr><td>Pendule après le coup 30</td><td>${fmt(mean(list.map((g) => g.time.me_pct_30)))} %</td><td>${fmt(mean(list.map((g) => g.time.opp_pct_30)))} %</td></tr>
      <tr><td>Temps moyen par coup — ouverture</td><td>${fmt(ph("opening", "my_avg_spent"), 1)} s</td><td>${fmt(ph("opening", "opp_avg_spent"), 1)} s</td></tr>
      <tr><td>Temps moyen par coup — milieu</td><td>${fmt(ph("middlegame", "my_avg_spent"), 1)} s</td><td>${fmt(ph("middlegame", "opp_avg_spent"), 1)} s</td></tr>
      <tr><td>Temps moyen par coup — finale</td><td>${fmt(ph("endgame", "my_avg_spent"), 1)} s</td><td>${fmt(ph("endgame", "opp_avg_spent"), 1)} s</td></tr>
      <tr><td>Parties avec zeitnot</td><td>${fmt(pct(list.filter((g) => g.time.zeitnot).length, list.length))} %</td><td class="muted">–</td></tr>
      <tr><td>Perdues au temps</td><td>${lostTime.length} <span class="muted">(dont ${lostTime.filter((g) => g.final_wp >= 60).length} en position gagnante)</span></td><td>${wonTime.length}</td></tr>
      </table></div><div>${bucketTable(list, "clock", "Pendule avant le coup", [">50%", "20–50%", "10–20%", "<10%"])}
      <br>${bucketTable(list, "spent", "Temps passé sur le coup", ["<1 s", "1–5 s", "5–15 s", ">15 s"])}</div></div>`;
  }
  $("#view").innerHTML = games.length ? html : "<p>Pas de parties avec pendule.</p>";
  document.querySelectorAll("tr[data-goto]").forEach((tr) => (tr.onclick = () => {
    const [id, ply] = tr.dataset.goto.split("/");
    location.hash = `#/partie/${id}?ply=${ply}`;
  }));
}

function bucketTable(list, kind, title, keys) {
  const tot = Object.fromEntries(keys.map((k) => [k, [0, 0, 0]]));
  for (const g of list) for (const [k, v] of Object.entries(g.time.buckets[kind] || {})) if (tot[k]) v.forEach((x, i) => (tot[k][i] += x));
  const all = keys.reduce((s, k) => s + tot[k][0], 0);
  return `<table><tr><th class="left">${title}</th><th>Coups</th><th>Erreurs /100</th><th>Gaffes /100</th></tr>` +
    keys.map((k) => `<tr><td>${k}</td><td>${tot[k][0]} <span class="muted">(${fmt(pct(tot[k][0], all))} %)</span></td>
      <td>${fmt(pct(tot[k][1], tot[k][0]), 1)}</td><td>${fmt(pct(tot[k][2], tot[k][0]), 1)}</td></tr>`).join("") + "</table>";
}

// ---------------------------------------------------------------- à revoir (vue Partie)
// Les 3 ou 4 points à regarder en 2 minutes : moment décisif, ta plus grosse erreur et son contexte,
// gaffes adverses non punies, avantage non converti, sortie d'ouverture, pendule.
function reviewCard(g, t) {
  const P = g.positions, items = [];
  const at = (ply, txt) => `<a class="mv" data-ply="${ply}"><b>${esc(txt)}</b></a>`;
  const mc = new Set(g.blunders.filter((b) => isMisclick(g, b)).map((b) => b.ply));
  const L = t.LONG_THINK ?? 2, Z = t.ZEITNOT_PCT ?? 10;
  const item = (tag, html) => items.push(`<li><span class="rtag">${tag}</span> ${html}</li>`);

  // 1. moment décisif
  const m = g.story?.moment;
  if (m) item("Moment décisif", `${at(m.ply, m.move)} (${m.me ? "ton coup" : "coup adverse"}${m.loss >= t.INACCURACY ? `, −${fmt(m.loss)} pts` : ""}) :
    après lui, ${g.result === "W" ? "tu" : "l'adversaire"} ne redescend${g.result === "W" ? "s" : ""} plus sous 60 %.${m.me && m.best ? ` Il fallait ${esc(m.best)}.` : ""}`);

  // 2. ta plus grosse erreur, avec un indice sur sa cause
  let worst = null;
  P.forEach((p, i) => { if (p.me && !mc.has(i + 1) && p.loss >= t.MISTAKE && (!worst || p.loss > worst.p.loss)) worst = { p, ply: i + 1 }; });
  if (worst) {
    const p = worst.p, ctx = [];
    if (p.spent !== null && p.spent !== undefined) ctx.push(`${fmt(p.spent, 1)} s${p.think ? ` (${fmt(p.think, 1)}× ton temps habituel)` : ""}`);
    if (p.clock_pct_before !== null && p.clock_pct_before !== undefined) ctx.push(`pendule ${fmt(p.clock_pct_before)} %`);
    if (p.hard === true) ctx.push("position dure");
    if (p.hard === false) ctx.push("position simple");
    const hint = p.clock_pct_before !== null && p.clock_pct_before < Z ? "En zeitnot : la vraie erreur est avant, dans la gestion du temps."
      : p.hard === false && (p.think ?? 1) < 0.7 ? "Position simple jouée vite : précipitation, ou une menace adverse pas regardée ?"
      : p.hard === false && (p.think ?? 0) >= L ? "Position simple mais longue réflexion : doute, ou mauvaise idée de plan ?"
      : p.hard === true ? "Un seul coup tenait : c'est du calcul. Cherche ce que tu n'as pas vu dans la variante."
      : "Calcul, menace pas vue, mauvais plan ou temps : laquelle ?";
    item("Ta plus grosse erreur", `${at(worst.ply, p.label)} −${fmt(p.loss)} pts${p.best ? `, il fallait <b>${esc(p.best)}</b>` : ""}
      <span class="muted">(${ctx.join(", ")})</span>. ${hint}`);
  }

  // 3. gaffes adverses non punies
  for (const b of g.opp_blunders) {
    const r = P[b.ply];  // ta réponse
    if (!r || !r.me || r.loss < t.MISTAKE) continue;
    item("Occasion manquée", `après sa gaffe ${at(b.ply, b.move)}, tu étais à ${fmt(P[b.ply - 1].wp)} % ; tu joues ${at(b.ply + 1, r.label)}
      (−${fmt(r.loss)} pts)${r.best ? `, il fallait <b>${esc(r.best)}</b>` : ""}.`);
  }

  // 4. avantage non converti
  if (g.result !== "W") {
    let top = null;
    P.forEach((p, i) => { if (!top || p.wp > top.wp) top = { wp: p.wp, ply: i + 1, label: p.label }; });
    if (top && top.wp >= 80) item("Non converti", `tu as été à <b>${fmt(top.wp)} %</b> de gain après ${at(top.ply, top.label)}, et la partie finit en ${g.result === "D" ? "nulle" : "défaite"}${g.reason === "timeout" ? " au temps" : ""}.
      Où as-tu lâché l'avantage ?`);
  }

  // 5. sortie de l'ouverture
  const ex = g.book_exit;
  if (ex) {
    const firstErr = g.opening_errors[0];
    const line = P.slice(0, ex.ply).map((p) => p.san).join(" ");
    item("Ouverture", `${ex.me ? "tu sors" : "l'adversaire sort"} de la théorie avec ${at(ex.ply, ex.move)}${ex.me && ex.loss >= t.INACCURACY ? ` (−${fmt(ex.loss)} pts)` : ""}.
      ${firstErr ? `Première imprécision : ${at(firstErr.ply, firstErr.move)} (−${fmt(firstErr.loss)} pts).` : "Pas d'imprécision dans l'ouverture."}
      <a href="#/construire?couleur=${g.color}&ligne=${encodeURIComponent(line)}">Préparer cette position ➜</a>`);
  }

  // 6. pendule : la plus longue réflexion et l'entrée en zeitnot
  let long = null, zt = null;
  P.forEach((p, i) => {
    if (!p.me || p.spent === null || p.spent === undefined) return;
    if (!long || p.spent > long.p.spent) long = { p, ply: i + 1 };
    if (!zt && p.clock_pct_before !== null && p.clock_pct_before < Z) zt = { p, ply: i + 1 };
  });
  if (long && (long.p.think ?? 0) >= L) {
    const p = long.p;
    item("Pendule", `ta plus longue réflexion : ${fmt(p.spent, 1)} s sur ${at(long.ply, p.label)} (${fmt(p.think, 1)}× ton temps habituel${p.hard === false ? ", <b>position simple</b>" : p.hard ? ", position dure" : ""}),
      ${p.loss >= t.MISTAKE ? `<span class="neg">et le coup perd ${fmt(p.loss)} pts</span>` : p.loss >= t.INACCURACY ? `coup imprécis (−${fmt(p.loss)})` : "coup correct"}.
      ${p.hard === false ? "Ce temps-là aurait-il pu être gardé pour plus tard ?" : ""}`);
  }
  if (zt) {
    const after = P.slice(zt.ply - 1).filter((p) => p.me && p.loss >= t.MISTAKE).length;
    item("Zeitnot", `sous ${Z} % de ton temps dès ${at(zt.ply, zt.p.label)}${after ? `, puis ${after} erreur${after > 1 ? "s" : ""} (≥ ${t.MISTAKE} pts)` : ""}${g.result === "L" && g.reason === "timeout" ? ", et perdu au temps" : ""}.`);
  }

  return `<div class="card review"><h3 style="margin-top:0">À revoir en 2 minutes</h3>
    <p class="muted small">D'abord sans l'ordi : repasse la partie et cherche toi-même où elle a basculé. Puis vérifie avec ces points.</p>
    ${items.length ? `<ul>${items.join("")}</ul>` : `<p class="pos">Partie propre : ni erreur notable, ni occasion manquée.</p>`}</div>`;
}

// ---------------------------------------------------------------- vue Partie
async function viewGame(id, params) {
  const res = await fetch(`${DATA}games/${id}.json`);
  if (!res.ok) { $("#view").innerHTML = "<p>Partie introuvable.</p>"; return; }
  const g = (S.game = await res.json());
  S.ply = Math.min(+(params?.get("ply") || 0), g.positions.length);
  const lab = labelOf(g.id);
  const t = T();
  const ex = g.book_exit;
  const masters = g.theory_source === "maîtres";
  const exitTxt = ex
    ? (masters
      ? `Sortie de la théorie des maîtres au coup <a class="mv" data-ply="${ex.ply}">${esc(ex.move)}</a> ` +
        `<span class="muted">(${ex.masters_games} partie${ex.masters_games > 1 ? "s" : ""} de maîtres, seuil ${t.MASTERS_MIN_GAMES})</span>`
      : `Sortie des lignes répertoriées au coup <a class="mv" data-ply="${ex.ply}">${esc(ex.move)}</a>`) +
      `, par <b>${ex.me ? "toi" : "l'adversaire"}</b>` +
      (ex.loss >= t.INACCURACY ? ` — <span class="neg">coûte ${fmt(ex.loss)} pts</span> (meilleur : ${esc(ex.best)})` : ` — coup correct`)
    : masters ? "Toute la partie est restée dans la théorie des maîtres." : "Toute la partie est restée dans les lignes répertoriées.";
  const errLine = (e, mild) => `<div class="err ${mild ? "mild" : ""}"><a class="mv" data-ply="${e.ply}">${esc(e.move)}</a>
    <span class="neg">−${fmt(e.loss)} pts</span> · meilleur : <b>${esc(e.best ?? "?")}</b> · position avant : ${fmt(e.wp_before)} %
    ${e.spent !== null ? ` · ${fmt(e.spent, 1)} s` : ""}${e.think ? ` <span class="muted">(${fmt(e.think, 1)}× ton temps habituel)</span>` : ""}${e.kind ? ` <span class="kind ${e.kind}">${e.kind}</span>` : ""}
    ${e.hard === true ? ` <span class="kind dure" title="Un seul coup tenait (le 2e meilleur perdait ${fmt(e.gap)} pts), et ce n'était ni une reprise ni une parade d'échec">position dure</span>`
      : e.hard === false ? ` <span class="kind simple" title="Plusieurs coups tenaient (écart entre les deux meilleurs : ${fmt(e.gap)} pts), ou le seul bon coup était une reprise ou une parade d'échec">position simple</span>` : ""}`;

  const blunderHtml = g.blunders.length ? g.blunders.map((b) => {
    const mc = isMisclick(g, b);
    const voulu = mc && b.intended ? `<div class="intended">coup voulu probable : <a class="mv" data-ply="${b.ply}"><b>${esc(b.intended.san)}</b></a>
      <span class="muted">(aurait perdu ${fmt(b.intended.loss)} pts)</span></div>` : "";
    return errLine(b, false) + voulu + ` <button data-mc="${b.ply}" class="${mc ? "on" : ""}">${mc ? "misclick ✓" : "c'était un misclick ?"}</button></div>`;
  }).join("") : `<p class="muted">Aucune gaffe (perte ≥ ${t.BLUNDER} pts).</p>`;

  const st = g.story;
  const PH = { opening: "Ouverture", middlegame: "Milieu de jeu", endgame: "Finale" };
  const plyRange = (p) => `<span class="muted">coups ${Math.floor(p.start / 2) + 1}–${Math.ceil(p.end / 2)}</span>`;
  const storyHtml = st ? `<div class="card story">
      <h3 style="margin-top:0">${esc(st.headline)}</h3>
      ${st.tags.length ? `<div class="tags">${storyTags(st)}</div>` : ""}
      <ul class="phases">${st.phases.map((p) => `<li><b>${PH[p.phase]}</b> ${plyRange(p)} : ${esc(p.text)}${p.ply ? ` <a class="mv" data-ply="${p.ply}">voir</a>` : ""}</li>`).join("")}</ul>
      ${st.moment ? `<p>Moment décisif : <a class="mv" data-ply="${st.moment.ply}"><b>${esc(st.moment.move)}</b></a>
        (${st.moment.me ? "ton coup" : "coup adverse"}${st.moment.loss >= t.INACCURACY ? `, −${fmt(st.moment.loss)} pts${st.moment.best ? `, il fallait ${esc(st.moment.best)}` : ""}` : ""}) ;
        après lui, ${g.result === "W" ? "tu" : "l'adversaire"} ne repasse${g.result === "W" ? "s" : ""} plus sous 60 % de gain.</p>`
        : g.result !== "D" ? `<p class="muted">Pas de moment décisif net : la partie s'est terminée avant que l'éval ne départage clairement (temps, abandon).</p>` : ""}
      <p class="muted small">Erreurs (≥ ${t.MISTAKE} pts) : toi ${st.mistakes[0]}, adversaire ${st.mistakes[1]} · renversements d'avantage : ${st.swings}</p>
    </div>` : "";

  const reviewHtml = reviewCard(g, t);
  const ph = (name, p) => `<td>${name}</td><td>${p ? chip(p.delta) : "–"}</td><td>${p ? `${fmt(p.wp_start)} → ${fmt(p.wp_end)} %` : ""}</td><td>${p ? fmt(p.accuracy) : ""}</td>`;
  const tm = g.time;

  $("#view").innerHTML = `
  <p><a href="#/parties">← parties</a></p>
  <div class="game">
    <div>
      <div class="card board-wrap"><div id="board"></div>
        <div class="navbtns"><button data-go="first">⏮</button><button data-go="prev">◀</button><button data-go="next">▶</button><button data-go="last">⏭</button></div>
        <div class="posinfo" id="posinfo"></div>
        <button id="to-rep" title="Ouvrir la ligne jusqu'au coup affiché (ou jusqu'à la sortie de théorie) dans Construire, pour la vérifier et l'ajouter à ton répertoire">Préparer cette ligne ➜</button></div>
      <div class="card"><div class="moves" id="moves"></div></div>
    </div>
    <div>
      <div class="card">
        <h3 style="margin-top:0">${g.color === "white" ? "♔" : "♚"} vs ${esc(g.opponent)} (${g.opp_elo}) ·
          <span class="res-${g.result}">${{ W: "victoire", D: "nulle", L: "défaite" }[g.result]}</span> (${esc(g.reason)}) ·
          ${esc(g.time_control)} · ${date(g.end_time)} · <a href="${esc(g.url)}" target="_blank">chess.com</a></h3>
        <div><b>${esc(g.eco)} ${esc(g.opening)}</b></div>
        <div>${exitTxt}</div>
        <table style="margin-top:8px"><tr><th class="left">Phase</th><th>Δ % de gain</th><th>Début → fin</th><th>Ta précision</th></tr>
          <tr>${ph("Ouverture", g.phases.opening)}</tr><tr>${ph("Milieu de jeu", g.phases.middlegame)}</tr><tr>${ph("Finale", g.phases.endgame)}</tr></table>
      </div>
      ${reviewHtml}
      ${storyHtml}
      <div class="card chart"><div id="evalchart"></div>
        <div class="legend">Ton % de gain. Rouge = tes gaffes, orange = tes erreurs, cercle vide = erreurs de l'adversaire. Clique pour naviguer.</div></div>
      <div class="grid2">
        <div class="card"><h3 style="margin-top:0">Erreurs dans l'ouverture</h3>
          ${g.opening_errors.length ? g.opening_errors.map((e) => errLine(e, e.loss < t.MISTAKE) + "</div>").join("") : `<p class="muted">Aucune imprécision (perte ≥ ${t.INACCURACY} pts) dans les ${t.OPENING_END_PLY / 2} premiers coups.</p>`}</div>
        <div class="card"><h3 style="margin-top:0">Grandes gaffes</h3>${blunderHtml}
          ${g.opp_blunders.length ? `<p class="muted">Gaffes adverses : ${g.opp_blunders.map((b) => `<a class="mv" data-ply="${b.ply}">${esc(b.move)}</a>`).join(", ")}</p>` : ""}</div>
      </div>
      ${tm ? `<div class="card chart"><h3 style="margin-top:0">Pendule</h3><div id="clockchart"></div>
        <div class="legend">Bleu = toi, gris = adversaire. Après le coup 15 : toi ${fmt(tm.me_pct_15)} %, adversaire ${fmt(tm.opp_pct_15)} % ·
        minimum ${fmt(tm.min_pct)} % · plus longue réflexion : ${tm.longest ? `${fmt(tm.longest[0], 1)} s sur ${esc(tm.longest[1])}` : "–"}</div></div>` : ""}
      <div class="card"><h3 style="margin-top:0">Note</h3><textarea id="note" placeholder="Ce que je retiens de cette partie…">${esc(lab.note)}</textarea></div>
    </div>
  </div>`;

  renderMoves();
  $("#note").oninput = (e) => { labelOf(g.id).note = e.target.value; saveLabels(); };
  $("#to-rep").onclick = () => {
    const upto = S.ply || (g.book_exit ? g.book_exit.ply : g.opening_end);
    const line = g.positions.slice(0, upto).map((p) => p.san).join(" ");
    location.hash = `#/construire?couleur=${g.color}&ligne=${encodeURIComponent(line)}`;
  };
  document.querySelectorAll("[data-go]").forEach((b) => (b.onclick = () => go(b.dataset.go)));
  bindPlyLinks($("#view"));
  document.querySelectorAll("[data-mc]").forEach((b) => (b.onclick = () => toggleMisclick(b.dataset.mc)));
  updatePly();
}

function toggleMisclick(ply) {
  const g = S.game, lab = labelOf(g.id);
  const b = g.blunders.find((x) => String(x.ply) === String(ply)) || { ply: +ply, kind: "" };
  lab.mc[ply] = !isMisclick(g, b);
  saveLabels();
  const keep = S.ply; viewGame(g.id).then(() => { S.ply = keep; updatePly(); });
}

function bindPlyLinks(root) {
  root.querySelectorAll("[data-ply]").forEach((el) => (el.onclick = () => { S.ply = +el.dataset.ply; updatePly(); }));
}

function renderMoves() {
  const P = S.game.positions, t = T();
  let html = "";
  for (let i = 0; i < P.length; i += 2) {
    const cell = (j) => {
      if (j >= P.length) return "<span></span>";
      const p = P[j], sev = p.loss >= t.BLUNDER ? "b30" : p.loss >= t.MISTAKE ? "b20" : p.loss >= t.INACCURACY ? "b10" : "";
      const mark = sev === "b30" ? "??" : sev === "b20" ? "?" : sev === "b10" ? "?!" : "";
      return `<span class="mv ${sev} ${p.me ? "" : "opp"}" data-ply="${j + 1}">${esc(p.san)}${mark}</span>`;
    };
    html += `<div class="row"><span class="num">${i / 2 + 1}.</span>${cell(i)}${cell(i + 1)}</div>`;
  }
  $("#moves").innerHTML = html;
  bindPlyLinks($("#moves"));
}

function go(where) {
  const n = S.game.positions.length;
  S.ply = { first: 0, prev: Math.max(0, S.ply - 1), next: Math.min(n, S.ply + 1), last: n }[where];
  updatePly();
}
function onKey(e) {
  if (!S.game || !location.hash.startsWith("#/partie/") || e.target.tagName === "TEXTAREA") return;
  if (e.key === "ArrowLeft") go("prev");
  if (e.key === "ArrowRight") go("next");
}

function updatePly() {
  const g = S.game, i = S.ply, t = T();
  const p = i > 0 ? g.positions[i - 1] : null;
  const fen = p ? p.fen : g.start_fen;
  const mcHere = p && p.intended && isMisclick(g, g.blunders.find((b) => b.ply === i) || { ply: i, kind: "" });
  $("#board").innerHTML = boardSVG(fen, g.color === "black", p?.uci, mcHere ? p.intended.uci : null);
  document.querySelectorAll("#moves .mv").forEach((el) => el.classList.toggle("cur", +el.dataset.ply === i));
  const cur = document.querySelector("#moves .mv.cur"); if (cur) cur.scrollIntoView({ block: "nearest" });

  const next = g.positions[i];
  let info = "Position initiale.";
  if (p) {
    const myCp = (g.color === "white" ? 1 : -1) * p.cp / 100;
    info = `<b>${esc(p.label)}</b> (${p.me ? "toi" : "adversaire"}) · éval pour toi <b>${signed(myCp, 1)}</b> · ton % de gain ${fmt(p.wp)}`;
    if (p.loss >= t.INACCURACY) info += `<br><span class="neg">perte ${fmt(p.loss)} pts</span> · meilleur coup : <b>${esc(p.best)}</b>`;
    if (p.spent !== null) info += `<br>${fmt(p.spent, 1)} s sur ce coup · pendule ${clockStr(p.clock)}`;
    if (p.me && p.loss >= t.MISTAKE) {
      const mc = isMisclick(g, g.blunders.find((b) => b.ply === i) || { ply: i, kind: "" });
      if (mc && p.intended) info += `<br>coup voulu probable : <b>${esc(p.intended.san)}</b> <span class="muted">(−${fmt(p.intended.loss)} pts)</span>`;
      info += ` <button data-mc="${i}" class="${mc ? "on" : ""}">${mc ? "misclick ✓" : "marquer misclick"}</button>`;
    }
  }
  if (next?.best) info += `<br><span class="muted">Meilleur coup ici : ${esc(next.best)}</span>`;
  $("#posinfo").innerHTML = info;
  $("#posinfo").querySelectorAll("[data-mc]").forEach((b) => (b.onclick = () => toggleMisclick(b.dataset.mc)));

  $("#evalchart").innerHTML = evalChart(g, i);
  $("#evalchart svg").onclick = (e) => chartClick(e, g.positions.length);
  if (g.time && $("#clockchart")) {
    $("#clockchart").innerHTML = clockChart(g, i);
    $("#clockchart svg").onclick = (e) => chartClick(e, g.positions.length);
  }
}

// ---------------------------------------------------------------- dessins SVG
const W = 760, PAD = 6;
const xOf = (i, n) => PAD + (i * (W - 2 * PAD)) / Math.max(1, n);

function chartClick(e, n) {
  const r = e.currentTarget.getBoundingClientRect();
  const x = ((e.clientX - r.left) / r.width) * W;
  S.ply = Math.max(0, Math.min(n, Math.round(((x - PAD) / (W - 2 * PAD)) * n)));
  updatePly();
}

function vline(x, H, label, color) {
  return `<line x1="${x}" x2="${x}" y1="0" y2="${H}" stroke="${color}" stroke-dasharray="4 3"/>` +
    `<text x="${x + 3}" y="11" font-size="10" fill="${color}">${label}</text>`;
}

function evalChart(g, cur) {
  const H = 170, P = g.positions, n = P.length, t = T();
  const y = (wp) => H - (wp / 100) * H;
  const pts = [[0, g.wp0], ...P.map((p, k) => [k + 1, p.wp])];
  const line = pts.map(([i, w]) => `${xOf(i, n).toFixed(1)},${y(w).toFixed(1)}`).join(" ");
  let s = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
  s += `<rect width="${W}" height="${H / 2}" fill="#eef7f1"/><rect y="${H / 2}" width="${W}" height="${H / 2}" fill="#fbefed"/>`;
  s += `<line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" stroke="#bbb"/>`;
  s += `<polygon points="${xOf(0, n)},${H / 2} ${line} ${xOf(n, n)},${H / 2}" fill="#3b5bdb22"/>`;
  s += `<polyline points="${line}" fill="none" stroke="#3b5bdb" stroke-width="2"/>`;
  if (g.book_exit) s += vline(xOf(g.book_exit.ply, n), H, "théorie", "#3b5bdb");
  if (g.opening_end < n) s += vline(xOf(g.opening_end, n), H, "fin ouverture", "#777");
  if (g.endgame_ply) s += vline(xOf(g.endgame_ply, n), H, "finale", "#777");
  P.forEach((p, k) => {
    if (p.loss < t.MISTAKE) return;
    const color = p.loss >= t.BLUNDER ? "#c0392b" : "#e67e22";
    const cx = xOf(k + 1, n), cy = y(p.wp);
    s += p.me ? `<circle cx="${cx}" cy="${cy}" r="4.5" fill="${color}"/>` : `<circle cx="${cx}" cy="${cy}" r="4" fill="#fff" stroke="${color}" stroke-width="1.5"/>`;
  });
  s += `<line x1="${xOf(cur, n)}" x2="${xOf(cur, n)}" y1="0" y2="${H}" stroke="#1d1d1f" stroke-width="1.5"/>`;
  return s + "</svg>";
}

function clockChart(g, cur) {
  const H = 120, P = g.positions, n = P.length, base = g.time.base;
  const y = (c) => H - (Math.min(c, base) / base) * (H - 4);
  const series = (me) => P.map((p, k) => (p.me === me && p.clock !== null ? `${xOf(k + 1, n).toFixed(1)},${y(p.clock).toFixed(1)}` : null)).filter(Boolean).join(" ");
  let s = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg"><rect width="${W}" height="${H}" fill="#faf9f7"/>`;
  const z = y(base * (T().ZEITNOT_PCT / 100));
  s += `<rect y="${z}" width="${W}" height="${H - z}" fill="#fff3e0"/>`;
  s += `<polyline points="${series(false)}" fill="none" stroke="#999" stroke-width="1.5"/>`;
  s += `<polyline points="${series(true)}" fill="none" stroke="#3b5bdb" stroke-width="2"/>`;
  s += `<line x1="${xOf(cur, n)}" x2="${xOf(cur, n)}" y1="0" y2="${H}" stroke="#1d1d1f" stroke-width="1.5"/>`;
  return s + "</svg>";
}

function boardSVG(fen, flip, lastUci, ghostUci) {
  const sz = 45, files = "abcdefgh";
  const hl = lastUci ? [lastUci.slice(0, 2), lastUci.slice(2, 4)] : [];
  let s = `<svg viewBox="0 0 ${8 * sz} ${8 * sz}" xmlns="http://www.w3.org/2000/svg" font-family="'DejaVu Sans','Segoe UI Symbol','Apple Symbols',serif">`;
  let pieces = "";
  fen.split(" ")[0].split("/").forEach((row, r) => {
    let f = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) { f += +ch; continue; }
      drawPiece(ch, f, r); f++;
    }
  });
  function pos(f, r) { return flip ? [(7 - f) * sz, (7 - r) * sz] : [f * sz, r * sz]; }
  function drawPiece(ch, f, r) {
    const [x, y] = pos(f, r), color = ch === ch.toUpperCase() ? "w" : "b";
    pieces += `<image href="vendor/pieces/cburnett/${color}${ch.toUpperCase()}.svg" x="${x}" y="${y}" width="${sz}" height="${sz}"/>`;
  }
  let squares = "";
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const [x, y] = pos(f, r), name = files[f] + (8 - r), light = (r + f) % 2 === 0;
    const color = hl.includes(name) ? (light ? "#cdd26a" : "#aaa23a") : light ? "#f0d9b5" : "#b58863";
    squares += `<rect x="${x}" y="${y}" width="${sz}" height="${sz}" fill="${color}"/>`;
    if ((flip ? 7 - r : r) === 7) squares += `<text x="${x + sz - 4}" y="${y + sz - 3}" font-size="9" text-anchor="end" fill="${light ? "#b58863" : "#f0d9b5"}">${files[f]}</text>`;
    if ((flip ? 7 - f : f) === 0) squares += `<text x="${x + 2}" y="${y + 10}" font-size="9" fill="${light ? "#b58863" : "#f0d9b5"}">${8 - r}</text>`;
  }
  let ghost = "";
  if (ghostUci) {  // coup voulu (misclick) : case cible entourée en vert
    const f = files.indexOf(ghostUci[2]), r = 8 - +ghostUci[3], [x, y] = pos(f, r);
    ghost = `<rect x="${x + 2}" y="${y + 2}" width="${sz - 4}" height="${sz - 4}" fill="none" stroke="#2b8a3e" stroke-width="4"><title>coup voulu</title></rect>`;
  }
  return s + squares + pieces + ghost + "</svg>";
}

init();
