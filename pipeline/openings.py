"""
Livre d'ouvertures : les ~3500 lignes nommées de lichess (pipeline/openings/*.tsv,
domaine public, github.com/lichess-org/chess-openings).

« Théorie » = toute position atteinte par une de ces lignes. On compare des
positions (EPD), pas des suites de coups, donc les transpositions sont gérées.

Limite : ces lignes vont en général jusqu'au coup 6–12. La « sortie de théorie »
signifie donc « sortie des lignes répertoriées », pas « sortie de la théorie
de haut niveau », qui va souvent bien plus loin.
"""
import chess


class Book:
    def __init__(self, folder):
        # epd -> (eco, nom) si la position porte un nom, sinon None
        self.positions = {}
        for tsv in sorted(folder.glob("*.tsv")):
            lines = tsv.read_text(encoding="utf-8").splitlines()[1:]  # saute l'en-tête
            for line in lines:
                eco, name, pgn = line.split("\t")
                board = chess.Board()
                for token in pgn.split():
                    if token[0].isdigit():  # numéros de coups "1." "2." ...
                        continue
                    board.push_san(token)
                    self.positions.setdefault(board.epd(), None)
                self.positions[board.epd()] = (eco, name)

    def contains(self, board):
        return board.epd() in self.positions

    def name(self, board):
        return self.positions.get(board.epd())


def family_of(name):
    """« Slav Defense: Modern Line » -> « Slav Defense »."""
    return name.split(":")[0].strip()
