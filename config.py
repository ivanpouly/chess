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

# Autres joueurs analysés de la même façon, sur une période (mois inclus).
# Leur site est servi sous site/data/joueurs/<pseudo en minuscules>/ (sélecteur en haut du site).
# Le cache d'analyse data/analysis/ est partagé : l'id d'une partie chess.com est unique.
OTHER_PLAYERS = {
    "BeCareful-MyFriend": {"since": "2025-01", "until": "2025-12"},
}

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

# --- Difficulté d'une position (le mythe « trop réfléchir = gaffer ») ----------
# Pour chacun de mes coups à partir du coup 6, dans une position où une gaffe est possible
# (mon win% ≥ 30), Stockfish donne ses deux meilleurs coups (MultiPV 2, profondeur DIFFICULTY_DEPTH).
# Position DURE = un seul coup tient (le 2e meilleur perd ≥ HARD_GAP points) ET ce coup n'est ni une
# parade d'échec ni une reprise sur la case où l'adversaire vient de prendre. Sinon SIMPLE.
# (Un « coup d'œil » Stockfish à profondeur 1 a été essayé pour juger l'évidence : il trouve aussi
# des coups positionnels qu'un humain ne voit pas, il classait 85 % des coups uniques comme évidents.)
DIFFICULTY_DEPTH = 12
DIFFICULTY_FROM_PLY = 11      # les 5 premiers coups de chaque camp sont exclus (théorie, prémoves)
DIFFICULTY_MIN_WP = 30        # perdre 30 points demande d'en avoir au moins 30
HARD_GAP = 10
# Temps passé sur un coup, rapporté à mon temps habituel (médiane de mes coups dans la partie,
# zeitnot exclu) : « long » à partir de LONG_THINK fois ce temps.
LONG_THINK = 2

# --- Théorie -----------------------------------------------------------------
# Sortie de théorie = premier coup joué dans moins de MASTERS_MIN_GAMES parties
# de maîtres (explorateur lichess, cache local data/masters.json).
# Repli sur les lignes nommées de lichess si l'explorateur ne répond pas.
USE_MASTERS = True
MASTERS_MIN_GAMES = 5
