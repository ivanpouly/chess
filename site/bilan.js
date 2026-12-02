// « Bilan » : analyse écrite de tes ouvertures, générée à partir de tes parties analysées (filtres du haut).
//   1. Tes ouvertures : lesquelles sont bonnes, lesquelles non (position au coup 15 vs ta moyenne,
//      score vs attendu selon l'Elo), et où ça coince dans les mauvaises.
//   2. Les positions que tu joues bien ou mal : types de positions au coup 15 (dames échangées,
//      roques opposés, pion isolé…) et ce que tu en fais au milieu de jeu.
//   3. Si tu as un répertoire (onglet Construire) : le bilan suit ton répertoire (lignes qui marchent ou
//      non, où tu t'en écartes, réponses adverses qu'il ne prépare pas).
//
// Réutilise les globales de app.js : S, esc, fmt, signed, mean, se, pct, filtered, groupBy, sortedGroups,
// treeStats, treeBadges, pm, lineStr, moveLabel, expectedScore, WP_PLY.
import { Chess } from "./vendor/chess.js";

const REP_KEY = "chess-repertoire-v1" + KEY_SUFFIX;
const MIN_OPENING = 15;   // parties min. pour juger une ouverture
const MIN_LINE = 8;       // parties min. pour juger une ligne
const MIN_FEATURE = 25;   // parties min. pour juger un type de position
const q = (sel) => document.querySelector(sel);
const colorName = (c) => (c === "white" ? "Blancs" : "Noirs");

// ------------------------------------------------------------------ répertoire
async function loadRepertoire() {
  let rep = null;
  try { rep = JSON.parse(localStorage.getItem(REP_KEY) || "null"); } catch (e) { /* ignore */ }
  if (!rep && !PLAYER) {
    try { const r = await fetch("data/repertoire.json", { cache: "no-cache" }); if (r.ok) rep = await r.json(); } catch (e) { /* facultatif */ }
  }
  return rep && rep.white && rep.black ? rep : null;
}
const repSize = (node) => Object.values(node.m).reduce((a, c) => a + 1 + repSize(c), 0);

// Suit une partie dans le répertoire : jusqu'où elle reste dedans, et comment elle en sort.
function follow(rep, g) {
  let node = rep[g.color];
  for (let i = 0; i < g.moves.length; i++) {
    const keys = Object.keys(node.m);
    if (!keys.length) return { status: "fin", ply: i };  // fin de ta préparation
    const san = g.moves[i];
    if (node.m[san]) { node = node.m[san]; continue; }
    const mine = (i % 2 === 0) === (g.color === "white");
    return { status: mine ? "toi" : "adv", ply: i, played: san, expected: keys };
  }
  return { status: "dedans", ply: g.moves.length };
}

// ------------------------------------------------------------------ types de positions au coup 15
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const featureCache = new Map();

