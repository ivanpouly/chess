"""
Réglages de l'outil. Tout ce qui est « décidé à l'avance » est ici,
pour ne pas ajuster les seuils partie par partie.

Les pertes et seuils sont exprimés en POINTS DE POURCENTAGE DE GAIN
(« win% », de 0 à 100, formule de lichess), pas en centipions :
perdre 2 pions dans une position à +8 ne change presque rien,
perdre 2 pions à égalité change tout. Le win% capture ça.
"""

# --- Joueur et parties -------------------------------------------------------
USERNAME = "DaoudaPrime67"
TIME_CLASSES = ["bullet", "blitz", "rapid"]  # "daily" exclu : horloge inutile
RATED_ONLY = False
SINCE = None            # ex. "2025-01" pour ignorer les mois plus anciens

# --- Moteur ------------------------------------------------------------------
STOCKFISH_PATH = None   # None = cherche "stockfish" dans le PATH
ENGINE_DEPTH = 14       # profondeur par position (14 = bon compromis vitesse/qualité)
ENGINE_THREADS = 2
ENGINE_HASH_MB = 128

# --- Phases de la partie -----------------------------------------------------
OPENING_END_PLY = 30    # l'ouverture = les 15 premiers coups de chaque camp
ENDGAME_PIECES = 6      # finale quand il reste ≤ 6 pièces (hors rois et pions)

# --- Classification des erreurs (perte de win% sur un coup) -------------------
INACCURACY = 10         # ?!
MISTAKE = 20            # ?
BLUNDER = 30            # ??  = « grande gaffe »

# Signal de domination d'une phase : variation de mon win% pendant la phase.
# ±10 points ≈ ±0.6 pion autour de l'égalité.
SIGNAL_THRESHOLD = 10

# --- Temps -------------------------------------------------------------------
ZEITNOT_PCT = 10        # zeitnot = moins de 10 % du temps initial à la pendule

# Misclick probable : une gaffe qui fait passer mon win% de ≥ 40 à ≤ 15,
# ET un coup légal de la même pièce vers une case adjacente à la case d'arrivée
# aurait perdu < 10 points (vérifié avec Stockfish). Ce coup voisin est affiché
# comme « coup voulu ». Le temps passé sur le coup n'entre pas en compte.
MISCLICK_MIN_WP = 40          # win% avant le coup ≥ 40 ...
MISCLICK_MAX_WP_AFTER = 15    # ... et ≤ 15 après
MISCLICK_ALT_MAX_LOSS = 10    # le coup voisin perd < 10 points

# --- Théorie -----------------------------------------------------------------
# Sortie de théorie = premier coup joué dans moins de MASTERS_MIN_GAMES parties
# de maîtres (explorateur lichess, cache local data/masters.json).
# Repli sur les lignes nommées de lichess si l'explorateur ne répond pas.
USE_MASTERS = True
MASTERS_MIN_GAMES = 5
