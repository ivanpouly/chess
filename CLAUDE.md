# Analyse de parties chess.com : DaoudaPrime67

Outil perso, en français : un pipeline Python analyse les parties avec Stockfish et génère un site statique (GitHub Pages). Le dépôt est `ivanpouly/chess` (public) et le site est https://ivanpouly.github.io/chess/. Le détail des méthodes est dans README.md.

## Structure
- `config.py` : tous les seuils (win%, gaffes, misclick, théorie, difficulté). Les pertes sont en points de win% (formule lichess), pas en centipions. `OTHER_PLAYERS` : autres joueurs analysés sur une période (BeCareful-MyFriend, 2025).
- `run.py` : point d'entrée. Récupère les parties, les analyse, puis génère `site/data/` (joueur principal) et `site/data/joueurs/<slug>/` (autres joueurs, liste dans `site/data/joueurs.json`). `--jobs N` : N moteurs en parallèle (multiprocessing.Pool, arrêté par terminate() car le fil du moteur python-chess bloque la sortie des processus). `--joueur X` : un seul joueur.
- `pipeline/fetch.py` : API chess.com, cache dans `data/raw/`.
- `pipeline/analyze.py` : Stockfish. Une analyse par partie dans `data/analysis/<id>.json`, partagée entre joueurs, avec les clés `cp`, `best`, `near` (coups voisins pour le misclick) et `diff` (MultiPV 2 profondeur 12 avant chacun des coups du joueur suivi : `[cp1, cp2, uci1]`).
- `pipeline/report.py` : rapport de partie (erreurs, phases, misclick, sortie de théorie). Difficulté : position dure = un seul coup tient (écart ≥ `HARD_GAP`) et ce n'est ni une reprise ni une parade d'échec. `time.think` = coups par difficulté × temps relatif (rapporté à la médiane de la partie) : `[coups, erreurs, gaffes]`. Les gaffes portent `hard`, `gap` et `think`.
- `pipeline/story.py` : résumé façon chess.com (genre de partie, étiquettes, récit par phase, moment décisif), lu sur la courbe de % de gain. Clé `story` des résumés et du détail.
- `pipeline/clock.py` : pendules de toutes les parties (avance au temps aux coups 10/20/30/40 et à la fin, % de gain aux coups 20 et 30 si analysée) dans `site/data/clock.json`. Sert à « Le joueur qui a le plus de temps gagne-t-il ? » (onglet Temps).
- `pipeline/masters.py` : explorateur lichess masters, cache dans `data/masters.json`. La sortie de théorie est le premier coup présent dans moins de 5 parties de maîtres.
- `pipeline/played.py` : premiers coups (15) de toutes les parties, analysées ou non, dans `site/data/played.json`. Sert à l'explorateur « Tes parties » et à « Ce que tu joues vraiment » (répertoire détecté).
- `pipeline/openings.py` et `pipeline/openings/` : lignes nommées, utilisées en repli.
- `site/` : HTML/JS sans build ni framework.
  - `app.js` : routes `#/…`, vues Parties, Partie (`?ply=` pour ouvrir un coup ; carte « À revoir en 2 minutes » : moment décisif, plus grosse erreur avec indice de cause, gaffes adverses non punies, avantage non converti, sortie d'ouverture, pendule), Répertoire (statistiques), Arbre (ouvertures coup par coup : % de gain au coup 15 vs moyenne de la couleur, score vs attendu Elo, points faibles et forts) et Temps (en tête : « Trop réfléchir fait-il gaffer ? », dure vs simple, puis « Le joueur qui a le plus de temps gagne-t-il ? » avec une régression logistique éval + temps + Elo). Fournit les globales `S`, `esc`, `fmt`, `signed`, `filtered`, et pour le multi-joueur `PLAYER` (slug de `?joueur=`), `DATA` (préfixe des données) et `KEY_SUFFIX` (ajouté aux clés localStorage).
  - `builder.js` (module ES) : onglet Construire.
    - Échiquier interactif.
    - Explorateur masters.
    - Éval : cloud eval lichess d'abord, sinon Stockfish WASM local.
    - Répertoire stocké en localStorage (`chess-repertoire-v1`) ; la base vient de `site/data/repertoire.json`.
    - Verdict par ligne.
    - Réponse adverse auto (masters ou tes adversaires via played.json) : la plus fréquente pas encore préparée (≥ 5 %), sinon la plus fréquente. Réglages en localStorage (`chess-builder-auto-v1`).
    - « Fin de la théorie » : ligne principale des maîtres jusqu'à moins de N parties ou jusqu'au coup M (les lignes principales restent profondes).
    - Trous du répertoire : on suit tes parties (par FEN, transpositions comprises) tant qu'elles restent dans le répertoire ; elles en sortent par un trou (à toi de jouer, rien de prévu) ou par un écart. Les trous fréquents (période et minimum réglables, 12 mois et 3 parties par défaut) donnent un quiz « que joues-tu ? » avec verdict de l'ordi, coups des maîtres et tes coups passés, puis ajout au répertoire. Résumé : coup médian de sortie du répertoire.
    - Commentaire de position : description automatique (éval, maîtres, matériel, rois, pions, colonnes, développement) et note perso `c` sur le nœud du répertoire, exportée en PGN.
  - `trainer.js` (module ES) : onglet Entraînement, trois séries (`?serie=`) : erreurs d'ouverture, gaffes en position dure (`dures`), gaffes en position simple (`simples`, autre coup accepté s'il perd ≤ 10 pts). Les gaffes utilisent `fen` et `prev` des entrées `blunders` (position avant la gaffe). Les erreurs d'ouverture (`opening_errors`) deviennent des cartes de répétition espacée (boîtes de Leitner : 1, 3, 7, 16, 35, 90 jours), avec une carte par position. Un autre coup est accepté s'il perd ≤ 5 pts, vérifié via `evalFen` (exporté par builder.js). Progression en localStorage (`chess-trainer-v1`).
  - `bilan.js` (module ES) : onglet Bilan. Analyse écrite des ouvertures par couleur : bonnes et mauvaises familles, avec la sous-ligne en cause. Types de positions au coup 15 avec le Δ milieu de jeu corrigé de l'éval de départ. Si un répertoire existe : lignes qui marchent ou non, écarts, réponses non préparées, fins de préparation. Réutilise `treeStats` d'app.js.
  - `vendor/` : chess.js, Stockfish 19 lite single-thread et les pièces cburnett. Garder les fichiers de licence.

