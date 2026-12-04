// « Construire » : construire son répertoire en jouant sur l'échiquier ou à partir de ses parties,
// et vérifier avec l'ordinateur qu'une ligne est acceptable.
//
// Règles du jeu : chess.js (vendor/chess.js, BSD-2).
// Évaluations : d'abord l'éval « cloud » de lichess (profondeur 30–70, instantanée, positions connues),
// sinon Stockfish 19 lite dans le navigateur (vendor/stockfish, GPL-3), profondeur LOCAL_DEPTH.
// Statistiques : explorateur lichess « masters » + tes propres parties (games.json, champ "moves").
//
// Le répertoire est un arbre par couleur, gardé dans le navigateur (localStorage), exportable en
// JSON (à placer dans site/data/repertoire.json pour le retrouver partout) ou en PGN.
//
// Ce module utilise les globales de app.js (S, esc, fmt, signed, filtered).
import { Chess } from "./vendor/chess.js";

const REP_KEY = "chess-repertoire-v1" + KEY_SUFFIX;
const EVAL_KEY = "chess-evals-v1";
const LOCAL_DEPTH = 16;
const MATE_CP = 1000;

const B = {
  color: "white", line: [], cur: 0, sel: null, dragFrom: null,
  rep: { white: { m: {} }, black: { m: {} } },
  check: null, checkGen: 0, posGen: 0, loaded: false,
  played: null,  // premiers coups de toutes tes parties (data/played.json), analysées ou non
  detect: { since: null, min: 5, share: 20 },
  // réponse adverse automatique : après chacun de tes coups, le site joue une réponse fréquente
  // theory : la théorie s'arrête sous ce nombre de parties de maîtres ; maxMove : ou à ce coup au plus
  // (les lignes principales gardent des milliers de parties de maîtres jusqu'au coup 20 et plus)
  auto: { on: true, src: "masters", theory: 50, maxMove: 12 }, autoGen: 0, autoMsg: "",
};
const AUTO_KEY = "chess-builder-auto-v1";
try { Object.assign(B.auto, JSON.parse(localStorage.getItem(AUTO_KEY) || "{}")); } catch (e) { /* ignore */ }
const saveAuto = () => { try { localStorage.setItem(AUTO_KEY, JSON.stringify(B.auto)); } catch (e) { /* ignore */ } };
const q = (sel) => document.querySelector(sel);
const th = () => S.meta.thresholds || {};

// ------------------------------------------------------------------ outils
const wpOf = (cp, meWhite) => { const c = meWhite ? cp : -cp; return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * c)) - 1); };
const fenKey = (fen) => fen.split(" ").slice(0, 4).join(" ");
const moveNo = (ply, san, force) => (ply % 2 === 0 ? `${ply / 2 + 1}.${san}` : force ? `${(ply + 1) / 2}...${san}` : san);

function gameAt(n) {
  const c = new Chess();
  for (const san of B.line.slice(0, n)) c.move(san);
  return c;
}

// Lichess note le roque « roi prend tour » (e1h1) ; chess.js attend e1g1.
function uciToSan(fen, uci) {
  if (!uci) return null;
  const c = new Chess(fen);
  let from = uci.slice(0, 2), to = uci.slice(2, 4);
  const p = c.get(from);
  if (p && p.type === "k" && from[0] === "e" && (to[0] === "h" || to[0] === "a") && from[1] === to[1]) to = (to[0] === "h" ? "g" : "c") + to[1];
  try { return c.move({ from, to, promotion: uci[4] || "q" }).san; } catch (e) { return null; }
}

// ------------------------------------------------------------------ évaluations
let evalCache = {};
try { evalCache = JSON.parse(localStorage.getItem(EVAL_KEY) || "{}"); } catch (e) { /* stockage indisponible */ }
const saveEvals = () => { try { localStorage.setItem(EVAL_KEY, JSON.stringify(evalCache)); } catch (e) { evalCache = {}; } };
let cloudOk = true;

class LocalEngine {
  constructor() { this.worker = null; this.chain = Promise.resolve(); }
  analyse(fen, depth, stale) {
    const job = this.chain.then(() => new Promise((resolve) => {
      if (stale && stale()) return resolve(null);
      if (!this.worker) { this.worker = new Worker("vendor/stockfish/stockfish-19-lite-single.js"); this.worker.postMessage("uci"); }
      let last = null;
      this.worker.onmessage = (e) => {
        const line = String(e.data);
        if (line.startsWith("info") && line.includes(" pv ") && !/(lower|upper)bound/.test(line)) {
          const s = line.match(/score (cp|mate) (-?\d+)/), pv = line.match(/ pv (\S+)/), d = line.match(/ depth (\d+)/);
          if (s) last = { kind: s[1], v: +s[2], best: pv && pv[1], depth: d ? +d[1] : null };
        } else if (line.startsWith("bestmove")) resolve(last);
      };
      this.worker.postMessage("position fen " + fen);
      this.worker.postMessage("go depth " + depth);
    }));
    this.chain = job.catch(() => null);
    return job;
  }
}
const engine = new LocalEngine();

// Renvoie { cp (point de vue des Blancs), best (uci), depth, src } ou null si abandonnée.
async function evalFen(fen, stale) {
  const key = fenKey(fen);
  if (evalCache[key]) return evalCache[key];
  const c = new Chess(fen);
  if (c.isCheckmate()) return { cp: c.turn() === "w" ? -MATE_CP : MATE_CP, best: null, depth: 0, src: "mat" };
  if (c.isDraw() || c.isStalemate()) return { cp: 0, best: null, depth: 0, src: "nulle" };
  let res = null;
  if (cloudOk) {
    try {
      const r = await fetch(`https://lichess.org/api/cloud-eval?fen=${encodeURIComponent(fen)}`);
      if (r.status === 429) cloudOk = false;
      if (r.ok) {
        const d = await r.json(), pv = d.pvs[0];
        const cp = pv.cp !== undefined ? pv.cp : pv.mate > 0 ? MATE_CP : -MATE_CP;
        res = { cp: Math.max(-MATE_CP, Math.min(MATE_CP, cp)), best: pv.moves.split(" ")[0], depth: d.depth, src: "cloud lichess" };
      }
    } catch (e) { /* hors ligne : moteur local */ }
  }
  if (!res) {
    if (stale && stale()) return null;
    const out = await engine.analyse(fen, LOCAL_DEPTH, stale);
    if (!out) return null;
    let cp = out.kind === "mate" ? (out.v > 0 ? MATE_CP : -MATE_CP) : Math.max(-MATE_CP, Math.min(MATE_CP, out.v));
    if (fen.split(" ")[1] === "b") cp = -cp;  // UCI : score du camp au trait
    res = { cp, best: out.best, depth: out.depth, src: "Stockfish (navigateur)" };
  }
  evalCache[key] = res;
  saveEvals();
  return res;
}

// ------------------------------------------------------------------ explorateur
const mastersCache = new Map();
async function masters(fen) {
  const key = fenKey(fen);
  if (mastersCache.has(key)) return mastersCache.get(key);
  try {
    const r = await fetch(`https://explorer.lichess.ovh/masters?fen=${encodeURIComponent(fen)}&moves=15&topGames=0`);
    if (!r.ok) return null;
    const d = await r.json();
    mastersCache.set(key, d);
    return d;
  } catch (e) { return null; }
}

// Tes parties selon les filtres du haut (cadence, depuis, classées). Toutes les parties si
// data/played.json existe, sinon seulement les parties analysées.
function myGames(sinceOverride) {
  if (!B.played) return filtered();
  const tc = document.querySelector("#f-tc").value, rated = document.querySelector("#f-rated").checked;
  const since = sinceOverride !== undefined ? sinceOverride : document.querySelector("#f-since").value;
  const sinceT = since ? new Date(since + "-01").getTime() / 1000 : 0;
  return B.played.filter((g) => (!tc || g.time_class === tc) && g.end_time >= sinceT && (!rated || g.rated));
}

async function loadPlayed() {
  try {
    const r = await fetch(DATA + "played.json", { cache: "no-cache" });
    if (!r.ok) return;
    B.played = (await r.json()).map(([t, c, score, tc, rated, moves]) => ({
      end_time: t, color: c === "w" ? "white" : "black", score, time_class: tc, rated: !!rated, moves: moves.split(" "),
    }));
  } catch (e) { /* facultatif : repli sur les parties analysées */ }
}

