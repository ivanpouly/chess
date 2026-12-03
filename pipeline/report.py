"""
Transforme (partie brute + analyse moteur) en :
  - un résumé (une ligne de games.json, utilisé pour les tableaux et les stats) ;
  - un détail (games/<id>.json, utilisé par la vue d'une partie).

Toutes les évaluations sont converties en win% du point de vue de MON camp.
"""
import io
import math

import chess
import chess.pgn

from pipeline import story as story_mod
from pipeline.openings import family_of

DRAW_CODES = {"agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient"}


# --- Outils ------------------------------------------------------------------

def win_pct(cp_white, me_white):
    """Probabilité de gain (0–100) pour moi, formule de lichess."""
    cp = cp_white if me_white else -cp_white
    return 50 + 50 * (2 / (1 + math.exp(-0.00368208 * cp)) - 1)


def move_accuracy(loss):
    """Précision d'un coup (0–100) à partir de la perte de win%, formule de lichess."""
    return max(0.0, min(100.0, 103.1668 * math.exp(-0.04354 * loss) - 3.1669))


def parse_time_control(tc):
    """« 180+2 » -> (180, 2) ; « 600 » -> (600, 0) ; parties « daily » -> (None, None)."""
    if "/" in tc:
        return None, None
    base, _, inc = tc.partition("+")
    return float(base), float(inc or 0)


def move_label(ply, san):
    """ply 1 -> « 1.e4 », ply 2 -> « 1...e5 »."""
    number = (ply + 1) // 2
    return f"{number}.{san}" if ply % 2 == 1 else f"{number}...{san}"


def pieces_left(board):
    """Nombre de pièces hors rois et pions."""
    return sum(1 for p in board.piece_map().values() if p.piece_type not in (chess.KING, chess.PAWN))


def signal(delta, threshold):
    if delta is None:
        return None
    return 1 if delta >= threshold else (-1 if delta <= -threshold else 0)


def mean(values):
    values = [v for v in values if v is not None]
    return sum(values) / len(values) if values else None


def structure(me_white, first_san):
    if me_white:
        return {"e4": "1.e4", "d4": "1.d4"}.get(first_san, "1.c4 / 1.Nf3 / autres")
    if first_san == "e4":
        return "contre 1.e4"
    if first_san in ("d4", "c4"):
        return "contre 1.d4 / 1.c4"
    return "contre autres"


def time_bucket_clock(pct):
    if pct > 50:
        return ">50%"
    if pct > 20:
        return "20–50%"
    if pct > 10:
        return "10–20%"
    return "<10%"


def time_bucket_spent(seconds):
    if seconds < 1:
        return "<1 s"
    if seconds < 5:
        return "1–5 s"
    if seconds < 15:
        return "5–15 s"
    return ">15 s"


# --- Misclicks -----------------------------------------------------------------

def my_plies(raw, analysis, cfg):
    """(mes demi-coups, mon win% après chaque demi-coup)."""
    me_white = raw["white"]["username"].lower() == cfg.USERNAME.lower()
    white_first = " b " not in (raw.get("initial_setup") or " w ")
    wp = [win_pct(cp, me_white) for cp in analysis["cp"]]
    return [i for i in range(1, len(wp)) if ((i % 2 == 1) == white_first) == me_white], wp


def misclick_plies(raw, analysis, cfg):
    """
    Demi-coups où J'AI gaffé (perte ≥ BLUNDER) en passant d'un win% ≥ MISCLICK_MIN_WP
    à ≤ MISCLICK_MAX_WP_AFTER : seuls ceux-là méritent qu'on évalue les coups voisins.
    """
    mine, wp = my_plies(raw, analysis, cfg)
    return [i for i in mine if wp[i - 1] >= cfg.MISCLICK_MIN_WP and wp[i] <= cfg.MISCLICK_MAX_WP_AFTER
            and wp[i - 1] - wp[i] >= cfg.BLUNDER]


def missing_near(raw, analysis, cfg):
    """Demi-coups candidats au misclick dont les coups voisins n'ont pas encore été évalués."""
    near = analysis.get("near", {})
    return [i for i in misclick_plies(raw, analysis, cfg) if str(i) not in near]


def difficulty_plies(raw, analysis, cfg):
    """Mes demi-coups dont on mesure la difficulté : après l'ouverture immédiate, gaffe possible."""
    mine, wp = my_plies(raw, analysis, cfg)
    return [i for i in mine if i >= cfg.DIFFICULTY_FROM_PLY and wp[i - 1] >= cfg.DIFFICULTY_MIN_WP]


