"""
Ouvertures jouées : les premiers coups de toutes les parties retenues, analysées ou non
(pas besoin de Stockfish pour savoir ce qu'on a joué). Sert à l'onglet Construire :
explorateur « tes parties » et détection automatique du répertoire.

Format compact (une ligne par partie) :
    [end_time, "w"|"b", score, time_class, rated (0/1), "e4 c5 Nf3 …"]
"""
import io

import chess.pgn

from pipeline.report import DRAW_CODES

PLIES = 30  # 15 coups, comme OPENING_END_PLY


def first_moves(pgn, plies=PLIES):
    game = chess.pgn.read_game(io.StringIO(pgn))
    if game is None:
        return []
    board, out = game.board(), []
    for move in game.mainline_moves():
        if len(out) >= plies:
            break
        out.append(board.san(move))
        board.push(move)
    return out


def build(games, username):
    me = username.lower()
    rows = []
    for g in games:
        me_white = g["white"]["username"].lower() == me
        mine = g["white"] if me_white else g["black"]
        score = 1.0 if mine["result"] == "win" else 0.5 if mine["result"] in DRAW_CODES else 0.0
        moves = first_moves(g["pgn"])
        if moves:
            rows.append([g.get("end_time", 0), "w" if me_white else "b", score,
                         g.get("time_class"), int(bool(g.get("rated"))), " ".join(moves)])
    return rows