// Tes parties (avec cette couleur) qui passent par la ligne actuelle : coup suivant, nombre, ton score.
function myGamesHere() {
  const prefix = B.line.slice(0, B.cur);
  const next = new Map();
  let total = 0;
  for (const g of myGames()) {
    if (g.color !== B.color || !g.moves || g.moves.length <= prefix.length) continue;
    if (!prefix.every((s, i) => g.moves[i] === s)) continue;
    total++;
    const s = g.moves[prefix.length];
    const e = next.get(s) || { n: 0, score: 0 };
    e.n++; e.score += g.score;
    next.set(s, e);
  }
  return { total, moves: [...next.entries()].sort((a, b) => b[1].n - a[1].n) };
}

// ------------------------------------------------------------------ répertoire détecté
// Construit l'arbre de ce que tu joues vraiment, à partir de tes parties :
// - à ton tour : tes coups joués dans au moins `share` % des parties (au moins le plus fréquent) ;
// - au tour adverse : toutes les réponses vues dans au moins `min` parties.
// On s'arrête quand il reste moins de `min` parties dans la position.
function detectRep(color) {
  const { since, min, share } = B.detect;
  const games = myGames(since).filter((g) => g.color === color);
  const meWhite = color === "white";
  const build = (subset, ply) => {
    const node = { m: {}, n: subset.length, s: subset.reduce((a, g) => a + g.score, 0) };
    if (subset.length < min) return node;
    const groups = new Map();
    for (const g of subset) {
      const san = g.moves[ply];
      if (!san) continue;
      if (!groups.has(san)) groups.set(san, []);
      groups.get(san).push(g);
    }
    const sorted = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
    const mine = (ply % 2 === 0) === meWhite;
    const kept = sorted.filter(([, gs], k) => gs.length >= min && (!mine || k === 0 || 100 * gs.length / subset.length >= share));
    for (const [san, gs] of kept) node.m[san] = build(gs, ply + 1);
    return node;
  };
  return build(games, 0);
}

function detectedHTML(node, path) {
  const kids = Object.entries(node.m);
  if (!kids.length) return "";
  const meWhite = B.color === "white";
  let html = "<ul>";
  for (const [san, child] of kids) {
    let p = [...path, san], n = child;
    const segs = [p.slice()];
    while (Object.keys(n.m).length === 1) {
      const [s2, c2] = Object.entries(n.m)[0];
      p = [...p, s2]; segs.push(p.slice()); n = c2;
    }
    const first = child, mine = (path.length % 2 === 0) === meWhite;
    const repNode = nodeAt(path), inRep = repNode && repNode.m[san];
    const other = mine && repNode && !inRep && Object.keys(repNode.m).length;
    html += `<li>` + segs.map((pp, k) => `<a class="mv" data-path="${esc(pp.join(" "))}">${esc(moveNo(pp.length - 1, pp[pp.length - 1], k === 0))}</a>`).join(" ") +
      ` <span class="muted small">${first.n} p. · ${fmt(100 * first.s / first.n)} %</span>` +
      (inRep ? ` <span class="inrep" title="déjà dans ton répertoire">★</span>` : "") +
      (other ? ` <span class="hole" title="ton répertoire prévoit un autre coup ici">≠ répertoire</span>` : "") +
      detectedHTML(n, p) + "</li>";
  }
  return html + "</ul>";
}

function mergeTree(dst, src) {
  for (const [san, child] of Object.entries(src.m)) {
    dst.m[san] = dst.m[san] || { m: {} };
    mergeTree(dst.m[san], child);
  }
}
const stripStats = (node) => ({ m: Object.fromEntries(Object.entries(node.m).map(([s, c]) => [s, stripStats(c)])) });

function drawDetected() {
  const el = q("#bdetect");
  if (!el) return;
  const tree = detectRep(B.color);
  const src = B.played ? `${tree.n} parties avec les ${B.color === "white" ? "Blancs" : "Noirs"}`
    : `${tree.n} parties <b>analysées</b> seulement (relance <code>run.py</code> pour avoir toutes tes parties)`;
  el.innerHTML = `<p class="muted small">${src}. Ton score est indiqué après chaque coup.</p>` +
    (Object.keys(tree.m).length ? `<div class="tree">${detectedHTML(tree, [])}</div>` : `<p class="muted">Pas assez de parties : élargis la période ou baisse le minimum.</p>`);
  B.detected = tree;
}

// ------------------------------------------------------------------ répertoire (arbre)
function loadRep(base) {
  let local = null;
  try { local = JSON.parse(localStorage.getItem(REP_KEY) || "null"); } catch (e) { /* ignore */ }
  const rep = local || base;
  if (rep && rep.white && rep.black) B.rep = rep;
}
let repVersion = 0;  // change à chaque modification du répertoire (recalcul des trous)
const saveRep = () => { repVersion++; try { localStorage.setItem(REP_KEY, JSON.stringify(B.rep)); } catch (e) { /* ignore */ } };

function nodeAt(path) {
  let n = B.rep[B.color];
  for (const san of path) { n = n.m[san]; if (!n) return null; }
  return n;
}

function conflicts(line) {
  const out = [];
  let n = B.rep[B.color];
  for (let i = 0; i < line.length && n; i++) {
    const mine = (i % 2 === 0) === (B.color === "white");
    const others = Object.keys(n.m).filter((s) => s !== line[i]);
    if (mine && others.length) out.push(`au coup ${moveNo(i, line[i], true)}, ton répertoire joue déjà ${others.map((s) => moveNo(i, s, true)).join(", ")}`);
    n = n.m[line[i]];
  }
  return out;
}

async function addLine() {
  const line = B.line.slice(0, B.cur);
  if (!line.length) return;
  const warn = conflicts(line);
  if (warn.length && !confirm(`Attention : ${warn.join(" ; ")}.\nAjouter quand même cette alternative ?`)) return;
  let n = B.rep[B.color];
  for (const san of line) n = n.m[san] = n.m[san] || { m: {} };
  saveRep();
  drawTree();
  drawComment();  // la zone de commentaire apparaît maintenant que la ligne existe
  // verdict de l'ordinateur, enregistré sur la feuille de la ligne
  const res = await checkLine();
  if (res && res.key === line.join(" ")) {
    const leaf = nodeAt(line);
    if (leaf) { leaf.v = { verdict: res.verdict, final: Math.round(res.final), worst: Math.round(res.worst) }; saveRep(); drawTree(); }
  }
}

function removeBranch(pathStr) {
  const path = pathStr.split(" ");
  const parent = nodeAt(path.slice(0, -1));
  if (!parent || !confirm(`Supprimer ${path.map((s, i) => moveNo(i, s, i === 0)).join(" ")} et toute la suite ?`)) return;
  delete parent.m[path[path.length - 1]];
  saveRep(); drawTree(); drawExplorer(); drawComment();
}

function treeHTML(node, path) {
  const kids = Object.entries(node.m);
  if (!kids.length) return "";
  let html = "<ul>";
  for (const [san, child] of kids) {
    let p = [...path, san], n = child;
    const segs = [p.slice()];
    while (Object.keys(n.m).length === 1) {
      const [s2, c2] = Object.entries(n.m)[0];
      p = [...p, s2]; segs.push(p.slice()); n = c2;
    }
    const onLine = (pp) => pp.length <= B.cur && pp.every((s, i) => B.line[i] === s);
    html += `<li><button class="del" data-del="${esc([...path, san].join(" "))}" title="supprimer cette branche">×</button> ` +
      segs.map((pp, k) => `<a class="mv ${onLine(pp) ? "online" : ""}" data-path="${esc(pp.join(" "))}">${esc(moveNo(pp.length - 1, pp[pp.length - 1], k === 0))}</a>` +
        (nodeAt(pp)?.c ? ` <span title="${esc(nodeAt(pp).c)}">💬</span>` : "")).join(" ") +
      (n.v ? ` ${verdictBadge(n.v.verdict)}` : "") + treeHTML(n, p) + "</li>";
  }
  return html + "</ul>";
}

function pgnMoves(node, ply, forceNo) {
  const kids = Object.entries(node.m);
  if (!kids.length) return "";
  const num = (p, force) => (p % 2 === 0 ? `${p / 2 + 1}. ` : force ? `${(p + 1) / 2}... ` : "");
  const com = (n) => (n.c ? ` {${n.c.replace(/[{}]/g, "")}}` : "");
  const [s0, c0] = kids[0];
  let out = num(ply, forceNo) + s0 + com(c0);
  for (const [s, c] of kids.slice(1)) {
    const rest = pgnMoves(c, ply + 1, !!c.c);
    out += ` (${num(ply, true)}${s}${com(c)}${rest ? " " + rest : ""})`;
  }
  const rest = pgnMoves(c0, ply + 1, kids.length > 1 || !!c0.c);
  return rest ? `${out} ${rest}` : out;
}

