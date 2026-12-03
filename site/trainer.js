// « Entraînement » : des positions où tu t'es trompé, en cartes de répétition espacée. Trois séries :
//   - ouverture : erreurs d'ouverture (perte ≥ INACCURACY dans les 15 premiers coups) ;
//   - dures : gaffes en position dure (un seul coup tenait, ni reprise ni parade d'échec) : trouve-le ;
//   - simples : gaffes en position simple (plusieurs coups tenaient) : joue un coup qui tient.
// Une carte = une position (fusionnée si elle revient dans plusieurs parties). Misclicks exclus.
//
// Bonne réponse : le meilleur coup de l'analyse (Stockfish profondeur 14), ou tout autre coup qui ne perd
// pas plus que le seuil de la série (vérifié par l'éval cloud lichess / Stockfish du navigateur).
//
// Répétition espacée façon Leitner : bonne réponse du premier coup → boîte suivante (intervalle plus long),
// erreur → retour en boîte 1, et la carte revient plus tard dans la séance.
// Progression gardée dans le navigateur (localStorage), exportable.
import { Chess } from "./vendor/chess.js";
import { evalFen, wpOf, fenKey } from "./builder.js";

const KEY = "chess-trainer-v1" + KEY_SUFFIX;
const DAY = 86400e3;
const INTERVALS = [0, 1, 3, 7, 16, 35, 90];  // jours, par boîte (boîte 0 = nouvelle)
// Séries : seuil d'un autre coup accepté (pts de % de gain). Pour les gaffes, 10 = la définition de
// « un coup qui tient » (report.py, HARD_GAP).
const SERIES = {
  ouverture: { label: "Erreurs d'ouverture", alt: 5 },
  dures: { label: "Gaffes en position dure", alt: 10 },
  simples: { label: "Gaffes en position simple", alt: 10 },
};
const altMax = () => SERIES[T.opts.series].alt;
const REQUEUE_AFTER = 3;  // une carte ratée revient après 3 autres

const T = {
  state: { cards: {}, day: null, newToday: 0, newBySeries: {}, newPerDay: 15 },
  opts: { color: "", minSeen: 1, series: "ouverture" },
  queue: [], card: null, sel: null, dragFrom: null, phase: "ask", feedback: "", firstTry: true, played: null,
  session: { ok: 0, ko: 0 },
};
const q = (sel) => document.querySelector(sel);
const today = () => new Date().toISOString().slice(0, 10);
const sanOf = (label) => label.replace(/^\d+\.(\.\.)?/, "");

function load() {
  try { Object.assign(T.state, JSON.parse(localStorage.getItem(KEY) || "{}")); } catch (e) { /* ignore */ }
  if (T.state.day !== today()) { T.state.day = today(); T.state.newToday = 0; T.state.newBySeries = {}; }
  T.state.newBySeries = T.state.newBySeries || {};
}
// nouvelles cartes du jour, par série (newToday : ancien compteur, celui des ouvertures)
const newToday = () => (T.state.newBySeries[T.opts.series] ?? (T.opts.series === "ouverture" ? T.state.newToday : 0));
const bumpNew = () => { T.state.newBySeries[T.opts.series] = newToday() + 1; };
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(T.state)); } catch (e) { /* ignore */ } };

// ------------------------------------------------------------------ cartes
function buildCards() {
  return T.opts.series === "ouverture" ? openingCards() : blunderCards(T.opts.series === "dures");
}

// Dernier coup joué avant une position (pour le surligner), à partir d'une ligne de coups SAN.
function lastOf(line) {
  if (!line.length) return null;
  const g = new Chess();
  for (const s of line) g.move(s);
  const m = g.history({ verbose: true }).slice(-1)[0];
  return { from: m.from, to: m.to };
}

// Gaffes (misclicks exclus) en position dure ou simple ; il faut la position avant le coup (fen).
function blunderCards(hard) {
  const cards = new Map();
  for (const g of filtered()) {
    if (T.opts.color && g.color !== T.opts.color) continue;
    for (const b of realBlunders(g)) {
      if (!b.fen || !b.best || b.hard !== hard) continue;
      const key = fenKey(b.fen);
      let card = cards.get(key);
      if (!card) {
        card = { key, fen: b.fen, line: [], prev: b.prev ? { from: b.prev.slice(0, 2), to: b.prev.slice(2, 4) } : null,
          color: g.color, best: b.best, wrong: {}, games: [], loss: 0, last: 0, wpBefore: b.wp_before, gap: b.gap, ply: b.ply, move: b.move,
          where: `${date(g.end_time)} contre ${g.opponent}` };
        cards.set(key, card);
      }
      const played = sanOf(b.move);
      card.wrong[played] = (card.wrong[played] || 0) + 1;
      card.games.push(g.id);
      card.loss = Math.max(card.loss, b.loss);
      if (g.end_time > card.last) card.last = g.end_time;
    }
  }
  return [...cards.values()].filter((c) => c.games.length >= T.opts.minSeen);
}