function positionFeatures(g) {
  if (featureCache.has(g.id)) return featureCache.get(g.id);
  let out = null;
  if (g.moves && g.moves.length >= WP_PLY()) {
    const c = new Chess();
    try {
      for (const san of g.moves.slice(0, WP_PLY())) c.move(san);
      const me = g.color === "white" ? "w" : "b", op = me === "w" ? "b" : "w";
      const P = { w: [], b: [] };
      c.board().forEach((row, r) => row.forEach((p, f) => { if (p) P[p.color].push({ type: p.type, f, rank: 8 - r }); }));
      const files = (col) => { const a = Array(8).fill(0); P[col].filter((p) => p.type === "p").forEach((p) => a[p.f]++); return a; };
      const fm = files(me), fo = files(op);
      const iqp = (a) => a[3] === 1 && !a[2] && !a[4];
      const king = (col) => P[col].find((p) => p.type === "k");
      const side = (k) => (k.f >= 6 ? "k" : k.f <= 2 ? "q" : "c");
      const km = king(me), ko = king(op);
      const mat = (col) => P[col].reduce((a, p) => a + VAL[p.type], 0);
      const bishops = (col) => P[col].filter((p) => p.type === "b").length;
      const pawnAt = (col, f, rank) => P[col].some((p) => p.type === "p" && p.f === f && p.rank === rank);
      // centre bloqué : un pion blanc et un pion noir face à face sur la colonne d ou e
      const locked = [3, 4].some((f) => [3, 4, 5].some((r) => pawnAt("w", f, r) && pawnAt("b", f, r + 1)));
      const centerPawns = [2, 3, 4, 5].reduce((a, f) => a + fm[f] + fo[f], 0);
      const fianchetto = P[me].some((p) => p.type === "b" && (p.f === 6 || p.f === 1) && p.rank === (me === "w" ? 2 : 7));
      out = {
        queensOff: !P.w.some((p) => p.type === "q") && !P.b.some((p) => p.type === "q"),
        oppositeCastling: side(km) !== "c" && side(ko) !== "c" && side(km) !== side(ko),
        myKingCenter: side(km) === "c",
        oppKingCenter: side(ko) === "c",
        myIqp: iqp(fm), oppIqp: iqp(fo),
        locked, openCenter: centerPawns <= 3,
        moreMaterial: mat(me) - mat(op) >= 1, lessMaterial: mat(me) - mat(op) <= -1,
        myBishopPair: bishops(me) === 2 && bishops(op) < 2, oppBishopPair: bishops(op) === 2 && bishops(me) < 2,
        fianchetto,
      };
    } catch (e) { out = null; }
  }
  featureCache.set(g.id, out);
  return out;
}

const FEATURES = [
  ["queensOff", "Dames échangées"],
  ["oppositeCastling", "Roques opposés"],
  ["myKingCenter", "Ton roi encore au centre"],
  ["oppKingCenter", "Roi adverse encore au centre"],
  ["myIqp", "Tu as le pion isolé en d"],
  ["oppIqp", "L'adversaire a le pion isolé en d"],
  ["locked", "Centre bloqué (pions face à face en d ou e)"],
  ["openCenter", "Centre ouvert (≤ 3 pions sur les colonnes c à f)"],
  ["moreMaterial", "Tu as du matériel en plus"],
  ["lessMaterial", "Tu as du matériel en moins"],
  ["myBishopPair", "Tu as la paire de fous"],
  ["oppBishopPair", "L'adversaire a la paire de fous"],
  ["fianchetto", "Ton fou en fianchetto"],
];

// Ce que tu fais au milieu de jeu, corrigé de la position de départ : un milieu de jeu qui part de 80 %
// a plus à perdre qu'un qui part de 50 %. On compare chaque partie à la moyenne des parties parties du même niveau.
function midResiduals(games) {
  const bucket = (w) => (w < 30 ? 0 : w < 45 ? 1 : w < 55 ? 2 : w < 70 ? 3 : 4);
  const withMid = games.filter((g) => g.phases.middlegame && g.plies >= WP_PLY());
  const byB = [0, 1, 2, 3, 4].map((b) => mean(withMid.filter((g) => bucket(g.phases.middlegame.wp_start) === b).map((g) => g.phases.middlegame.delta)) ?? 0);
  const res = new Map();
  for (const g of withMid) res.set(g.id, g.phases.middlegame.delta - byB[bucket(g.phases.middlegame.wp_start)]);
  return res;
}

function featureStats(games) {
  const resid = midResiduals(games);
  const accAll = mean(games.filter((g) => resid.has(g.id)).map((g) => g.phases.middlegame.accuracy));
  const rows = [];
  for (const [key, label] of FEATURES) {
    const list = games.filter((g) => resid.has(g.id) && positionFeatures(g)?.[key]);
    if (list.length < MIN_FEATURE) continue;
    const r = list.map((g) => resid.get(g.id));
    const m = mean(r), e = se(r);
    const acc = mean(list.map((g) => g.phases.middlegame.accuracy));
    const over = list.filter((g) => expectedScore(g) !== null).map((g) => 100 * (g.score - expectedScore(g)));
    rows.push({ key, label, n: list.length, m, e, sig: e !== null && Math.abs(m) >= 3 && Math.abs(m) >= 2 * e,
      acc, accDiff: acc - accAll, over: mean(over), overSe: se(over), games: list });
  }
  return rows.sort((a, b) => b.m - a.m);
}