def missing_difficulty(raw, analysis, cfg):
    diff = analysis.get("diff", {})
    return [i for i in difficulty_plies(raw, analysis, cfg) if str(i) not in diff]


def position_difficulty(entry, board, last_capture, me_white, cfg):
    """
    entry = [cp1, cp2, uci1] (voir analyze.difficulty), board = la position avant mon coup,
    last_capture = case où l'adversaire vient de prendre (ou None).
    Position DURE : un seul coup tient (le 2e meilleur perd ≥ HARD_GAP points) et ce coup n'est
    ni une parade d'échec ni une reprise sur la case de la prise adverse (ceux-là se trouvent seuls).
    Renvoie (dure ?, écart en points entre le meilleur et le 2e coup), ou (None, None) s'il
    n'y avait qu'un coup légal (pas de choix, donc ni dure ni simple).
    """
    cp1, cp2, best = entry[:3]
    if cp2 is None:
        return None, None
    gap = max(0.0, win_pct(cp1, me_white) - win_pct(cp2, me_white))
    move = chess.Move.from_uci(best)
    obvious = board.is_check() or (last_capture is not None and move.to_square == last_capture
                                   and board.is_capture(move))
    return gap >= cfg.HARD_GAP and not obvious, round(gap, 1)


def think_bucket(ratio, cfg):
    """Temps passé rapporté à mon temps habituel dans la partie."""
    if ratio < 0.5:
        return "rapide"
    if ratio < cfg.LONG_THINK:
        return "normal"
    if ratio < 2 * cfg.LONG_THINK:
        return "long"
    return "très long"


