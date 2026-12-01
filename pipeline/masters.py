"""
Théorie des maîtres : explorateur lichess (base « masters », parties OTB de joueurs ≥ 2200).

« Sortie de théorie » = le premier coup de la partie qui a été joué dans moins de
MASTERS_MIN_GAMES parties de maîtres depuis cette position. La base est indexée
par position, donc les transpositions sont gérées.

Une requête sur la position AVANT un coup donne le nombre de parties pour tous
les coups jouables depuis cette position : une requête par demi-coup suffit.

Cache local : data/masters.json, { epd de la position : { coup SAN : nb de parties } }.
Une position déjà demandée ne l'est plus jamais. Un coup absent de la réponse
a été joué dans 0 partie de maîtres.

Si LICHESS_TOKEN est défini, il est envoyé (meilleures limites de débit).
Si l'explorateur ne répond pas, la partie reste « inconnue » et le rapport
retombe sur les lignes nommées (pipeline/openings.py).
"""
import io
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request

import chess.pgn

URL = "https://explorer.lichess.ovh/masters"


class Masters:
    def __init__(self, cache_path, min_games, deadline=None, online=True):
        self.path = cache_path
        self.min_games = min_games
        self.deadline = deadline      # time.time() au-delà duquel on ne fait plus de requête
        self.online = online
        self.cache = json.loads(cache_path.read_text()) if cache_path.exists() else {}
        self.token = os.environ.get("LICHESS_TOKEN")
        self.requests = 0
        self.dirty = 0

    # --- réseau -----------------------------------------------------------------
    def _fetch(self, board):
        query = urllib.parse.urlencode({"fen": board.fen(), "moves": 100, "topGames": 0})
        headers = {"User-Agent": "outil-perso-analyse-parties (python urllib)"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        for attempt in range(3):
            try:
                request = urllib.request.Request(f"{URL}?{query}", headers=headers)
                with urllib.request.urlopen(request, timeout=20) as response:
                    data = json.load(response)
                self.requests += 1
                return {m["san"]: m["white"] + m["draws"] + m["black"] for m in data["moves"]}
            except urllib.error.HTTPError as error:
                if error.code == 429 and attempt < 2:
                    time.sleep(61)  # consigne lichess : attendre une minute entière
                    continue
                print(f"  explorateur lichess : HTTP {error.code}, repli sur les lignes nommées")
                self.online = False
                return None
            except (urllib.error.URLError, TimeoutError, OSError) as error:
                if attempt < 2:
                    time.sleep(5)
                    continue
                print(f"  explorateur lichess injoignable ({error}), repli sur les lignes nommées")
                self.online = False
                return None

    def counts(self, board):
        """{coup SAN : nb de parties de maîtres} depuis cette position, ou None si inconnu."""
        key = board.epd()
        if key in self.cache:
            return self.cache[key]
        if not self.online or (self.deadline and time.time() > self.deadline):
            return None
        result = self._fetch(board)
        if result is None:
            return None
        self.cache[key] = result
        self.dirty += 1
        if self.dirty >= 200:
            self.save()
        return result

    def save(self):
        if self.dirty:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(json.dumps(self.cache, separators=(",", ":")))
            self.dirty = 0

    # --- sortie de théorie -------------------------------------------------------
    def exit_ply(self, pgn_text):
        """
        {"ply": i, "games": n} : le demi-coup i est le premier joué dans < min_games parties ;
        {"ply": None} : toute la partie est restée dans la théorie des maîtres ;
        None : inconnu (explorateur indisponible ou temps écoulé).
        """
        game = chess.pgn.read_game(io.StringIO(pgn_text))
        board = game.board()
        for i, node in enumerate(game.mainline(), start=1):
            counts = self.counts(board)
            if counts is None:
                return None
            n = counts.get(board.san(node.move), 0)
            if n < self.min_games:
                return {"ply": i, "games": n}
            board.push(node.move)
        return {"ply": None}