// ------------------------------------------------------------------ ouvertures
function classify(st) {
  const posBad = st.wpSig && st.diff < 0, posGood = st.wpSig && st.diff > 0;
  const resBad = st.overSig && st.over.m < 0, resGood = st.overSig && st.over.m > 0;
  if (posBad && resGood) return { k: "piege", t: "position faible mais tu gagnes", cls: "meh" };
  if (posGood && resBad) return { k: "conversion", t: "bonne position, mauvais résultats", cls: "meh" };
  if (posBad || resBad) return { k: "bad", t: posBad && resBad ? "position faible et mauvais résultats" : posBad ? "position faible" : "sous-performe", cls: "bad" };
  if (posGood || resGood) return { k: "good", t: posGood && resGood ? "bonne position et bons résultats" : posGood ? "bonne position" : "surperforme", cls: "ok" };
  return { k: "neutral", t: "dans ta moyenne", cls: "" };
}
const impact = (st) => st.n * Math.max(st.wpSig ? Math.abs(st.diff) : 0, st.overSig ? Math.abs(st.over.m) / 2 : 0);

// Pire (ou meilleure) sous-ligne d'un groupe de parties, au moins MIN_LINE parties.
function keyLine(list, base, sign) {
  let best = null;
  const walk = (games, pre) => {
    if (pre.length >= WP_PLY() || games.length < MIN_LINE) return;
    for (const [san, l] of groupBy(games.filter((g) => g.moves.length > pre.length), (g) => g.moves[pre.length])) {
      if (l.length < MIN_LINE) continue;
      const p = [...pre, san], st = treeStats(l, base);
      // une ligne suivie par toutes les parties du groupe ne dit rien de plus que le groupe
      if (l.length < list.length && st.wpSig && Math.sign(st.diff) === sign && (!best || sign * st.diff * Math.sqrt(st.n) > sign * best.st.diff * Math.sqrt(best.st.n))) best = { line: p, st };
      walk(l, p);
    }
  };
  walk(list, []);
  return best;
}

const arbreLink = (color, line, text) => `<a href="#/arbre?${new URLSearchParams({ couleur: color, ligne: line.join(" ") })}">${text ?? esc(lineStr(line))}</a>`;
// « Après 1.e4 c5 » ou « Au premier coup » quand la ligne est vide
const after = (color, line) => (line.length ? `Après ${arbreLink(color, line)}` : "Au premier coup");
const buildLink = (color, line) => `<a href="#/construire?${new URLSearchParams({ couleur: color, ligne: line.join(" ") })}">Construire</a>`;

function openingSentence(name, st, color) {
  return `<b>${esc(name)}</b> <span class="muted">(${st.n} parties)</span> : au coup ${WP_PLY() / 2}, ${fmt(st.wp.m, 1)} % de gain, soit ${pm(st.diff, st.wp.se)} par rapport à ta moyenne avec les ${colorName(color)} ;
    score ${fmt(st.score)} % pour ${fmt(st.expected)} % attendus (${pm(st.over.m, st.over.se, 0)}).`;
}