function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
}

// ------------------------------------------------------------------ trous du répertoire
// On suit chacune de tes parties (positions, donc transpositions comprises) tant qu'elle reste dans
// ton répertoire. Elle en sort soit par un trou (c'est à toi et ton répertoire ne prévoit rien ici),
// soit par un écart (tu as joué autre chose que ce que prévoit ton répertoire). Les trous les plus
// fréquents deviennent des questions : « que joues-tu ici ? ».
B.holes = { since: null, min: 3, key: "", list: [], stats: null };
B.quiz = null;          // { hole, path, answer, feedback, added }
B.quizSkip = new Set(); // trous passés pendant cette visite

// Positions du répertoire de cette couleur : fen → coups prévus (union si transposition).
function repPositions(color) {
  const map = new Map();
  const walk = (node, c) => {
    const key = fenKey(c.fen());
    const set = map.get(key) || new Set();
    map.set(key, set);
    for (const [san, child] of Object.entries(node.m)) {
      let m;
      try { m = c.move(san); } catch (e) { continue; }
      set.add(m.san);
      walk(child, c);
      c.undo();
    }
  };
  walk(B.rep[color], new Chess());
  return map;
}

const KIND = { "imprévue": "réponse adverse non préparée", fin: "fin de ta préparation", vide: "répertoire vide" };

function findHoles() {
  const color = B.color, meWhite = color === "white";
  const key = [color, B.holes.since, B.holes.min, repVersion, q("#f-tc").value, q("#f-rated").checked, B.played ? B.played.length : 0].join("|");
  if (B.holes.key === key) return B.holes;
  const rep = repPositions(color), repEmpty = !Object.keys(B.rep[color].m).length;
  const holes = new Map(), st = { n: 0, hole: 0, dev: 0, full: 0, depth: [] };
  for (const g of myGames(B.holes.since)) {
    if (g.color !== color || !g.moves || !g.moves.length) continue;
    st.n++;
    const c = new Chess();
    let prevKind = null, end = "full", depth = g.moves.length;
    for (let i = 0; i < g.moves.length; i++) {
      const fen = fenKey(c.fen()), set = rep.get(fen), san = g.moves[i];
      if ((i % 2 === 0) === meWhite) {
        if (!set || !set.size) {
          end = "hole"; depth = i;
          const h = holes.get(fen) || { key: fen, fen: c.fen(), ply: i, n: 0, score: 0, paths: new Map(), moves: new Map(), kinds: {} };
          holes.set(fen, h);
          h.n++; h.score += g.score;
          const p = g.moves.slice(0, i).join(" ");
          h.paths.set(p, (h.paths.get(p) || 0) + 1);
          const mv = h.moves.get(san) || { n: 0, score: 0 };
          mv.n++; mv.score += g.score; h.moves.set(san, mv);
          const kind = repEmpty ? "vide" : prevKind || "fin";
          h.kinds[kind] = (h.kinds[kind] || 0) + 1;
          break;
        }
        if (!set.has(san)) { end = "dev"; depth = i; break; }
      } else {
        prevKind = !set || !set.size ? "fin" : set.has(san) ? null : "imprévue";
      }
      try { c.move(san); } catch (e) { end = "dev"; depth = i; break; }
    }
    st[end]++;
    st.depth.push(depth);
  }
  const list = [...holes.values()].filter((h) => h.n >= B.holes.min).sort((a, b) => b.n - a.n);
  for (const h of list) {
    h.path = [...h.paths.entries()].sort((a, b) => b[1] - a[1])[0][0].split(" ").filter(Boolean);
    h.kind = Object.entries(h.kinds).sort((a, b) => b[1] - a[1])[0][0];
    h.mine = [...h.moves.entries()].sort((a, b) => b[1].n - a[1].n);
  }
  st.depth.sort((a, b) => a - b);
  Object.assign(B.holes, { key, list, stats: st });
  return B.holes;
}

const lineText = (path, max = 8) => {
  const parts = path.map((s, i) => moveNo(i, s, i === 0));
  if (parts.length <= max) return parts.join(" ");
  const k = path.length - max;
  return "… " + path.slice(k).map((s, i) => moveNo(k + i, s, i === 0)).join(" ");
};

function drawHoles() {
  const el = q("#bholes");
  if (!el) return;
  const { list, stats: st } = findHoles();
  const cn = B.color === "white" ? "Blancs" : "Noirs";
  if (!st.n) { el.innerHTML = `<p class="muted">Aucune de tes parties avec les ${cn} sur cette période.</p>`; return; }
  const med = st.depth[Math.floor(st.depth.length / 2)];
  const q90 = st.depth[Math.floor(0.9 * (st.depth.length - 1))];
  const moveOf = (ply) => Math.floor(ply / 2) + 1;
  const p = (k) => fmt(100 * k / st.n);
  const summary = Object.keys(B.rep[B.color].m).length
    ? `Sur tes <b>${st.n}</b> parties avec les ${cn}, tu sors de ton répertoire en médiane au <b>coup ${moveOf(med)}</b>
       (9 parties sur 10 avant le coup ${moveOf(q90)}). Sortie par un trou : <b>${p(st.hole)} %</b> ·
       par un écart (tu joues autre chose que ton répertoire) : <b>${p(st.dev)} %</b> · couvert sur 15 coups : ${p(st.full)} %.`
    : `Ton répertoire ${cn} est vide : chaque partie commence par un trou.`;
  const row = (h, i) => {
    const top = h.mine[0], cur = B.quiz && B.quiz.hole.key === h.key;
    return `<tr class="click ${cur ? "online" : ""}" data-hole="${i}"><td class="left">${esc(lineText(h.path)) || "position initiale"}</td><td>${h.n}</td>
      <td>${fmt(100 * h.score / h.n)} %</td><td class="left small">${KIND[h.kind]}</td>
      <td class="left">${top ? `${esc(top[0])} <span class="muted">${fmt(100 * top[1].n / h.n)} %</span>` : ""}</td></tr>`;
  };
  el.innerHTML = `<p class="small">${summary}</p>` + (list.length
    ? `<div class="actions" style="margin:8px 0"><button id="bquiz-start" class="primary">Questionne-moi</button>
        <span class="muted small">${list.length} trou${list.length > 1 ? "s" : ""} vu${list.length > 1 ? "s" : ""} dans au moins ${B.holes.min} parties</span></div>
       <table class="expl"><tr><th class="left">Position (c'est à toi)</th><th>Parties</th><th>Ton score</th><th class="left">Type</th><th class="left">Tu y joues</th></tr>
       ${list.slice(0, 12).map(row).join("")}</table>`
    : `<p class="pos">Aucun trou vu dans au moins ${B.holes.min} parties : ton répertoire couvre tout ce que tu rencontres souvent.</p>`);
  const b = q("#bquiz-start");
  if (b) b.onclick = () => nextHole();
}

// ------------------------------------------------------------------ quiz
function startQuiz(h) {
  B.autoGen++;  // annule une réponse adverse automatique en attente
  B.quiz = { hole: h, path: h.path, answer: null, feedback: null, added: false };
  B.line = h.path.slice(); B.cur = B.line.length; B.check = null; B.autoMsg = "";
  refresh();
  q("#bboard").scrollIntoView({ behavior: "smooth", block: "center" });
}

function nextHole() {
  const { list } = findHoles();
  const cur = B.quiz && B.quiz.hole.key;
  if (cur && !B.quiz.added) B.quizSkip.add(cur);
  const h = list.find((x) => !B.quizSkip.has(x.key) && x.key !== cur);
  if (!h) { B.quiz = null; B.autoMsg = `<b>Plus de trou à te poser</b> dans tes positions fréquentes. Baisse le minimum de parties ou élargis la période pour aller plus loin.`; refresh(); return; }
  startQuiz(h);
}

// Le quiz est-il sur la position du trou (avant ou juste après ta réponse) ?
function quizState() {
  const z = B.quiz;
  if (!z) return null;
  const n = z.path.length, onPath = B.line.slice(0, n).join(" ") === z.path.join(" ");
  if (!onPath || B.cur < n) return "pause";
  if (B.cur === n) return "ask";
  return B.line[n] === z.answer ? "answered" : "pause";
}