## Commandes
- Analyse et site : `python3 run.py --max-minutes 5`. Options : `--no-masters` et `--masters-minutes N`.
- Voir le site en local : `cd site && python3 -m http.server 8000`, puis http://localhost:8000.
- Python 3.9 système, python-chess 1.11.2, Stockfish dans `/opt/homebrew/bin/stockfish`.

## Déploiement
- `.github/workflows/update.yml` tourne la nuit et à la demande (`gh workflow run update.yml`).
- Il analyse environ 4 h 30 par lancement, avec `--jobs 2` (2 moteurs de 2 fils, 4 cœurs), à environ 8 s par partie et par moteur. Tout l'historique prend environ 33 h, réparties sur plusieurs nuits.
- Il commite seulement `data/`, puis publie `site/` sur Pages. Il traite tous les joueurs ; les nouvelles parties des autres joueurs (période bornée) passent avant l'historique du joueur principal.

## Pièges
- Ne jamais versionner `site/data/games.json`, `site/data/games/` (environ 350 Mo), `site/data/played.json`, `site/data/clock.json`, `site/data/joueurs/` ni `site/data/joueurs.json` : ils sont gitignorés. `labels.json` et `repertoire.json` restent versionnés.
- Le workflow pousse des commits « Mise à jour des parties ». Lancer `git pull --rebase` avant de pousser.
- Ne jamais mettre `LICHESS_TOKEN` côté site, car le site est public. Le token sert seulement au pipeline, via le secret GitHub. Le secret n'est pas encore configuré.
- L'explorateur lichess des joueurs exige une authentification (401). L'explorateur masters et le cloud eval marchent sans token, avec CORS ouvert.
- Le cloud eval lichess écrit le roque roi→tour (e1h1) : il faut le convertir.
- Pièces : seulement des jeux sous licence libre (lichess). Ceux de chess.com sont propriétaires.
- Test navigateur : Chrome headless a une largeur minimale de fenêtre de 500 px. Pour le mobile, émuler via CDP.

## Idées en attente
1. Entraînement sur le répertoire, par répétition espacée.
2. Écarts au répertoire dans les vraies parties.
3. Coups populaires au niveau du joueur (explorateur lichess filtré par Elo, interrogé côté pipeline avec le token).
5. Courbes de progression, conversion des positions gagnantes, gestion du temps.
6. Choix de la pièce à la promotion (aujourd'hui toujours dame).
7. Sauvegarde du répertoire dans le dépôt.
