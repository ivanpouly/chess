"""
Le joueur qui gagne est-il celui qui a le plus de temps ? Pendules de toutes les parties
retenues (analysées ou non : les %clk du PGN suffisent), plus le % de gain Stockfish
quand la partie est analysée, pour séparer l'effet du temps de celui de la position.

Format compact (une ligne par partie), vue du joueur suivi :
    [end_time, time_class, rated (0/1), time_control, score, fin au temps (0/1), écart Elo (moi − adv),
     [avance], [% de gain]]
avance : (ma pendule − pendule adverse) en % du temps initial après les coups 10, 20, 30, 40
(null si la partie s'arrête avant), puis à la fin (dernière pendule de chaque camp) ;
% de gain : le mien après les coups 20 et 30 (null si non analysée ou trop courte).
"""
import math
import re

from pipeline.report import DRAW_CODES

CLK = re.compile(r"\[%clk (\d+):(\d+):(\d+(?:\.\d+)?)\]")
MOVES = (10, 20, 30, 40)
EVAL_MOVES = (20, 30)
TIME_ENDS = {"timeout"}  # perte au temps (timevsinsufficient est une nulle)


def win_pct_white(cp):
    return 50 + 50 * (2 / (1 + math.exp(-0.00368208 * cp)) - 1)


def clocks(pgn):
    return [int(h) * 3600 + int(m) * 60 + float(s) for h, m, s in CLK.findall(pgn)]


def build(games, analyses, username, game_id):
    me = username.lower()
    rows = []
    for g in games:
        base = g.get("time_control", "").partition("+")[0]
        if not base.isdigit() or int(base) == 0:
            continue  # partie par correspondance
        base = int(base)
        c = clocks(g["pgn"])
        if len(c) < 4:
            continue
        me_white = g["white"]["username"].lower() == me
        mine, opp = (g["white"], g["black"]) if me_white else (g["black"], g["white"])
        score = 1.0 if mine["result"] == "win" else 0.5 if mine["result"] in DRAW_CODES else 0.0
        on_time = int(mine["result"] in TIME_ENDS or opp["result"] in TIME_ENDS)
        sign = 1 if me_white else -1

        def lead(cw, cb):
            return round(sign * 100 * (cw - cb) / base, 1)

        leads = [lead(c[2 * n - 2], c[2 * n - 1]) if len(c) > 2 * n else None for n in MOVES]
        last_w = c[-1] if len(c) % 2 else c[-2]
        last_b = c[-2] if len(c) % 2 else c[-1]
        leads.append(lead(last_w, last_b))

        cp = (analyses.get(game_id(g)) or {}).get("cp")
        wps = []
        for n in EVAL_MOVES:
            if cp and len(c) > 2 * n and len(cp) > 2 * n:
                w = win_pct_white(cp[2 * n])
                wps.append(round(w if me_white else 100 - w, 1))
            else:
                wps.append(None)
        rows.append([g.get("end_time", 0), g.get("time_class"), int(bool(g.get("rated"))), g.get("time_control"),
                     score, on_time, (mine.get("rating") or 0) - (opp.get("rating") or 0), leads, wps])
    return rows