async function gradeQuiz() {
  const z = B.quiz, meWhite = B.color === "white", t = th();
  const c = new Chess();
  for (const s of z.path) c.move(s);
  const fenB = c.fen();
  c.move(z.answer);
  const fenA = c.fen();
  z.feedback = `<span class="muted">L'ordi regarde ton coup…</span>`; drawQuiz();
  const [eb, ea, d] = await Promise.all([evalFen(fenB), evalFen(fenA), masters(fenB)]);
  if (B.quiz !== z) return;
  const parts = [];
  if (eb && ea) {
    const loss = Math.max(0, wpOf(eb.cp, meWhite) - wpOf(ea.cp, meWhite));
    const best = uciToSan(fenB, eb.best);
    const v = loss < (t.INACCURACY ?? 10) ? "acceptable" : loss < (t.MISTAKE ?? 20) ? "jouable mais imprécise" : "à éviter";
    parts.push(`${verdictBadge(v)} <b>${esc(z.answer)}</b> : ${loss >= 1 ? `−${fmt(loss, 1)} pts de % de gain` : "ne perd rien"}, position ${fmt(wpOf(ea.cp, meWhite))} % pour toi` +
      (best && best !== z.answer ? ` · meilleur coup selon l'ordi : <b>${esc(best)}</b>` : best ? " · c'est le meilleur coup de l'ordi" : ""));
  }
  if (d) {
    const total = d.white + d.draws + d.black;
    const sc = (m) => 100 * ((meWhite ? m.white : m.black) + m.draws / 2) / (m.white + m.draws + m.black);
    parts.push(total ? `Maîtres (${total.toLocaleString("fr-CH")} parties) : ` + d.moves.slice(0, 4).map((m) => {
      const n = m.white + m.draws + m.black;
      return `<b${m.san === z.answer ? ' class="pos"' : ""}>${esc(m.san)}</b> ${fmt(100 * n / total)} % <span class="muted">(score ${fmt(sc(m))} %)</span>`;
    }).join(", ") : "Aucune partie de maîtres ici.");
  }
  const mine = z.hole.mine.slice(0, 4).map(([s, e]) => `<b${s === z.answer ? ' class="pos"' : ""}>${esc(s)}</b> ${e.n}× <span class="muted">(score ${fmt(100 * e.score / e.n)} %)</span>`);
  if (mine.length) parts.push(`Dans tes parties ici, tu as joué : ${mine.join(", ")}.`);
  z.feedback = parts.map((x) => `<p>${x}</p>`).join("");
  drawQuiz();
}

function drawQuiz() {
  const el = q("#bquiz");
  if (!el) return;
  const z = B.quiz, state = quizState();
  if (!z) { el.innerHTML = ""; el.hidden = true; return; }
  el.hidden = false;
  const h = z.hole, k = findHoles().list.findIndex((x) => x.key === h.key);
  const head = `<b>Trou${k >= 0 ? ` n° ${k + 1}` : ""}</b> — position vue dans <b>${h.n}</b> de tes parties (${KIND[h.kind]}, ton score ${fmt(100 * h.score / h.n)} %).`;
  const stop = `<button data-quiz="stop">Arrêter</button>`;
  if (state === "pause") el.innerHTML = `<p>${head}</p><div class="actions"><button data-quiz="back" class="primary">Revenir à la question</button> <button data-quiz="next">Trou suivant</button> ${stop}</div>`;
  else if (state === "ask") el.innerHTML = `<p>${head} Ton répertoire ne dit pas quoi jouer. <b>Que joues-tu ?</b> Joue ton coup sur l'échiquier.</p>
    <div class="actions"><button data-quiz="next">Passer</button> ${stop}</div>`;
  else el.innerHTML = `<p>${head}</p>${z.feedback || ""}<div class="actions">
    ${z.added ? `<span class="pos">Ajouté au répertoire ✓</span>` : `<button data-quiz="add" class="primary">Ajouter ${esc(z.answer)} au répertoire</button>`}
    <button data-quiz="retry">Autre coup</button> <button data-quiz="next">Trou suivant</button> ${stop}</div>`;
}

async function onQuizClick(e) {
  const b = e.target.closest("[data-quiz]");
  if (!b) return;
  const z = B.quiz, a = b.dataset.quiz;
  if (!z) return;
  if (a === "stop") { B.quiz = null; refresh(); }
  else if (a === "next") nextHole();
  else if (a === "back" || a === "retry") { B.line = z.path.slice(); B.cur = B.line.length; z.answer = null; z.feedback = null; z.added = false; refresh(); }
  else if (a === "add") {
    B.cur = z.path.length + 1;
    const before = repVersion;
    await addLine();
    if (repVersion !== before && B.quiz === z) { z.added = true; drawQuiz(); drawHoles(); }
  }
}

// ------------------------------------------------------------------ commentaire de position
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

// Description automatique de la position, de ton point de vue : matériel, rois, structure de pions, développement.
function describe(fen) {
  const c = new Chess(fen), board = c.board(), me = B.color === "white" ? "w" : "b", op = me === "w" ? "b" : "w";
  const pieces = { w: [], b: [] };
  board.forEach((row, r) => row.forEach((p, f) => { if (p) pieces[p.color].push({ ...p, sq: "abcdefgh"[f] + (8 - r), f, rank: 8 - r }); }));
  const out = [];
  // matériel
  const mat = (col) => pieces[col].reduce((a, p) => a + VAL[p.type], 0);
  const diff = mat(me) - mat(op);
  const bishops = (col) => pieces[col].filter((p) => p.type === "b").length;
  if (diff === 0) out.push("Matériel égal" + (bishops(me) === 2 && bishops(op) < 2 ? ", et tu as la paire de fous" : bishops(op) === 2 && bishops(me) < 2 ? ", mais l'adversaire a la paire de fous" : "") + ".");
  else out.push(diff > 0 ? `Tu as ${diff === 1 ? "un pion" : `${diff} points de matériel`} de plus.` : `Tu as ${-diff === 1 ? "un pion" : `${-diff} points de matériel`} de moins${-diff <= 2 && B.cur ? " (gambit ?)" : ""}.`);
  // rois
  const kingSide = (col) => {
    const k = pieces[col].find((p) => p.type === "k");
    const home = col === "w" ? 1 : 8;
    if (k.rank !== home) return "roi sorti";
    return k.f >= 6 ? "petit roque" : k.f <= 2 ? "grand roque" : "roi au centre";
  };
  const km = kingSide(me), ko = kingSide(op);
  out.push(`Ton roi : ${km} ; roi adverse : ${ko}.` + ((km === "petit roque" && ko === "grand roque") || (km === "grand roque" && ko === "petit roque") ? " <b>Roques opposés</b> : course à l'attaque de pions sur les rois." : ""));
  // pions
  const pawnFiles = (col) => { const a = Array(8).fill(0); pieces[col].filter((p) => p.type === "p").forEach((p) => a[p.f]++); return a; };
  const pm = pawnFiles(me), po = pawnFiles(op);
  const F = (i) => "abcdefgh"[i];
  const isolated = (a) => a.map((n, i) => (n && !(a[i - 1] || 0) && !(a[i + 1] || 0) ? F(i) : null)).filter(Boolean);
  const doubled = (a) => a.map((n, i) => (n > 1 ? F(i) : null)).filter(Boolean);
  const passed = (col, other) => pieces[col].filter((p) => p.type === "p" && !pieces[other].some((o) => o.type === "p" && Math.abs(o.f - p.f) <= 1 &&
    (col === "w" ? o.rank > p.rank : o.rank < p.rank))).map((p) => p.sq);
  const facts = (who, a, col, other) => {
    const x = [];
    if (isolated(a).length) x.push(`pion${isolated(a).length > 1 ? "s" : ""} isolé${isolated(a).length > 1 ? "s" : ""} en ${isolated(a).join(", ")}`);
    if (doubled(a).length) x.push(`pions doublés en ${doubled(a).join(", ")}`);
    if (passed(col, other).length) x.push(`pion${passed(col, other).length > 1 ? "s" : ""} passé${passed(col, other).length > 1 ? "s" : ""} en ${passed(col, other).join(", ")}`);
    return x.length ? `${who} : ${x.join(", ")}.` : "";
  };
  out.push(facts("Toi", pm, me, op), facts("Adversaire", po, op, me));
  const open = pm.map((n, i) => (!n && !po[i] ? F(i) : null)).filter(Boolean);
  const halfMe = pm.map((n, i) => (!n && po[i] ? F(i) : null)).filter(Boolean);
  if (open.length) out.push(`Colonne${open.length > 1 ? "s" : ""} ouverte${open.length > 1 ? "s" : ""} : ${open.join(", ")}.`);
  if (halfMe.length) out.push(`Colonne${halfMe.length > 1 ? "s" : ""} semi-ouverte${halfMe.length > 1 ? "s" : ""} pour toi : ${halfMe.join(", ")}.`);
  // centre
  const center = (col) => pieces[col].filter((p) => p.type === "p" && ["d4", "e4", "d5", "e5"].includes(p.sq)).map((p) => p.sq);
  const cm = center(me), co = center(op);
  if (cm.length || co.length) out.push(`Centre : ${cm.length ? `tes pions ${cm.join(", ")}` : "aucun pion à toi"}, ${co.length ? `pions adverses ${co.join(", ")}` : "aucun pion adverse"}.`);
  // développement
  const undeveloped = (col) => {
    const home = col === "w" ? ["b1", "g1", "c1", "f1"] : ["b8", "g8", "c8", "f8"];
    return pieces[col].filter((p) => (p.type === "n" || p.type === "b") && home.includes(p.sq)).length;
  };
  const um = undeveloped(me), uo = undeveloped(op);
  if (um || uo) out.push(`Pièces mineures pas encore sorties : toi ${um}, adversaire ${uo}.`);
  return out.filter(Boolean);
}