function openingCards() {
  const cards = new Map();
  for (const g of filtered()) {
    if (!g.moves || (T.opts.color && g.color !== T.opts.color)) continue;
    for (const e of g.opening_errors) {
      if (!e.best || e.ply > g.moves.length) continue;
      const line = g.moves.slice(0, e.ply - 1);
      const c = new Chess();
      try { for (const san of line) c.move(san); } catch (err) { continue; }
      const key = fenKey(c.fen());
      let card = cards.get(key);
      if (!card) {
        card = { key, fen: c.fen(), line, prev: lastOf(line), color: g.color, best: e.best, wrong: {}, games: [], loss: 0, last: 0, wpBefore: e.wp_before };
        cards.set(key, card);
      }
      const played = sanOf(e.move);
      card.wrong[played] = (card.wrong[played] || 0) + 1;
      card.games.push(g.id);
      card.loss = Math.max(card.loss, e.loss);
      if (g.end_time > card.last) { card.last = g.end_time; card.best = e.best; card.wpBefore = e.wp_before; }
    }
  }
  return [...cards.values()].filter((c) => c.games.length >= T.opts.minSeen);
}

const progress = (c) => T.state.cards[c.key];
const isDue = (c, now) => progress(c) && progress(c).due <= now;

function buildQueue() {
  const all = buildCards(), now = Date.now();
  const due = all.filter((c) => isDue(c, now)).sort((a, b) => progress(a).due - progress(b).due);
  // nouvelles : d'abord les positions qui reviennent souvent, puis les plus récentes (ton répertoire actuel)
  const fresh = all.filter((c) => !progress(c))
    .sort((a, b) => b.games.length - a.games.length || b.last - a.last);
  const left = Math.max(0, T.state.newPerDay - newToday());
  T.all = all;
  T.freshLeft = fresh.length;
  T.queue = [...due, ...fresh.slice(0, left).map((c) => ({ ...c, isNew: true }))];
}

function grade(card, ok) {
  const p = T.state.cards[card.key] || { box: 0, reps: 0, lapses: 0 };
  if (card.isNew && !T.state.cards[card.key]) bumpNew();
  p.reps++;
  if (ok) p.box = Math.min(INTERVALS.length - 1, p.box + 1);
  else { p.box = 1; p.lapses++; }
  // intervalle : 1 jour en boîte 1, etc. Une erreur → revoir demain (et plus tard dans la séance).
  p.due = Date.now() + INTERVALS[p.box] * DAY - 3600e3;  // −1 h : la carte est due à la même heure le jour J
  p.last = Date.now();
  T.state.cards[card.key] = p;
  save();
}

// ------------------------------------------------------------------ échiquier
const pieceSrc = (p) => `vendor/pieces/cburnett/${p.color}${p.type.toUpperCase()}.svg`;

function drawBoard(highlight) {
  const c = new Chess(T.card.fen), flip = T.card.color === "black";
  const targets = T.sel && T.phase === "ask" ? c.moves({ square: T.sel, verbose: true }).map((m) => m.to) : [];
  const last = T.card.prev;
  let html = "";
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const file = flip ? 7 - f : f, rank = flip ? r + 1 : 8 - r;
    const sq = "abcdefgh"[file] + rank, p = c.get(sq), light = (file + rank) % 2 === 0; // a1 (0 + 1) est une case sombre
    const hl = highlight && (sq === highlight.from || sq === highlight.to);
    const cls = ["sq", light ? "light" : "dark", hl ? "sel" : last && (sq === last.from || sq === last.to) ? "last" : "",
      sq === T.sel ? "sel" : "", targets.includes(sq) ? (p ? "target cap" : "target") : ""].join(" ");
    const coord = (f === 0 ? `<i class="rk">${rank}</i>` : "") + (r === 7 ? `<i class="fl">${"abcdefgh"[file]}</i>` : "");
    html += `<div class="${cls}" data-sq="${sq}">${coord}${p ? `<img class="pc" src="${pieceSrc(p)}" alt="" draggable="false">` : ""}</div>`;
  }
  q("#tboard").innerHTML = html;
}