def median(values):
    v = sorted(values)
    if not v:
        return None
    return v[len(v) // 2] if len(v) % 2 else (v[len(v) // 2 - 1] + v[len(v) // 2]) / 2


def intended_move(board, candidates, wp_before, me_white, cfg):
    """Le coup voisin qui perd le moins, s'il perd < MISCLICK_ALT_MAX_LOSS, sinon None."""
    best = None
    for uci, cp in candidates:
        loss = max(0.0, wp_before - win_pct(cp, me_white))
        if loss < cfg.MISCLICK_ALT_MAX_LOSS and (best is None or loss < best["loss"]):
            move = chess.Move.from_uci(uci)
            best = {"san": board.san(move), "uci": uci, "loss": round(loss, 1)}
    return best


# --- Construction du rapport d'une partie -------------------------------------

def build(raw, analysis, book, cfg, gid, masters_exit=None):
    """
    masters_exit : résultat de Masters.exit_ply (sortie de la théorie des maîtres),
    ou None si inconnu, auquel cas la sortie est calculée sur les lignes nommées.
    """
    me = cfg.USERNAME.lower()
    me_white = raw["white"]["username"].lower() == me
    mine, opp = (raw["white"], raw["black"]) if me_white else (raw["black"], raw["white"])

    if mine["result"] == "win":
        result, score, reason = "W", 1.0, opp["result"]
    elif mine["result"] in DRAW_CODES:
        result, score, reason = "D", 0.5, mine["result"]
    else:
        result, score, reason = "L", 0.0, mine["result"]

    base, inc = parse_time_control(raw.get("time_control", ""))
    game = chess.pgn.read_game(io.StringIO(raw["pgn"]))
    board = game.board()
    cps, best = analysis["cp"], analysis["best"]
    wp = [win_pct(cp, me_white) for cp in cps]   # wp[i] = mon win% après i demi-coups

    near = analysis.get("near", {})
    diff = analysis.get("diff", {})
    candidates = set(misclick_plies(raw, analysis, cfg))
    exit_ply = masters_exit["ply"] if masters_exit else None
    exit_source = "maîtres" if masters_exit else "lignes"

    plies = []
    last_clock = {chess.WHITE: base, chess.BLACK: base}
    named = None            # (eco, nom) de la position nommée la plus profonde
    book_exit = None
    endgame_ply = None
    last_capture = None     # case de la dernière prise (pour reconnaître une reprise)

    for i, node in enumerate(game.mainline(), start=1):
        mover = board.turn
        is_me = (mover == chess.WHITE) == me_white
        best_san = board.san(chess.Move.from_uci(best[i - 1])) if best[i - 1] else None
        san = board.san(node.move)
        intended = None
        if i in candidates and str(i) in near:
            intended = intended_move(board, near[str(i)], wp[i - 1], me_white, cfg)
        hard = gap = None
        if is_me and str(i) in diff:
            hard, gap = position_difficulty(diff[str(i)], board, last_capture, me_white, cfg)
        last_capture = node.move.to_square if board.is_capture(node.move) else None
        board.push(node.move)

        # perte de win% pour le camp qui vient de jouer
        before = wp[i - 1] if is_me else 100 - wp[i - 1]
        after = wp[i] if is_me else 100 - wp[i]
        loss = max(0.0, before - after)

        # horloge : temps restant après le coup et temps passé sur le coup
        clock = node.clock()
        spent = clock_before = None
        if clock is not None and base:
            clock_before = last_clock[mover]
            spent = max(0.0, clock_before - clock + inc)
            last_clock[mover] = clock

        # théorie
        in_book = book.contains(board)
        if in_book and book.name(board):
            named = book.name(board)
        left = (i == exit_ply) if masters_exit else not in_book
        if left and book_exit is None:
            book_exit = {"ply": i, "move": move_label(i, san), "me": is_me, "loss": round(loss, 1),
                         "best": best_san, "source": exit_source, "wp": round(wp[i], 1)}
            if masters_exit:
                book_exit["masters_games"] = masters_exit["games"]

        if endgame_ply is None and pieces_left(board) <= cfg.ENDGAME_PIECES:
            endgame_ply = i

        plies.append({
            "san": san, "uci": node.move.uci(), "fen": board.fen(), "me": is_me,
            "cp": cps[i], "wp": round(wp[i], 1), "loss": round(loss, 1), "best": best_san,
            "label": move_label(i, san),
            "clock": clock, "spent": None if spent is None else round(spent, 1),
            "clock_pct_before": None if clock_before is None else 100 * clock_before / base,
            "intended": intended,
            "hard": hard, "gap": gap,
        })

    n = len(plies)

    # --- Ouverture : nom, famille, structure ---
    if named:
        eco, name = named
    else:  # repli sur la classification chess.com
        eco = ""
        url = raw.get("eco", "")
        name = url.rstrip("/").split("/")[-1].replace("-", " ") if url else "Inconnue"
    family = family_of(name)
    first_san = plies[0]["san"] if plies else ""
    struct = structure(me_white, first_san)

    # --- Phases : variation de mon win% pendant chaque phase ---
    open_end = min(cfg.OPENING_END_PLY, n)
    end_start = endgame_ply if endgame_ply is not None else n
    mid = (open_end, max(open_end, end_start))

    def phase(start, end):
        if end <= start:
            return None
        my_moves = [p for p in plies[start:end] if p["me"]]
        return {
            "start": start, "end": end,
            "wp_start": round(wp[start], 1), "wp_end": round(wp[end], 1),
            "delta": round(wp[end] - wp[start], 1),
            "signal": signal(wp[end] - wp[start], cfg.SIGNAL_THRESHOLD),
            "accuracy": round(mean([move_accuracy(p["loss"]) for p in my_moves]) or 0, 1),
            "my_avg_spent": mean([p["spent"] for p in my_moves]),
            "opp_avg_spent": mean([p["spent"] for p in plies[start:end] if not p["me"]]),
        }

    phases = {"opening": phase(0, open_end), "middlegame": phase(*mid),
              "endgame": phase(end_start, n) if endgame_ply is not None else None}

    # --- Erreurs ---
    def error_entry(i, p):
        return {"ply": i, "move": p["label"], "best": p["best"], "loss": p["loss"],
                "wp_before": round(wp[i - 1] if p["me"] else 100 - wp[i - 1], 1),
                "wp_after": round(wp[i] if p["me"] else 100 - wp[i], 1),
                "spent": p["spent"],
                "clock_pct": None if p["clock_pct_before"] is None else round(p["clock_pct_before"], 1)}

    opening_errors = [error_entry(i, p) for i, p in enumerate(plies[:open_end], start=1)
                      if p["me"] and p["loss"] >= cfg.INACCURACY]

    blunders = []
    for i, p in enumerate(plies, start=1):
        if p["me"] and p["loss"] >= cfg.BLUNDER:
            entry = error_entry(i, p)
            entry["intended"] = p["intended"]
            entry["kind"] = blunder_kind(entry, cfg)
            entry["hard"], entry["gap"] = p["hard"], p["gap"]
            # position avant la gaffe et coup précédent : exercices de l'onglet Entraînement
            entry["fen"] = plies[i - 2]["fen"] if i >= 2 else game.board().fen()
            entry["prev"] = plies[i - 2]["uci"] if i >= 2 else None
            blunders.append(entry)
    opp_blunders = [error_entry(i, p) for i, p in enumerate(plies, start=1)
                    if not p["me"] and p["loss"] >= cfg.BLUNDER]

    # --- Temps ---
    time_stats = None
    if base:
        my_clocks = [p["clock"] for p in plies if p["me"] and p["clock"] is not None]
        def clock_at(ply_limit, is_me):
            c = [p["clock"] for p in plies[:ply_limit] if p["me"] == is_me and p["clock"] is not None]
            return round(100 * c[-1] / base, 1) if c and len(plies) >= ply_limit else None
        buckets = {"clock": {}, "spent": {}}
        for p in plies:
            if not p["me"] or p["spent"] is None:
                continue
            for kind, key in (("clock", time_bucket_clock(p["clock_pct_before"])),
                              ("spent", time_bucket_spent(p["spent"]))):
                b = buckets[kind].setdefault(key, [0, 0, 0])  # [coups, erreurs ≥ MISTAKE, gaffes]
                b[0] += 1
                b[1] += p["loss"] >= cfg.MISTAKE
                b[2] += p["loss"] >= cfg.BLUNDER
        # Trop réfléchir = gaffer ? Mes coups dont la difficulté est connue, hors zeitnot (le temps
        # n'y est plus un choix) et hors misclicks, rangés par temps passé rapporté à mon temps
        # habituel, séparément en position dure et simple : [coups, erreurs, gaffes].
        calm = [(k, p) for k, p in enumerate(plies, start=1) if p["me"] and p["spent"] is not None
                and p["clock_pct_before"] >= cfg.ZEITNOT_PCT]
        habit = median([p["spent"] for k, p in calm if k >= cfg.DIFFICULTY_FROM_PLY])
        think = {"hard": {}, "easy": {}}
        if habit is not None:
            habit = max(habit, 0.5)
            for _, p in calm:
                if p["hard"] is None or p["intended"]:
                    continue
                p["think"] = round(p["spent"] / habit, 2)
                b = think["hard" if p["hard"] else "easy"].setdefault(think_bucket(p["think"], cfg), [0, 0, 0])
                b[0] += 1
                b[1] += p["loss"] >= cfg.MISTAKE
                b[2] += p["loss"] >= cfg.BLUNDER
        for b in blunders:
            b["think"] = plies[b["ply"] - 1].get("think")
        min_pct = round(100 * min(my_clocks) / base, 1) if my_clocks else None
        time_stats = {
            "base": base, "inc": inc,
            "me_pct_15": clock_at(30, True), "opp_pct_15": clock_at(30, False),
            "me_pct_30": clock_at(60, True), "opp_pct_30": clock_at(60, False),
            "min_pct": min_pct,
            "zeitnot": min_pct is not None and min_pct < cfg.ZEITNOT_PCT,
            "buckets": buckets,
            "habit": None if habit is None else round(habit, 1),
            "think": think,
            "longest": max(([p["spent"], p["label"]] for p in plies if p["me"] and p["spent"] is not None),
                           default=None),
        }

    story = story_mod.build(wp, plies, result, reason, open_end, end_start, endgame_ply is not None, cfg)

    summary = {
        "id": gid, "url": raw["url"], "end_time": raw.get("end_time"),
        "time_class": raw.get("time_class"), "time_control": raw.get("time_control"),
        "rated": raw.get("rated"),
        "color": "white" if me_white else "black",
        "opponent": opp["username"], "my_elo": mine.get("rating"), "opp_elo": opp.get("rating"),
        "result": result, "score": score, "reason": reason,
        "eco": eco, "opening": name, "family": family, "structure": struct,
        "plies": n,
        "moves": [p["san"] for p in plies[:cfg.OPENING_END_PLY]],  # pour « Construire » (tes coups par position)
        "book_exit": book_exit,
        "theory_source": exit_source,
        "phases": phases,
        "opening_errors": opening_errors,
        "blunders": blunders, "opp_blunders": opp_blunders,
        "accuracy": round(mean([move_accuracy(p["loss"]) for p in plies if p["me"]]) or 0, 1),
        "final_wp": round(wp[-1], 1),
        "time": time_stats,
        "depth": analysis.get("depth"),
        "story": {k: story[k] for k in ("type", "headline", "tags")},
    }
    detail = dict(summary, start_fen=game.board().fen(), positions=plies,
                  wp0=round(wp[0], 1), endgame_ply=endgame_ply, opening_end=open_end,
                  story=story)
    return summary, detail


def blunder_kind(entry, cfg):
    """
    Contexte d'une gaffe. Misclick d'abord (critère sur l'échiquier, voir config),
    sinon d'après l'horloge.
    """
    if entry.get("intended"):
        return "misclick"
    if entry["spent"] is None:
        return "inconnu"
    if entry["clock_pct"] is not None and entry["clock_pct"] < cfg.ZEITNOT_PCT:
        return "zeitnot"
    if entry["spent"] < 5:
        return "rapide"
    return "réfléchie"