async function drawComment() {
  const el = q("#bcomment");
  if (!el) return;
  const gen = B.posGen, fen = gameAt(B.cur).fen(), path = B.line.slice(0, B.cur), node = path.length ? nodeAt(path) : null;
  const facts = describe(fen);
  const noteBox = !path.length ? "" : node
    ? `<label class="small">Ton commentaire (gardé dans le répertoire, exporté en PGN)</label>
       <textarea id="bnote" rows="3" placeholder="Plans, idées, pièges à retenir…">${esc(node.c || "")}</textarea>`
    : `<p class="muted small">Ajoute la ligne au répertoire pour pouvoir y écrire ton commentaire.</p>`;
  el.innerHTML = `<h3 style="margin-top:0">La position ${path.length ? `après ${esc(moveNo(path.length - 1, path[path.length - 1], true))}` : "initiale"}</h3>
    <p id="bcomm-eval" class="muted">évaluation…</p><ul class="facts">${facts.map((f) => `<li>${f}</li>`).join("")}</ul>${noteBox}`;
  const ta = q("#bnote");
  if (ta) ta.oninput = () => { const n = nodeAt(path); if (n) { n.c = ta.value.trim() || undefined; saveRep(); } };
  const [e, d] = await Promise.all([evalFen(fen, () => gen !== B.posGen), masters(fen)]);
  if (gen !== B.posGen || !q("#bcomm-eval")) return;
  const meWhite = B.color === "white", parts = [];
  if (e) {
    const w = wpOf(e.cp, meWhite);
    const verdict = w >= 70 ? "tu as un net avantage" : w >= 58 ? "tu es un peu mieux" : w > 42 ? "c'est équilibré" : w > 30 ? "l'adversaire est un peu mieux" : "l'adversaire a un net avantage";
    parts.push(`L'ordi : <b>${signed((meWhite ? 1 : -1) * e.cp / 100, 1)}</b> pour toi, ${verdict} (${fmt(w)} % de gain).`);
  }
  if (d) {
    const total = d.white + d.draws + d.black;
    if (total) parts.push(`${total.toLocaleString("fr-CH")} parties de maîtres, score de ton camp ${fmt(100 * ((meWhite ? d.white : d.black) + d.draws / 2) / total)} % (nulles ${fmt(100 * d.draws / total)} %).`);
    else parts.push("Aucune partie de maîtres : tu es hors théorie.");
  }
  q("#bcomm-eval").innerHTML = parts.join(" ") || "Pas d'évaluation disponible.";
  q("#bcomm-eval").classList.remove("muted");
}

// ------------------------------------------------------------------ vérification d'une ligne
const verdictBadge = (v) => `<span class="verdict ${{ "acceptable": "ok", "jouable mais imprécise": "meh", "à éviter": "bad" }[v] || ""}">${esc(v)}</span>`;

// Note : comme pour tes parties, une erreur = perte de % de gain (seuils de config.py).
function verdictOf(worst, final) {
  const t = th();
  if (worst >= (t.MISTAKE ?? 20) || final < 30) return "à éviter";
  if (worst >= (t.INACCURACY ?? 10) || final < 40) return "jouable mais imprécise";
  return "acceptable";
}

async function checkLine() {
  const line = B.line.slice(0, B.cur), key = line.join(" "), gen = ++B.checkGen;
  const meWhite = B.color === "white";
  if (!line.length) { B.check = null; drawCheck(); return null; }
  const c = new Chess(), fens = [c.fen()];
  for (const san of line) { c.move(san); fens.push(c.fen()); }
  B.check = { key, progress: 0, total: fens.length };
  drawCheck();
  const evals = [];
  for (const fen of fens) {
    const e = await evalFen(fen);
    if (gen !== B.checkGen) return null;  // une autre vérification a commencé
    evals.push(e);
    B.check.progress = evals.length;
    drawCheck();
  }
  const rows = line.map((san, k) => {
    const i = k + 1, me = (k % 2 === 0) === meWhite;
    const before = wpOf(evals[i - 1].cp, meWhite), after = wpOf(evals[i].cp, meWhite);
    const loss = Math.max(0, me ? before - after : after - before);  // perte pour le camp qui joue
    return { ply: i, san, me, loss, wp: after, best: uciToSan(fens[i - 1], evals[i - 1].best), src: evals[i].src, depth: evals[i].depth };
  });
  const worst = Math.max(0, ...rows.filter((r) => r.me).map((r) => r.loss));
  const final = wpOf(evals[evals.length - 1].cp, meWhite);
  B.check = { key, rows, worst, final, finalCp: evals[evals.length - 1].cp, verdict: verdictOf(worst, final) };
  drawCheck();
  drawLine();
  return B.check;
}

// ------------------------------------------------------------------ dessin
const pieceSrc = (p) => `vendor/pieces/cburnett/${p.color}${p.type.toUpperCase()}.svg`;

function drawBoard() {
  const c = gameAt(B.cur), flip = B.color === "black";
  const last = B.cur > 0 ? c.history({ verbose: true }).slice(-1)[0] : null;
  const targets = B.sel ? c.moves({ square: B.sel, verbose: true }).map((m) => m.to) : [];
  let html = "";
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const file = flip ? 7 - f : f, rank = flip ? r + 1 : 8 - r;
    const sq = "abcdefgh"[file] + rank, p = c.get(sq), light = (file + rank) % 2 === 0; // a1 (0 + 1) est une case sombre
    const cls = ["sq", light ? "light" : "dark", last && (sq === last.from || sq === last.to) ? "last" : "",
      sq === B.sel ? "sel" : "", targets.includes(sq) ? (p ? "target cap" : "target") : ""].join(" ");
    const coord = (f === 0 ? `<i class="rk">${rank}</i>` : "") + (r === 7 ? `<i class="fl">${"abcdefgh"[file]}</i>` : "");
    html += `<div class="${cls}" data-sq="${sq}">${coord}${p ? `<img class="pc" src="${pieceSrc(p)}" alt="" draggable="false">` : ""}</div>`;
  }
  q("#bboard").innerHTML = html;
}

function drawLine() {
  const chk = B.check && B.check.rows && B.check.key === B.line.slice(0, B.cur).join(" ") ? B.check.rows : null;
  const t = th();
  let html = "";
  B.line.forEach((san, k) => {
    const r = chk && chk[k];
    const sev = r && r.me ? (r.loss >= (t.BLUNDER ?? 30) ? "b30" : r.loss >= (t.MISTAKE ?? 20) ? "b20" : r.loss >= (t.INACCURACY ?? 10) ? "b10" : "") : "";
    html += `<a class="mv ${sev} ${k + 1 === B.cur ? "cur" : ""} ${k >= B.cur ? "future" : ""}" data-ply="${k + 1}">${esc(moveNo(k, san, k === 0))}</a> `;
  });
  q("#bline").innerHTML = html || `<span class="muted">Joue un coup sur l'échiquier (clic sur la pièce puis sur la case, ou glisser), ou clique sur un coup de l'explorateur.</span>`;
}