function openingsSection(color, games, base, families) {
  const groups = sortedGroups(groupBy(games, (g) => g.family)).filter(([, l]) => l.length >= MIN_OPENING)
    .map(([name, l]) => { const st = treeStats(l, base); return { name, list: l, st, c: classify(st) }; });
  const good = groups.filter((x) => x.c.k === "good").sort((a, b) => impact(b.st) - impact(a.st));
  const bad = groups.filter((x) => x.c.k === "bad").sort((a, b) => impact(b.st) - impact(a.st));
  const mixed = groups.filter((x) => x.c.k === "piege" || x.c.k === "conversion");
  const neutral = groups.filter((x) => x.c.k === "neutral");
  const item = (x, withLine) => {
    let s = `<li><span class="verdict ${x.c.cls}">${esc(x.c.t)}</span> ${openingSentence(x.name, x.st, color)}`;
    if (withLine) {
      const kl = keyLine(x.list, base, withLine);
      if (kl) s += `<br><span class="small">${withLine < 0 ? "Là où ça coince" : "Ton point fort"} : ${arbreLink(color, kl.line)} (${kl.st.n} parties, ${pm(kl.st.diff, kl.st.wp.se)}) · ${buildLink(color, kl.line)}</span>`;
    }
    return s + "</li>";
  };
  let html = `<h3>${families ? "Tes ouvertures" : "Toutes tes ouvertures"}</h3>`;
  html += bad.length ? `<h4 class="neg">À réparer</h4><ul class="bilan">${bad.map((x) => item(x, -1)).join("")}</ul>` : `<p>Aucune ouverture nettement en dessous de ta moyenne.</p>`;
  if (mixed.length) html += `<h4>À surveiller</h4><ul class="bilan">${mixed.map((x) => item(x, x.c.k === "piege" ? -1 : 0)).join("")}</ul>
    <p class="muted small">« Position faible mais tu gagnes » : les adversaires se trompent, mais la ligne finira par te coûter contre plus fort. « Bonne position, mauvais résultats » : l'ouverture va bien, c'est le milieu de jeu qui suit qu'il faut travailler.</p>`;
  html += good.length ? `<h4 class="pos">Tes points forts</h4><ul class="bilan">${good.map((x) => item(x, 1)).join("")}</ul>` : "";
  if (neutral.length) html += `<p class="small muted">Dans ta moyenne : ${neutral.map((x) => `${esc(x.name)} (${x.st.n})`).join(", ")}.</p>`;
  return { html, good, bad };
}