const squareAt = (e) => { const el = document.elementFromPoint(e.clientX, e.clientY); return el && el.closest("[data-sq]") ? el.closest("[data-sq]").dataset.sq : null; };

function bindBoard() {
  const board = q("#tboard");
  board.onpointerdown = (e) => {
    if (T.phase !== "ask") return;
    const sq = squareAt(e);
    if (!sq) return;
    e.preventDefault();
    if (T.sel && T.sel !== sq && tryMove(T.sel, sq)) return;
    const c = new Chess(T.card.fen), p = c.get(sq);
    T.sel = p && p.color === c.turn() ? sq : null;
    T.dragFrom = T.sel;
    drawBoard();
  };
  board.onpointerup = (e) => {
    const from = T.dragFrom, sq = squareAt(e);
    T.dragFrom = null;
    if (from && sq && sq !== from && T.phase === "ask") tryMove(from, sq);
  };
}

function tryMove(from, to) {
  const c = new Chess(T.card.fen);
  const moves = c.moves({ square: from, verbose: true }).filter((m) => m.to === to);
  if (!moves.length) return false;
  const m = moves.find((x) => !x.promotion || x.promotion === "q");
  T.sel = null;
  answer(m.san);
  return true;
}

// ------------------------------------------------------------------ réponse
async function answer(san) {
  const card = T.card;
  T.played = san;
  const c = new Chess(card.fen);
  const mv = c.move(san);
  drawBoardAfter(mv);
  if (san === card.best) return finish(true, `<b class="pos">Exact : ${esc(san)}</b> est le meilleur coup.`);
  if (card.wrong[san]) return finish(false, `<b class="neg">${esc(san)}, c'est l'erreur que tu as faite en partie</b>${card.wrong[san] > 1 ? ` (${card.wrong[san]} fois)` : ""}.`);
  // autre coup : on vérifie avec l'ordi
  T.phase = "checking";
  draw();
  const meWhite = card.color === "white";
  const [before, after] = [await evalFen(card.fen), await evalFen(c.fen())];
  if (T.card !== card) return;
  if (!before || !after) return finish(false, `Impossible de vérifier ${esc(san)} (pas d'évaluation disponible).`);
  const loss = wpOf(before.cp, meWhite) - wpOf(after.cp, meWhite);
  if (loss <= altMax()) return finish(true, `<b class="pos">${esc(san)} est bon aussi</b> (−${fmt(Math.max(0, loss), 1)} pt de % de gain). Le coup de l'analyse : <b>${esc(card.best)}</b>.`);
  return finish(false, `<b class="neg">${esc(san)} perd ${fmt(loss)} pts de % de gain.</b>`);
}

function drawBoardAfter(mv) { drawBoard({ from: mv.from, to: mv.to }); }

function finish(ok, msg) {
  const card = T.card;
  if (T.firstTry) {
    // une carte ratée revue dans la même séance ne change pas de boîte : c'est juste pour la mémoriser
    if (!card.retry) { grade(card, ok); T.session[ok ? "ok" : "ko"]++; }
    if (!ok) T.queue.splice(Math.min(REQUEUE_AFTER, T.queue.length), 0, { ...card, isNew: false, retry: true });
  }
  T.firstTry = false;
  T.phase = ok ? "done" : "wrong";
  T.feedback = msg;
  draw();
}

function showAnswer() {
  const c = new Chess(T.card.fen), mv = c.move(T.card.best);
  drawBoard({ from: mv.from, to: mv.to });
  T.phase = "done";
  T.feedback += ` Le bon coup : <b>${esc(T.card.best)}</b>.`;
  draw(true);
}

function retry() { T.phase = "ask"; T.feedback = ""; drawBoard(); draw(); }

function next() {
  T.card = T.queue.shift() || null;
  T.sel = null; T.phase = "ask"; T.feedback = ""; T.firstTry = true; T.played = null;
  render();
}

// ------------------------------------------------------------------ vue
const moveLbl = (i, san, force) => (i % 2 === 0 ? `${i / 2 + 1}.${san}` : force ? `${(i + 1) / 2}…${san}` : san);

function stats() {
  const now = Date.now(), all = T.all || [];
  const seen = all.filter((c) => progress(c));
  return {
    total: all.length, seen: seen.length,
    due: all.filter((c) => isDue(c, now)).length,
    mastered: seen.filter((c) => progress(c).box >= 4).length,
    newLeft: Math.min(T.freshLeft ?? 0, Math.max(0, T.state.newPerDay - newToday())),
  };
}