async function drawPosInfo() {
  const gen = ++B.posGen, fen = gameAt(B.cur).fen(), meWhite = B.color === "white";
  q("#bpos").innerHTML = `<span class="muted">évaluation…</span>`;
  const e = await evalFen(fen, () => gen !== B.posGen);
  if (!e || gen !== B.posGen) return;
  const myCp = (meWhite ? 1 : -1) * e.cp / 100, best = uciToSan(fen, e.best);
  q("#bpos").innerHTML = `Éval pour toi <b>${signed(myCp, 1)}</b> · % de gain ${fmt(wpOf(e.cp, meWhite))}` +
    (best ? ` · meilleur coup <a class="play" data-san="${esc(best)}"><b>${esc(best)}</b></a>` : "") +
    ` <span class="muted">(${esc(e.src)}${e.depth ? `, prof. ${e.depth}` : ""})</span>`;
}

async function drawExplorer() {
  const c = gameAt(B.cur), fen = c.fen(), meToMove = (c.turn() === "w") === (B.color === "white");
  const prefix = B.line.slice(0, B.cur), repNode = nodeAt(prefix), repMoves = repNode ? Object.keys(repNode.m) : [];
  const mark = (san, share) => {
    if (repMoves.includes(san)) return `<span class="inrep" title="dans ton répertoire">★</span>`;
    if (!meToMove && repNode && repMoves.length && share >= 10) return `<span class="hole" title="réponse adverse fréquente que ton répertoire ne prépare pas">non préparé</span>`;
    return "";
  };
  const mine = myGamesHere();
  let mg = `<h4>Tes parties avec les ${B.color === "white" ? "Blancs" : "Noirs"} — ${mine.total} dans cette position</h4>`;
  mg += mine.moves.length ? `<table class="expl"><tr><th class="left">Coup</th><th>Parties</th><th>Ton score</th><th></th></tr>` +
    mine.moves.slice(0, 8).map(([s, e]) => `<tr class="click play" data-san="${esc(s)}"><td class="left"><b>${esc(s)}</b></td><td>${e.n}</td><td>${fmt(100 * e.score / e.n)} %</td><td>${mark(s, 100 * e.n / mine.total)}</td></tr>`).join("") + "</table>"
    : `<p class="muted">Aucune de tes parties analysées ne passe par ici (comparaison sur les 15 premiers coups, ordre exact).</p>`;
  q("#bmine").innerHTML = mg;

  q("#bmasters").innerHTML = `<h4>Maîtres</h4><p class="muted">chargement…</p>`;
  const d = await masters(fen);
  if (fenKey(gameAt(B.cur).fen()) !== fenKey(fen)) return;  // la position a changé entre-temps
  if (!d) { q("#bmasters").innerHTML = `<h4>Maîtres</h4><p class="muted">Explorateur lichess injoignable.</p>`; return; }
  const total = d.white + d.draws + d.black;
  const myScore = (m) => { const n = m.white + m.draws + m.black; return 100 * ((B.color === "white" ? m.white : m.black) + m.draws / 2) / n; };
  q("#bmasters").innerHTML = `<h4>Maîtres — ${total.toLocaleString("fr-CH")} parties</h4>` + (d.moves.length
    ? `<table class="expl"><tr><th class="left">Coup</th><th>Parties</th><th>Fréq.</th><th title="score de ton camp dans les parties de maîtres">Score ${B.color === "white" ? "Blancs" : "Noirs"}</th><th></th></tr>` +
      d.moves.map((m) => {
        const n = m.white + m.draws + m.black, share = 100 * n / total;
        return `<tr class="click play" data-san="${esc(m.san)}"><td class="left"><b>${esc(m.san)}</b></td><td>${n.toLocaleString("fr-CH")}</td><td>${fmt(share)} %</td><td>${fmt(myScore(m))} %</td><td>${mark(m.san, share)}</td></tr>`;
      }).join("") + "</table>"
    : `<p class="muted">Position absente des parties de maîtres : tu es hors théorie.</p>`);
}

function drawCheck() {
  const t = th(), ch = B.check, el = q("#bcheck");
  if (!ch) { el.innerHTML = `<p class="muted">Joue une ligne puis clique sur « Vérifier avec l'ordi ».</p>`; return; }
  if (!ch.rows) { el.innerHTML = `<p class="muted">Analyse de la position ${ch.progress + 1}/${ch.total}…</p>`; return; }
  const meWhite = B.color === "white";
  let html = `<p class="bigverdict">${verdictBadge(ch.verdict)} — position finale : éval pour toi <b>${signed((meWhite ? 1 : -1) * ch.finalCp / 100, 1)}</b>,
    ${fmt(ch.final)} % de gain · pire coup à toi : −${fmt(ch.worst, 1)} pts</p>`;
  html += `<table class="expl"><tr><th class="left">Coup</th><th>Qui</th><th>Perte</th><th>% de gain après</th><th class="left">Meilleur</th></tr>`;
  for (const r of ch.rows) {
    const bad = r.loss >= (t.MISTAKE ?? 20) ? "neg" : r.loss >= (t.INACCURACY ?? 10) ? "warn" : "";
    html += `<tr class="click" data-ply="${r.ply}"><td class="left">${esc(moveNo(r.ply - 1, r.san, true))}</td><td>${r.me ? "toi" : "adv."}</td>
      <td class="${r.me ? bad : ""}">${r.loss >= 1 ? "−" + fmt(r.loss, 1) : "0"}${!r.me && r.loss >= (t.INACCURACY ?? 10) ? ` <span class="muted">cadeau ?</span>` : ""}</td>
      <td>${fmt(r.wp)} %</td><td class="left">${r.loss >= (t.INACCURACY ?? 10) && r.best && r.best !== r.san ? esc(r.best) : ""}</td></tr>`;
  }
  html += `</table><p class="muted small">Acceptable : aucun de tes coups ne perd ≥ ${t.INACCURACY ?? 10} pts de % de gain et la position finale est ≥ 40 % pour toi (≈ −0,4).
    Jouable mais imprécise : un coup perd ${t.INACCURACY ?? 10}–${t.MISTAKE ?? 20} pts, ou position finale entre 30 et 40 %. À éviter sinon.
    « cadeau ? » : la ligne compte sur une erreur adverse, ne compte pas trop dessus.</p>`;
  el.innerHTML = html;
}

function drawTree() {
  const root = B.rep[B.color];
  q("#btree").innerHTML = Object.keys(root.m).length ? treeHTML(root, [])
    : `<p class="muted">Ton répertoire ${B.color === "white" ? "Blancs" : "Noirs"} est vide. Joue une ligne puis « Ajouter au répertoire ».</p>`;
}

function refresh() {
  B.sel = null;
  drawBoard(); drawLine(); drawTree(); drawPosInfo(); drawExplorer(); drawDetected(); drawAuto(); drawComment(); drawHoles(); drawQuiz();
  if (B.check && B.check.rows && B.check.key !== B.line.slice(0, B.cur).join(" ")) { B.check = null; }
  drawCheck();
  const p = new URLSearchParams({ couleur: B.color });
  if (B.cur) p.set("ligne", B.line.slice(0, B.cur).join(" "));
  history.replaceState(null, "", "#/construire?" + p.toString());
}

// ------------------------------------------------------------------ interactions
function play(san, fromAuto) {
  const c = gameAt(B.cur);
  let m;
  try { m = c.move(san); } catch (e) { return false; }
  const mine = (B.cur % 2 === 0) === (B.color === "white");
  const answering = !fromAuto && quizState() === "ask";
  if (B.line[B.cur] !== m.san) B.line = [...B.line.slice(0, B.cur), m.san];
  B.cur++;
  if (!fromAuto) B.autoMsg = "";
  if (answering) { Object.assign(B.quiz, { answer: m.san, feedback: null, added: false }); refresh(); gradeQuiz(); return true; }
  refresh();
  if (mine && B.auto.on && B.cur === B.line.length && !B.quiz) setTimeout(autoReply, 250);
  return true;
}

// ------------------------------------------------------------------ réponse adverse automatique
// Coups adverses dans la position : explorateur masters, ou les coups que tes adversaires t'ont joués.
async function opponentMoves(fen, prefix) {
  if (B.auto.src === "mine") {
    const counts = new Map();
    for (const g of myGames()) {
      if (g.color !== B.color || g.moves.length <= prefix.length || !prefix.every((s, i) => g.moves[i] === s)) continue;
      const s = g.moves[prefix.length];
      counts.set(s, (counts.get(s) || 0) + 1);
    }
    return [...counts.entries()].map(([san, n]) => ({ san, n })).sort((a, b) => b.n - a.n);
  }
  const d = await masters(fen);
  return d ? d.moves.map((m) => ({ san: m.san, n: m.white + m.draws + m.black })) : null;
}
const srcName = () => (B.auto.src === "mine" ? "de tes parties" : "de maîtres");