// ------------------------------------------------------------------ répertoire
function repertoireSection(color, games, base, rep) {
  const root = rep[color];
  if (!Object.keys(root.m).length) return { html: `<p class="muted">Pas de répertoire avec les ${colorName(color)} : le bilan porte sur toutes tes ouvertures. ${buildLink(color, [])} pour en créer un.</p>`, has: false };
  const fol = games.map((g) => ({ g, f: follow(rep, g) }));
  const outFirst = fol.filter((x) => x.f.ply === 0 && x.f.status !== "fin");
  const counts = { dedans: 0, fin: 0, toi: 0, adv: 0 };
  fol.forEach((x) => counts[x.f.status]++);
  const n = games.length;

  // lignes du répertoire : chaque nœud avec assez de parties, gardé s'il dit plus que son parent
  const nodes = [];
  const walk = (node, path, list) => {
    for (const [san, child] of Object.entries(node.m)) {
      const p = [...path, san], l = list.filter((g) => g.moves[p.length - 1] === san);
      if (l.length < MIN_LINE) continue;
      nodes.push({ line: p, st: treeStats(l, base), parent: path.join(" ") });
      walk(child, p, l);
    }
  };
  walk(root, [], games);
  const byKey = new Map(nodes.map((x) => [x.line.join(" "), x]));
  const informative = nodes.filter((x) => {
    const c = classify(x.st); if (c.k === "neutral") return false;
    const par = byKey.get(x.parent); if (!par) return true;
    return classify(par.st).k !== c.k || Math.abs(x.st.diff - par.st.diff) >= 4;
  });
  const bad = informative.filter((x) => ["bad", "piege"].includes(classify(x.st).k)).sort((a, b) => impact(b.st) - impact(a.st)).slice(0, 8);
  const good = informative.filter((x) => ["good", "conversion"].includes(classify(x.st).k)).sort((a, b) => impact(b.st) - impact(a.st)).slice(0, 8);

  // tes écarts au répertoire
  const dev = new Map();
  for (const x of fol.filter((x) => x.f.status === "toi")) {
    const k = [...x.g.moves.slice(0, x.f.ply), x.f.played].join(" ");
    const e = dev.get(k) || { line: x.g.moves.slice(0, x.f.ply), played: x.f.played, expected: x.f.expected, n: 0, err: 0 };
    e.n++;
    e.err += x.g.opening_errors.some((er) => er.ply === x.f.ply + 1) ? 1 : 0;
    dev.set(k, e);
  }
  const devs = [...dev.values()].sort((a, b) => b.n - a.n).slice(0, 8);

  // réponses adverses non préparées
  const holes = new Map();
  for (const x of fol.filter((x) => x.f.status === "adv")) {
    const k = [...x.g.moves.slice(0, x.f.ply), x.f.played].join(" ");
    const e = holes.get(k) || { line: x.g.moves.slice(0, x.f.ply), played: x.f.played, expected: x.f.expected, n: 0, games: [] };
    e.n++; e.games.push(x.g);
    holes.set(k, e);
  }
  const hs = [...holes.values()].sort((a, b) => b.n - a.n).slice(0, 8);
  // fin de préparation : là où ta préparation s'arrête et la position qui en sort
  const ends = sortedGroups(groupBy(fol.filter((x) => x.f.status === "fin"), (x) => x.g.moves.slice(0, x.f.ply).join(" ")))
    .filter(([, l]) => l.length >= MIN_LINE).map(([k, l]) => ({ line: k.split(" "), st: treeStats(l.map((x) => x.g), base) }));

  const lineItem = (x) => { const c = classify(x.st); return `<li><span class="verdict ${c.cls}">${esc(c.t)}</span> ${arbreLink(color, x.line)} <span class="muted">(${x.st.n} parties)</span> :
    coup ${WP_PLY() / 2} ${pm(x.st.diff, x.st.wp.se)} vs ta moyenne, score ${fmt(x.st.score)} % pour ${fmt(x.st.expected)} % attendus · ${buildLink(color, x.line)}</li>`; };
  const mv = (line, san) => esc(moveLabel(line.length, san, true));
  let html = `<h3>Ton répertoire avec les ${colorName(color)} <span class="muted small">(${repSize(root)} coups)</span></h3>
    <p>Sur ${n} parties : <b>${fmt(pct(counts.dedans + counts.fin, n))} %</b> suivent ton répertoire jusqu'au bout de ta préparation (ou au coup ${WP_PLY() / 2}),
      <b>${fmt(pct(counts.toi, n))} %</b> en sortent par <b>ton</b> coup, <b>${fmt(pct(counts.adv, n))} %</b> par une réponse adverse que tu n'as pas préparée${outFirst.length ? ` (dont ${outFirst.length} dès le premier coup)` : ""}.</p>`;
  html += bad.length ? `<h4 class="neg">Lignes de ton répertoire qui ne marchent pas</h4><ul class="bilan">${bad.map(lineItem).join("")}</ul>` : `<p>Aucune ligne de ton répertoire nettement en dessous de ta moyenne (au moins ${MIN_LINE} parties).</p>`;
  if (good.length) html += `<h4 class="pos">Lignes qui marchent</h4><ul class="bilan">${good.map(lineItem).join("")}</ul>`;
  if (devs.length) html += `<h4>Où tu t'écartes de ton répertoire</h4><ul class="bilan">${devs.map((d) =>
    `<li>${after(color, d.line)}, tu as joué <b>${mv(d.line, d.played)}</b> au lieu de ${d.expected.map((s) => `<b>${mv(d.line, s)}</b>`).join(" / ")}
      dans <b>${d.n}</b> partie${d.n > 1 ? "s" : ""}${d.err ? ` <span class="neg">(${d.err} fois une erreur selon l'ordi)</span>` : ""} · ${buildLink(color, d.line)}</li>`).join("")}</ul>`;
  if (hs.length) html += `<h4>Réponses adverses que ton répertoire ne prépare pas</h4><ul class="bilan">${hs.map((h) => {
    const st = treeStats(h.games, base);
    return `<li>${after(color, h.line)}, l'adversaire a joué <b>${mv(h.line, h.played)}</b> dans <b>${h.n}</b> partie${h.n > 1 ? "s" : ""}
      (ton répertoire ne prévoit que ${h.expected.map((s) => mv(h.line, s)).join(", ")})${h.n >= 5 ? ` · coup ${WP_PLY() / 2} ${pm(st.diff, st.wp.se)}, score ${fmt(st.score)} %` : ""} · ${buildLink(color, [...h.line, h.played])}</li>`;
  }).join("")}</ul>`;
  if (ends.length) html += `<h4>Les positions où s'arrête ta préparation</h4><ul class="bilan">${ends.slice(0, 6).map((x) => lineItem(x)).join("")}</ul>`;
  return { html, has: true, bad, good, devs, hs, counts, n };
}