function draw(skipBoard) {
  const card = T.card, s = stats();
  q("#tstats").innerHTML = `${s.due} à revoir · ${s.newLeft} nouvelles aujourd'hui · ${s.seen}/${s.total} positions vues · ${s.mastered} maîtrisées (revues avec succès 4 fois de suite ou plus)` +
    (T.session.ok + T.session.ko ? ` · séance : <span class="pos">${T.session.ok} ✓</span> <span class="neg">${T.session.ko} ✗</span>` : "");
  if (!card) return;
  const p = progress(card);
  const games = [...new Set(card.games)];
  q("#tinfo").innerHTML = `
    <p><b>Tu as les ${card.color === "white" ? "Blancs" : "Noirs"}.</b> ${T.opts.series === "dures" ? "Un seul coup tient : trouve-le."
      : T.opts.series === "simples" ? "Plusieurs coups tiennent : joue-en un sans gaffer." : "Trouve le meilleur coup."}
      ${card.isNew ? `<span class="tag">nouvelle</span>` : card.retry ? `<span class="tag t-gaffe">à refaire</span>` : `<span class="tag">boîte ${p ? p.box : 0}</span>`}</p>
    ${T.opts.series === "ouverture" ? `<p class="tline">${card.line.map((m, i) => esc(moveLbl(i, m, i === 0))).join(" ") || "Position initiale"}</p>`
      : `<p class="tline">Coup ${Math.ceil(card.ply / 2)} · ton % de gain : ${fmt(card.wpBefore)} %</p>`}
    <p class="muted small">Position où tu t'es trompé dans ${games.length} partie${games.length > 1 ? "s" : ""}${card.where ? ` (${esc(card.where)})` : ""}.
      ${T.phase !== "ask" ? `En partie tu as joué : ${Object.entries(card.wrong).map(([m, n]) => `<b>${esc(m)}</b>${n > 1 ? ` (${n}×)` : ""}`).join(", ")} ; perte jusqu'à ${fmt(card.loss)} pts.` : ""}</p>
    <div class="tfeedback">${T.phase === "checking" ? `<span class="muted">Vérification de ${esc(T.played)} avec l'ordi…</span>` : T.feedback}</div>
    <div class="actions">
      ${T.phase === "ask" ? `<button id="tshow">Je ne sais pas</button>` : ""}
      ${T.phase === "wrong" ? `<button id="tretry">Réessayer</button> <button id="tshow">Voir la solution</button>` : ""}
      ${T.phase === "done" || T.phase === "wrong" ? `<button id="tnext" class="primary">Suivante ➜</button>` : ""}
    </div>
    ${T.phase !== "ask" && T.phase !== "checking" && T.opts.series !== "ouverture" ? `<p class="small">
      <a href="#/partie/${esc(games[0])}?ply=${card.ply - 1}">voir la partie</a></p>` : ""}
    ${T.phase !== "ask" && T.phase !== "checking" && T.opts.series === "ouverture" ? `<p class="small">
      <a href="#/partie/${esc(games[games.length - 1])}">voir la partie</a> ·
      <a href="#/construire?${new URLSearchParams({ couleur: card.color, ligne: [...card.line, card.best].join(" ") })}">ouvrir la ligne dans Construire</a> ·
      <a href="#/arbre?${new URLSearchParams({ couleur: card.color, ligne: card.line.join(" ") })}">voir dans l'Arbre</a></p>` : ""}`;
  const b = (id, fn) => { const el = q(id); if (el) el.onclick = fn; };
  b("#tshow", () => { if (T.firstTry) finish(false, "Pas trouvé."); showAnswer(); });
  b("#tretry", retry);
  b("#tnext", next);
  if (!skipBoard && T.phase === "ask") drawBoard();
}

function render() {
  if (!T.card) {
    const s = stats();
    const none = T.opts.series === "ouverture" ? "Aucune erreur d'ouverture avec ces filtres."
      : "Aucune gaffe de ce type avec ces filtres (la difficulté des positions est calculée par run.py ; les parties pas encore traitées n'apparaissent pas).";
    q("#tmain").innerHTML = `<div class="card"><h3 style="margin-top:0">${s.total ? "C'est tout pour aujourd'hui 🎉" : none}</h3>
      <p>${s.total ? `Reviens demain pour les révisions. Tu peux aussi augmenter le nombre de nouvelles positions par jour ci-dessus.` : ""}</p></div>`;
    draw();
    return;
  }
  q("#tmain").innerHTML = `<div class="game">
    <div><div class="card board-wrap"><div id="tboard" class="iboard"></div></div></div>
    <div><div class="card" id="tinfo"></div></div></div>`;
  bindBoard();
  drawBoard();
  draw();
}

function onKey(e) {
  if (!location.hash.startsWith("#/entrainement") || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if (e.key === "Enter" && (T.phase === "done" || T.phase === "wrong")) next();
}

let bound = false;
function view(params) {
  load();
  if (!bound) { document.addEventListener("keydown", onKey); bound = true; }
  T.opts.color = params.get("couleur") || "";
  T.opts.minSeen = +(params.get("vu") || 1);
  T.opts.series = SERIES[params.get("serie")] ? params.get("serie") : "ouverture";
  const set = (k, v) => { if (v === "" || v === "1" && k === "vu") params.delete(k); else params.set(k, v); location.hash = "#/entrainement?" + params.toString(); };

  const th = S.meta.thresholds || {};
  const what = {
    ouverture: `Tes erreurs d'ouverture (perte ≥ ${th.INACCURACY ?? 10} pts de % de gain dans les 15 premiers coups)`,
    dures: `Tes gaffes (perte ≥ ${th.BLUNDER ?? 30} pts) en <b>position dure</b> : un seul coup tenait (le 2<sup>e</sup> meilleur perdait déjà ≥ ${th.HARD_GAP ?? 10} pts), et ce n'était ni une reprise ni une parade d'échec. De vrais exercices de calcul`,
    simples: `Tes gaffes (perte ≥ ${th.BLUNDER ?? 30} pts) en <b>position simple</b> : plusieurs coups tenaient, ou le seul bon coup était une reprise ou une parade d'échec. Des exercices de vigilance : vérifie ce que ton coup laisse à l'adversaire`,
  }[T.opts.series];
  q("#view").innerHTML = `<p class="note">${what},
    à refaire en répétition espacée : chaque position revient après 1, 3, 7, 16, 35 puis 90 jours tant que tu trouves le bon coup du premier essai, et dès le lendemain si tu te trompes.
    Les positions où tu t'es trompé plusieurs fois passent en premier, puis les plus récentes. Un autre coup que celui de l'analyse est accepté s'il ne perd pas plus de ${altMax()} pts (vérifié par l'ordi). Misclicks exclus.
    Filtres du haut (cadence, depuis, classées) appliqués. Progression gardée dans ce navigateur, nouvelles positions comptées par série.</p>
    <div class="filters" style="margin-bottom:10px">
      <label>Série <select id="tserie">${Object.entries(SERIES).map(([k, v]) => `<option value="${k}" ${k === T.opts.series ? "selected" : ""}>${v.label}</option>`).join("")}</select></label>
      <label>Couleur <select id="tcolor"><option value="">les deux</option><option value="white" ${T.opts.color === "white" ? "selected" : ""}>Blancs</option><option value="black" ${T.opts.color === "black" ? "selected" : ""}>Noirs</option></select></label>
      <label>Positions ratées au moins <select id="tseen">${[1, 2, 3].map((k) => `<option ${k === T.opts.minSeen ? "selected" : ""}>${k}</option>`).join("")}</select> fois</label>
      <label>Nouvelles par jour <input id="tnew" type="number" min="0" max="200" value="${T.state.newPerDay}" style="width:4em"></label>
      <button id="texport">Exporter la progression</button>
      <label class="button">Importer<input id="timport" type="file" accept=".json" hidden></label>
    </div>
    <p id="tstats" class="small"></p>
    <div id="tmain"></div>`;
  q("#tcolor").onchange = (e) => set("couleur", e.target.value);
  q("#tserie").onchange = (e) => set("serie", e.target.value === "ouverture" ? "" : e.target.value);
  q("#tseen").onchange = (e) => set("vu", e.target.value);
  q("#tnew").onchange = (e) => { T.state.newPerDay = Math.max(0, +e.target.value || 0); save(); view(params); };
  q("#texport").onclick = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(T.state, null, 1)], { type: "application/json" }));
    a.download = "entrainement.json"; a.click();
  };
  q("#timport").onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { const st = JSON.parse(await f.text()); if (st.cards) { T.state = { ...T.state, ...st }; save(); view(params); } } catch (err) { alert("Fichier invalide."); }
  };
  buildQueue();
  T.card = null;
  next();
}

window.Trainer = { view };
window.dispatchEvent(new Event("trainer-ready"));