// La réponse la plus fréquente que ton répertoire ne prépare pas encore (≥ 5 % des parties),
// sinon la plus fréquente : en rejouant la ligne, tu couvres les réponses une à une.
async function autoReply() {
  const gen = ++B.autoGen, prefix = B.line.slice(0, B.cur), fen = gameAt(B.cur).fen();
  const cands = await opponentMoves(fen, prefix);
  if (gen !== B.autoGen || B.cur !== B.line.length || B.line.join(" ") !== prefix.join(" ")) return;  // l'utilisateur a bougé
  if (cands === null) { B.autoMsg = "Explorateur masters injoignable : joue la réponse adverse toi-même."; return drawAuto(); }
  const total = cands.reduce((a, c) => a + c.n, 0);
  if (!total) {
    B.autoMsg = `<b>Fin de la théorie</b> : plus aucune partie ${srcName()} dans cette position. Note ce que tu en retiens ci-dessous.`;
    return drawAuto();
  }
  const node = nodeAt(prefix), prepared = node ? Object.keys(node.m) : [];
  const pick = cands.find((c) => !prepared.includes(c.san) && c.n / total >= 0.05) || cands[0];
  const others = cands.filter((c) => c !== pick && !prepared.includes(c.san) && c.n / total >= 0.05);
  B.autoMsg = `Réponse adverse automatique : <b>${esc(moveNo(prefix.length, pick.san, true))}</b> (${fmt(100 * pick.n / total)} % des ${total.toLocaleString("fr-CH")} parties ${srcName()})` +
    (others.length ? ` · autres réponses fréquentes pas encore préparées : ${others.slice(0, 4).map((c) => `<a class="play-alt" data-alt="${esc(c.san)}">${esc(c.san)}</a> ${fmt(100 * c.n / total)} %`).join(", ")}` : "") +
    (total < B.auto.theory && B.auto.src === "masters" ? ` · <b>fin de la théorie</b> (moins de ${B.auto.theory} parties de maîtres)` : "");
  play(pick.san, true);
}

// Joue la ligne principale des maîtres (ton coup de répertoire quand tu en as un) jusqu'à la fin de la théorie.
async function toTheoryEnd() {
  const min = B.auto.theory, gen = ++B.autoGen;
  B.autoMsg = `<span class="muted">Recherche de la fin de la théorie…</span>`; drawAuto();
  let stop = "seuil";
  for (let k = 0; k < 60; k++) {
    if (B.cur >= 2 * B.auto.maxMove) { stop = "coup"; break; }
    const c = gameAt(B.cur), d = await masters(c.fen());
    if (gen !== B.autoGen) return;
    const total = d ? d.white + d.draws + d.black : 0;
    if (!d || total < min || !d.moves.length) break;
    const mine = (B.cur % 2 === 0) === (B.color === "white");
    const node = nodeAt(B.line.slice(0, B.cur));
    const repMove = mine && node ? Object.keys(node.m).find((s) => d.moves.some((m) => m.san === s)) : null;
    const san = repMove || d.moves[0].san;
    B.line = [...B.line.slice(0, B.cur), san];
    B.cur++;
  }
  const d = await masters(gameAt(B.cur).fen()), total = d ? d.white + d.draws + d.black : 0;
  B.autoMsg = `<b>${stop === "coup" ? `Coup ${B.auto.maxMove} atteint` : "Fin de la théorie"}</b> après ${esc(moveNo(B.cur - 1, B.line[B.cur - 1] || "", true))} :
    ${total.toLocaleString("fr-CH")} partie${total > 1 ? "s" : ""} de maîtres dans cette position${stop === "coup" ? "" : ` (seuil ${min})`}.
    Ligne principale des maîtres${Object.keys(B.rep[B.color].m).length ? ", avec tes coups de répertoire quand ils y sont" : ""}. Reviens en arrière (◀) pour changer un coup.`;
  refresh();
}

// Au début d'une ligne avec les Noirs, c'est à l'adversaire : le site joue son premier coup.
function autoIfOpponentToMove() {
  const mine = (B.cur % 2 === 0) === (B.color === "white");
  if (B.auto.on && !mine && B.cur === B.line.length) setTimeout(autoReply, 250);
}

function drawAuto() { const el = q("#bauto"); if (el) el.innerHTML = B.autoMsg; }

function tryMove(from, to) {
  const moves = gameAt(B.cur).moves({ square: from, verbose: true }).filter((m) => m.to === to);
  if (!moves.length) return false;
  const m = moves.find((x) => !x.promotion || x.promotion === "q");  // promotion : dame
  return play(m.san);
}

const squareAt = (e) => { const el = document.elementFromPoint(e.clientX, e.clientY); return el && el.closest("[data-sq]") ? el.closest("[data-sq]").dataset.sq : null; };

function bindBoard() {
  const board = q("#bboard");
  board.onpointerdown = (e) => {
    const sq = squareAt(e);
    if (!sq) return;
    e.preventDefault();
    if (B.sel && B.sel !== sq && tryMove(B.sel, sq)) return;
    const c = gameAt(B.cur), p = c.get(sq);
    B.sel = p && p.color === c.turn() ? sq : null;
    B.dragFrom = B.sel;
    drawBoard();
  };
  board.onpointerup = (e) => {
    const from = B.dragFrom, sq = squareAt(e);
    B.dragFrom = null;
    if (from && sq && sq !== from) tryMove(from, sq);
  };
}

function goTo(n) { B.cur = Math.max(0, Math.min(B.line.length, n)); refresh(); }