// ------------------------------------------------------------------ positions
function positionsSection(games) {
  const rows = featureStats(games);
  if (!rows.length) return { html: `<p class="muted">Pas assez de parties.</p>`, good: [], bad: [] };
  const good = rows.filter((r) => r.sig && r.m > 0), bad = rows.filter((r) => r.sig && r.m < 0).reverse();
  const row = (r) => `<tr><td class="left">${esc(r.label)}</td><td>${r.n}</td><td>${chip(r.m)} <span class="muted">±${fmt(r.e, 1)}</span></td>
    <td>${fmt(r.acc, 1)} <span class="muted">(${signed(r.accDiff, 1)})</span></td><td>${pm(r.over, r.overSe, 0)}</td>
    <td class="left">${r.sig ? `<span class="verdict ${r.m > 0 ? "ok" : "bad"}">${r.m > 0 ? "tu les joues bien" : "tu les joues mal"}</span>` : ""}</td></tr>`;
  let html = `<p class="note">Type de position au coup ${WP_PLY() / 2}, puis ce que tu en fais au <b>milieu de jeu</b> : variation de ton % de gain, corrigée de la position de départ
    (chaque partie est comparée à tes parties qui partent du même niveau), ta précision au milieu de jeu (et l'écart à ta moyenne), et ton score par rapport à l'Elo.
    Au moins ${MIN_FEATURE} parties par type ; signalé si l'écart dépasse 2 erreurs-types et 3 points.</p>`;
  if (good.length || bad.length) {
    html += `<ul class="bilan">` +
      (good.length ? `<li class="pos">Tu joues bien : ${good.map((r) => `<b>${esc(r.label.toLowerCase())}</b> (${signed(r.m, 1)})`).join(", ")}.</li>` : "") +
      (bad.length ? `<li class="neg">Tu joues moins bien : ${bad.map((r) => `<b>${esc(r.label.toLowerCase())}</b> (${signed(r.m, 1)})`).join(", ")}.</li>` : "") + `</ul>`;
  } else html += `<p>Aucun type de position ne se détache nettement : tu joues tous ces milieux de jeu à peu près pareil.</p>`;
  html += `<table><tr><th class="left">Au coup ${WP_PLY() / 2}</th><th>Parties</th><th title="Variation de ton % de gain au milieu de jeu, corrigée de la position de départ">Milieu de jeu (corrigé)</th>
    <th>Précision milieu</th><th>Score vs Elo</th><th></th></tr>${rows.map(row).join("")}</table>`;
  return { html, good, bad };
}

