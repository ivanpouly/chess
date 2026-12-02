"""
Analyse Stockfish : une évaluation par position (position initiale + après chaque coup).

L'éval « après le coup k » est aussi l'éval « avant le coup k+1 » : on ne stocke
donc qu'une valeur par position, ce qui divise le temps moteur par deux.

Résultat mis en cache dans data/analysis/<id>.json. Une partie déjà analysée
n'est jamais réanalysée. Le cache contient aussi, clé "near", les évals des coups
voisins des gaffes candidates au misclick (calculées une seule fois, à la demande).
"""
import io
import json

import chess
import chess.engine
import chess.pgn

MATE_CP = 1000  # un mat est plafonné à ±10 pions


def open_engine(path, threads, hash_mb):
    engine = chess.engine.SimpleEngine.popen_uci(path)
    engine.configure({"Threads": threads, "Hash": hash_mb})
    return engine


def evaluate(engine, board, depth):
    """Renvoie (éval en centipions du point de vue des Blancs, meilleur coup UCI ou None)."""
    if board.is_checkmate():
        # le camp au trait est maté
        return (-MATE_CP if board.turn == chess.WHITE else MATE_CP), None
    if board.is_game_over():  # pat, matériel insuffisant, etc.
        return 0, None
    info = engine.analyse(board, chess.engine.Limit(depth=depth))
    cp = info["score"].white().score(mate_score=100000)
    cp = max(-MATE_CP, min(MATE_CP, cp))
    pv = info.get("pv")
    return cp, (pv[0].uci() if pv else None)


def analyse_pgn(engine, pgn_text, depth):
    game = chess.pgn.read_game(io.StringIO(pgn_text))
    board = game.board()
    cps, best = [], []
    cp, move = evaluate(engine, board, depth)
    cps.append(cp)
    best.append(move)
    for node in game.mainline():
        board.push(node.move)
        cp, move = evaluate(engine, board, depth)
        cps.append(cp)
        best.append(move)
    return {"depth": depth, "cp": cps, "best": best}


def near_moves(engine, pgn_text, plies, depth):
    """
    Pour chaque demi-coup de `plies` : tous les coups légaux de la MÊME pièce
    (même case de départ) vers une case adjacente à la case d'arrivée réelle,
    avec leur éval Stockfish. Sert à reconnaître un misclick et le coup voulu.
    Renvoie { "ply": [[uci, cp_blancs], ...] }.
    """
    game = chess.pgn.read_game(io.StringIO(pgn_text))
    board = game.board()
    wanted = set(plies)
    result = {}
    for i, node in enumerate(game.mainline(), start=1):
        if i in wanted:
            played = node.move
            candidates = []
            for move in board.legal_moves:
                if (move.from_square == played.from_square
                        and chess.square_distance(move.to_square, played.to_square) == 1):
                    board.push(move)
                    cp, _ = evaluate(engine, board, depth)
                    board.pop()
                    candidates.append([move.uci(), cp])
            result[str(i)] = candidates
        board.push(node.move)
    return result


def difficulty(engine, pgn_text, plies, depth):
    """
    Pour chaque demi-coup de `plies`, la position AVANT le coup : les deux meilleurs coups
    (MultiPV 2 à `depth`). Renvoie { "ply": [cp1, cp2, uci1] }, évals du point de vue des
    Blancs ; cp2 vaut None s'il n'y a qu'un coup légal.
    """
    game = chess.pgn.read_game(io.StringIO(pgn_text))
    board = game.board()
    wanted = set(plies)
    result = {}
    for i, node in enumerate(game.mainline(), start=1):
        if i in wanted:
            infos = engine.analyse(board, chess.engine.Limit(depth=depth), multipv=2)
            cps = [max(-MATE_CP, min(MATE_CP, info["score"].white().score(mate_score=100000))) for info in infos]
            first = (infos[0].get("pv") or [node.move])[0]
            result[str(i)] = [cps[0], cps[1] if len(cps) > 1 else None, first.uci()]
        board.push(node.move)
    return result


def load(gid, cache_dir):
    path = cache_dir / f"{gid}.json"
    return json.loads(path.read_text()) if path.exists() else None


def save(gid, analysis, cache_dir):
    cache_dir.mkdir(parents=True, exist_ok=True)
    (cache_dir / f"{gid}.json").write_text(json.dumps(analysis))