function onKey(e) {
  if (!location.hash.startsWith("#/construire") || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if (e.key === "ArrowLeft") goTo(B.cur - 1);
  if (e.key === "ArrowRight") goTo(B.cur + 1);
}

// Délégation des clics (les panneaux sont redessinés souvent).
function onClick(e) {
  const el = e.target.closest("[data-san],[data-ply],[data-path],[data-del],[data-go]");
  if (!el || !q("#builder") || !q("#builder").contains(el)) return;
  if (el.dataset.del !== undefined) return removeBranch(el.dataset.del);
  if (el.dataset.san !== undefined) return play(el.dataset.san);
  if (el.dataset.ply !== undefined) return goTo(+el.dataset.ply);
  if (el.dataset.path !== undefined) { B.line = el.dataset.path.split(" "); B.cur = B.line.length; return refresh(); }
  if (el.dataset.go) return goTo({ first: 0, prev: B.cur - 1, next: B.cur + 1, last: B.line.length }[el.dataset.go]);
}

// ------------------------------------------------------------------ vue
async function view(params) {
  if (!B.loaded) {
    let base = null;
    if (!PLAYER) try { const r = await fetch("data/repertoire.json", { cache: "no-cache" }); if (r.ok) base = await r.json(); } catch (e) { /* facultatif */ }
    loadRep(base);
    await loadPlayed();
    const d = new Date(); d.setMonth(d.getMonth() - 6);
    B.detect.since = d.toISOString().slice(0, 7);
    const d12 = new Date(); d12.setMonth(d12.getMonth() - 12);
    B.holes.since = d12.toISOString().slice(0, 7);
    document.addEventListener("click", onQuizClick);
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick);
    B.loaded = true;
  }
  if (params.get("couleur") === "black" || params.get("couleur") === "white") B.color = params.get("couleur");
  if (params.has("ligne")) {
    const c = new Chess(), line = [];
    for (const san of params.get("ligne").split(/\s+/).filter(Boolean)) { try { line.push(c.move(san).san); } catch (e) { break; } }
    if (line.join(" ") !== B.line.slice(0, B.cur).join(" ")) { B.line = line; B.cur = line.length; B.check = null; }
  }

  q("#view").innerHTML = `<div id="builder" class="game">
    <div>
      <div class="card board-wrap">
        <div class="filters" style="margin-bottom:8px">
          <label>Répertoire <select id="bcolor"><option value="white">Blancs</option><option value="black" ${B.color === "black" ? "selected" : ""}>Noirs</option></select></label>
          <button id="bnew" title="revenir à la position initiale">Nouvelle ligne</button>
        </div>
        <div class="autobar">
          <label title="Après chacun de tes coups, le site joue une réponse adverse fréquente (d'abord celles que ton répertoire ne prépare pas encore)">
            <input type="checkbox" id="bauto-on" ${B.auto.on ? "checked" : ""}> Réponse adverse auto</label>
          <select id="bauto-src"><option value="masters">des maîtres</option><option value="mine" ${B.auto.src === "mine" ? "selected" : ""}>de tes adversaires</option></select>
        </div>
        <div class="autobar">
          <button id="btheory" title="Jouer la ligne principale des maîtres (avec tes coups de répertoire) jusqu'à la fin de la théorie">⏩ Fin de la théorie</button>
          <label title="La théorie s'arrête quand la position compte moins de parties de maîtres que ce seuil">sous <select id="btheory-min">${[5, 20, 50, 100, 500].map((k) => `<option ${k === B.auto.theory ? "selected" : ""}>${k}</option>`).join("")}</select> parties</label>
          <label title="Ou au plus tard à ce coup">ou au coup <select id="btheory-max">${[6, 8, 10, 12, 15, 20, 30].map((k) => `<option ${k === B.auto.maxMove ? "selected" : ""}>${k}</option>`).join("")}</select></label>
        </div>
        <div id="bboard" class="iboard"></div>
        <div class="navbtns"><button data-go="first">⏮</button><button data-go="prev">◀</button><button data-go="next">▶</button><button data-go="last">⏭</button></div>
        <div class="posinfo" id="bpos"></div>
        <div class="posinfo" id="bauto"></div>
        <div class="quiz" id="bquiz" hidden></div>
      </div>
      <div class="card"><div id="bline" class="bline"></div>
        <div class="actions"><button id="badd" class="primary">Ajouter au répertoire</button> <button id="bcheckbtn">Vérifier avec l'ordi</button></div></div>
      <div class="card" id="bcomment"></div>
    </div>
    <div>
      <div class="card"><h3 style="margin-top:0">Trous dans ton répertoire — <span id="bholecolor"></span></h3>
        <div class="filters">
          <label>Depuis <input id="hsince" type="month" value="${esc(B.holes.since || "")}"></label>
          <label>Au moins <input id="hmin" type="number" min="1" max="100" value="${B.holes.min}" style="width:4em"> parties</label>
        </div>
        <p class="muted small">Positions de tes parties (cadence et « classées » : filtres du haut) où c'est à toi de jouer et où ton répertoire ne prévoit rien,
          en suivant tes parties tant qu'elles restent dans ton répertoire (transpositions comprises). Les plus fréquentes d'abord.
          « Questionne-moi » te les pose une à une sur l'échiquier ; clique une ligne pour une question précise.</p>
        <div id="bholes"></div>
      </div>
      <div class="card"><h3 style="margin-top:0">L'ordi juge la ligne</h3><div id="bcheck"></div></div>
      <div class="grid2">
        <div class="card" id="bmasters"></div>
        <div class="card" id="bmine"></div>
      </div>
      <div class="card"><h3 style="margin-top:0">Mon répertoire — <span id="btreecolor"></span></h3>
        <p class="muted small">Clique sur un coup pour charger la ligne. ★ dans l'explorateur = coup déjà dans ton répertoire ; « non préparé » = réponse adverse fréquente (≥ 10 %) sans suite dans ton répertoire.
          Pour préparer une ligne d'une de tes parties : ouvre la partie, va au coup voulu et clique « Préparer cette ligne ».</p>
        <div id="btree" class="tree"></div>
        <div class="actions"><button id="bexport">Exporter (JSON)</button> <button id="bpgn">Exporter en PGN</button>
          <label class="button">Importer<input id="bimport" type="file" accept=".json" hidden></label></div>
        <p class="muted small">Le répertoire est gardé dans ce navigateur seulement. Pour ne pas le perdre et le retrouver partout :
          « Exporter (JSON) », place le fichier dans <code>site/data/repertoire.json</code> du dépôt, puis commit et push.</p>
      </div>
      <div class="card"><h3 style="margin-top:0">Ce que tu joues vraiment — <span id="bdetcolor"></span></h3>
        <div class="filters">
          <label>Depuis <input id="ddsince" type="month" value="${esc(B.detect.since || "")}"></label>
          <label>Au moins <input id="ddmin" type="number" min="1" max="200" value="${B.detect.min}" style="width:4em"> parties</label>
          <label>Tes coups ≥ <input id="ddshare" type="number" min="1" max="100" value="${B.detect.share}" style="width:4em"> %</label>
        </div>
        <p class="muted small">Lignes tirées de tes parties (cadence et « classées » : filtres du haut). À ton tour : tes coups joués dans au moins ce pourcentage des parties ;
          au tour adverse : toutes les réponses vues au moins ce nombre de fois. ★ = déjà dans ton répertoire, « ≠ répertoire » = ton répertoire prévoit autre chose.</p>
        <div id="bdetect"></div>
        <div class="actions"><button id="ddmerge" class="primary">Ajouter à mon répertoire</button> <button id="ddreplace">Remplacer mon répertoire</button></div>
      </div>
    </div>
  </div>`;

  const colorName = () => (B.color === "white" ? "Blancs" : "Noirs");
  q("#bcolor").onchange = (e) => {
    B.color = e.target.value; B.check = null; B.line = []; B.cur = 0; B.autoMsg = "";
    B.quiz = null; B.quizSkip.clear();
    q("#btreecolor").textContent = q("#bdetcolor").textContent = q("#bholecolor").textContent = colorName(); refresh(); autoIfOpponentToMove();
  };
  q("#btreecolor").textContent = q("#bdetcolor").textContent = q("#bholecolor").textContent = colorName();
  q("#hsince").onchange = (e) => { B.holes.since = e.target.value || null; drawHoles(); drawQuiz(); };
  q("#hmin").onchange = (e) => { B.holes.min = Math.max(1, +e.target.value || 3); drawHoles(); drawQuiz(); };
  q("#bholes").onclick = (e) => { const r = e.target.closest("[data-hole]"); if (r) startQuiz(findHoles().list[+r.dataset.hole]); };
  q("#ddsince").onchange = (e) => { B.detect.since = e.target.value || null; drawDetected(); };
  q("#ddmin").onchange = (e) => { B.detect.min = Math.max(1, +e.target.value || 5); drawDetected(); };
  q("#ddshare").onchange = (e) => { B.detect.share = Math.min(100, Math.max(1, +e.target.value || 20)); drawDetected(); };
  q("#ddmerge").onclick = () => { mergeTree(B.rep[B.color], stripStats(B.detected)); saveRep(); refresh(); };
  q("#ddreplace").onclick = () => {
    if (!confirm(`Remplacer tout ton répertoire ${colorName()} par ce que tu joues vraiment ? (pense à l'exporter avant)`)) return;
    B.rep[B.color] = stripStats(B.detected); saveRep(); refresh();
  };
  q("#bnew").onclick = () => { B.line = []; B.cur = 0; B.check = null; B.autoMsg = ""; B.quiz = null; refresh(); autoIfOpponentToMove(); };
  q("#badd").onclick = addLine;
  q("#bcheckbtn").onclick = checkLine;
  q("#bauto-on").onchange = (e) => { B.auto.on = e.target.checked; saveAuto(); autoIfOpponentToMove(); };
  q("#bauto-src").onchange = (e) => { B.auto.src = e.target.value; saveAuto(); };
  q("#btheory").onclick = toTheoryEnd;
  q("#btheory-min").onchange = (e) => { B.auto.theory = +e.target.value; saveAuto(); };
  q("#btheory-max").onchange = (e) => { B.auto.maxMove = +e.target.value; saveAuto(); };
  q("#bauto").onclick = (e) => { const a = e.target.closest("[data-alt]"); if (a) { goTo(B.cur - 1); B.autoMsg = ""; play(a.dataset.alt, true); } };
  q("#bexport").onclick = () => download("repertoire.json", JSON.stringify(B.rep, null, 1), "application/json");
  q("#bpgn").onclick = () => {
    const parts = [];
    for (const color of ["white", "black"]) {
      const moves = pgnMoves(B.rep[color], 0, false);
      if (moves) parts.push(`[Event "Répertoire ${color === "white" ? "Blancs" : "Noirs"}"]\n[Result "*"]\n\n${moves} *\n`);
    }
    download("repertoire.pgn", parts.join("\n"), "application/x-chess-pgn");
  };
  q("#bimport").onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { const rep = JSON.parse(await f.text()); if (rep.white && rep.black) { B.rep = rep; saveRep(); refresh(); } } catch (err) { alert("Fichier invalide."); }
  };
  bindBoard();
  refresh();
  if (!B.line.length) autoIfOpponentToMove();
  if (B.cur) checkLine();
}

window.Builder = { view };
export { evalFen, wpOf, fenKey };  // utilisés par trainer.js
window.dispatchEvent(new Event("builder-ready"));