// ------------------------------------------------------------------ vue
async function view() {
  q("#view").innerHTML = `<p>Calcul du bilan…</p>`;
  const rep = await loadRepertoire();
  await new Promise((r) => setTimeout(r, 0));  // laisse s'afficher « Calcul… »
  const games = filtered().filter((g) => g.moves);
  const tc = q("#f-tc").value, since = q("#f-since").value;
  const scope = `${games.length} parties analysées${tc ? `, cadence ${esc(tc)}` : ""}${since ? `, depuis ${esc(since)}` : ", toute la période analysée"}`;

  const parts = {}, summary = [];
  for (const color of ["white", "black"]) {
    const list = games.filter((g) => g.color === color);
    const base = mean(list.filter((g) => g.plies >= WP_PLY() && g.phases.opening).map((g) => g.phases.opening.wp_end)) ?? 50;
    const all = treeStats(list, base);
    const repPart = rep ? repertoireSection(color, list, base, rep) : { has: false, html: "" };
    const op = openingsSection(color, list, base, !repPart.has);
    parts[color] = { list, base, all, repPart, op };
    // points clés pour « En bref »
    const cn = colorName(color);
    if (repPart.has) {
      if (repPart.bad[0]) summary.push(`<span class="neg">▼</span> ${cn} : la ligne ${arbreLink(color, repPart.bad[0].line)} de ton répertoire ne marche pas (${pm(repPart.bad[0].st.diff, null)} au coup ${WP_PLY() / 2}).`);
      if (repPart.hs[0] && repPart.hs[0].n >= 5) summary.push(`<span class="neg">▼</span> ${cn} : ${repPart.hs[0].n} parties avec ${esc(lineStr([...repPart.hs[0].line, repPart.hs[0].played]))}, que ton répertoire ne prépare pas.`);
      if (repPart.devs[0] && repPart.devs[0].n >= 3) summary.push(`<span class="neg">▼</span> ${cn} : tu t'écartes souvent de ton répertoire ${repPart.devs[0].line.length ? `après ${esc(lineStr(repPart.devs[0].line))}` : "dès le premier coup"} (${repPart.devs[0].n} fois).`);
      if (repPart.good[0]) summary.push(`<span class="pos">▲</span> ${cn} : ${arbreLink(color, repPart.good[0].line)} marche bien (${pm(repPart.good[0].st.diff, null)} au coup ${WP_PLY() / 2}).`);
    } else {
      if (op.bad[0]) summary.push(`<span class="neg">▼</span> ${cn} : ${esc(op.bad[0].name)} est ta plus grosse faiblesse (${esc(op.bad[0].c.t)}, ${op.bad[0].st.n} parties).`);
      if (op.good[0]) summary.push(`<span class="pos">▲</span> ${cn} : ${esc(op.good[0].name)} est ton point fort (${esc(op.good[0].c.t)}, ${op.good[0].st.n} parties).`);
    }
  }
  const pos = positionsSection(games);
  if (pos.good[0]) summary.push(`<span class="pos">▲</span> Les positions que tu joues le mieux : ${pos.good.slice(0, 2).map((r) => esc(r.label.toLowerCase())).join(", ")}.`);
  if (pos.bad[0]) summary.push(`<span class="neg">▼</span> Les positions que tu joues le moins bien : ${pos.bad.slice(0, 2).map((r) => esc(r.label.toLowerCase())).join(", ")}.`);

  let html = `<h2 style="margin-top:0">Bilan de tes ouvertures</h2>
    <p class="note">Sur ${scope} (filtres du haut). ${rep ? `Ton répertoire (onglet Construire) est pris en compte : le bilan suit tes lignes.${since ? "" : ` <b>Conseil</b> : règle « Depuis » (en haut) sur la date où tu as adopté ce répertoire, sinon tes anciennes ouvertures comptent comme des écarts.`}` : `Pas de répertoire : le bilan porte sur tes ouvertures telles que tu les joues. Crée un répertoire dans l'onglet Construire et ce bilan s'y adaptera.`}
    Une ouverture est jugée sur deux mesures : ta position au coup ${WP_PLY() / 2} comparée à ta moyenne avec cette couleur (le critère principal) et ton score comparé à l'attendu selon l'Elo.
    Un écart n'est retenu que s'il dépasse 2 erreurs-types ; ± = erreur-type. Ouvertures : au moins ${MIN_OPENING} parties ; lignes : au moins ${MIN_LINE}.</p>
    <div class="card"><h3 style="margin-top:0">En bref</h3>${summary.length ? `<ul class="bilan">${summary.map((s) => `<li>${s}</li>`).join("")}</ul>` : `<p>Rien de net à signaler avec ces filtres.</p>`}</div>`;
  for (const color of ["white", "black"]) {
    const p = parts[color];
    html += `<div class="card"><h2 style="margin-top:0">Avec les ${colorName(color)} — ${p.list.length} parties</h2>
      <p>Au coup ${WP_PLY() / 2}, tu es en moyenne à <b>${fmt(p.base, 1)} %</b> de gain. Tu marques <b>${fmt(p.all.score)} %</b> pour ${fmt(p.all.expected)} % attendus selon l'Elo (${pm(p.all.over.m, p.all.over.se, 0)}).</p>
      ${p.repPart.has ? p.repPart.html + `<details><summary>Toutes tes ouvertures avec les ${colorName(color)}, répertoire ou non</summary>${p.op.html}</details>` : p.repPart.html + p.op.html}
    </div>`;
  }
  html += `<div class="card"><h2 style="margin-top:0">Les positions que tu joues bien… ou pas</h2>${pos.html}</div>`;
  q("#view").innerHTML = html;
}

window.Bilan = { view };
window.dispatchEvent(new Event("bilan-ready"));
