# Analyse de mes parties chess.com

Importe automatiquement les parties de `DaoudaPrime67`, les analyse avec Stockfish et publie un site statique avec :

- **Ouvertures** : pour chaque structure (1.e4, 1.d4, contre 1.e4…) et chaque famille d'ouverture, dans quelle mesure tu sors de l'ouverture mieux ou moins bien que tu n'y es entré, et à quel coup on quitte la théorie.
- **Répertoire** : toutes tes ouvertures (par famille ou par variante), triables, avec ton score, ta sortie de théorie (coup, qui sort, coût de ta sortie, ton % de gain à ce moment), ce qui se passe entre la sortie et le coup 15, puis le bilan du milieu de jeu (Δ, % de milieux gagnés / perdus nettement, gaffes).
- **Parties** : un tableau triable avec un signal de domination par phase (ouverture, milieu, finale), la sortie de théorie, la pire erreur d'ouverture et le nombre de gaffes.
- **Partie** : un échiquier navigable (flèches ← →), la courbe de % de gain, les erreurs d'ouverture, les grandes gaffes avec leur contexte (misclick avec le coup voulu, zeitnot, coup rapide, coup réfléchi), la pendule et une note libre.
- **Construire** : construis ton répertoire en jouant les coups sur l'échiquier (clic ou glisser), en cliquant dans l'explorateur, ou depuis une de tes parties (bouton *Préparer cette ligne* dans la vue d'une partie). Pour chaque ligne, l'ordi donne un verdict (voir Méthode), coup par coup. L'explorateur montre les coups des maîtres et les tiens dans la position, marque ★ ce qui est déjà dans ton répertoire et signale les réponses adverses fréquentes *non préparées*. Export JSON et PGN.
- **Entraînement** : trois séries en répétition espacée, tirées de tes parties : tes erreurs d'ouverture, tes gaffes en *position dure* (un seul coup tenait : à toi de le trouver) et tes gaffes en *position simple* (plusieurs coups tenaient : joue-en un sans gaffer). Misclicks exclus.
- **Temps** : *trop réfléchir fait-il gaffer ?* (voir Méthode), puis la pendule aux coups 15 et 30, toi contre l'adversaire, le temps par phase, les zeitnots, les pertes au temps, et ton taux d'erreurs selon le temps restant et le temps passé sur le coup.
- **Autres joueurs** : les parties d'autres joueurs sur une période (`OTHER_PLAYERS` dans `config.py`, aujourd'hui `BeCareful-MyFriend` en 2025) sont analysées de la même façon. Le sélecteur *Joueur* en haut du site bascule tout le site sur leurs parties (`?joueur=<pseudo en minuscules>`) ; annotations, répertoire et entraînement sont gardés à part pour chaque joueur.

## Lancer en local (Mac)

```bash
brew install stockfish
pip3 install -r requirements.txt
python3 run.py                       # import + analyse des nouvelles parties + génération du site
python3 -m http.server -d site 8000  # puis ouvrir http://localhost:8000
```

`--jobs 4` lance 4 moteurs en parallèle (2 fils chacun) ; `--joueur <pseudo>` ne traite qu'un joueur.

La première analyse est longue : environ 8 s par partie sur un Mac récent, soit ~33 h pour les ~14 500 parties de l'historique. `run.py` affiche une estimation. Tu peux l'interrompre (Ctrl-C) ou utiliser `--max-minutes 30` : les parties déjà analysées sont gardées dans `data/analysis/` et ne sont jamais réanalysées. Pour commencer petit, mets `SINCE = "2026-06"` dans `config.py`.

## Mise en ligne automatique (GitHub Pages, gratuit)

Le workflow est dans `.github/workflows/update.yml`. Il tourne chaque nuit : import, analyse (270 min max), théorie des maîtres (40 min max), sauvegarde des caches `data/` dans le dépôt, publication du site sur GitHub Pages. L'historique complet demande environ une semaine de nuits ; chaque nuit reprend où la précédente s'est arrêtée.

1. Dépôt **public** sur GitHub (Pages et Actions sont gratuits pour un dépôt public).
2. *Settings → Pages → Source* : **GitHub Actions**.
3. *Settings → Secrets and variables → Actions* : secret `LICHESS_TOKEN` (facultatif : l'explorateur répond aussi sans token, mais avec des limites de débit plus basses). En ligne de commande : `gh secret set LICHESS_TOKEN`.
4. *Actions → Mise à jour des parties → Run workflow* pour lancer sans attendre la nuit.

`site/data/games.json` et `site/data/games/` ne sont pas versionnés : ils sont régénérés à chaque lancement à partir de `data/`.

Le site sera public, mais tes parties chess.com le sont déjà.

## Méthode (fixée à l'avance, réglable dans `config.py`)

- **% de gain** : l'éval Stockfish convertie en probabilité de gain (formule de lichess), de ton point de vue. Une perte de 2 pions à +8 compte presque pour rien, la même perte à égalité compte beaucoup.
- **Erreur d'un coup** = baisse de ton % de gain sur ce coup. Seuils : imprécision ≥ 10 points, erreur ≥ 20, gaffe ≥ 30.
- **Phases** : l'ouverture couvre les 15 premiers coups. La finale commence quand il reste au plus 6 pièces hors rois et pions. Le milieu de jeu est entre les deux.
- **Signal d'une phase** = variation de ton % de gain pendant cette phase : + si ≥ +10, − si ≤ −10. Il mesure qui a mieux joué *pendant* la phase, indépendamment de la phase précédente.
- **Sortie de théorie** = premier coup de la partie joué dans moins de 5 parties de maîtres depuis cette position (explorateur lichess « masters », parties OTB de joueurs ≥ 2200). La base est indexée par position, donc les transpositions sont gérées. Chaque position demandée est gardée dans `data/masters.json` et n'est plus jamais redemandée. Le token `LICHESS_TOKEN` est envoyé s'il est défini.
  *Repli* : si l'explorateur ne répond pas (ou si le temps alloué est écoulé), la sortie de la partie est calculée sur les ~3500 lignes nommées de lichess (`pipeline/openings/`), qui s'arrêtent vers le coup 6–12. La vue d'une partie indique quelle définition a servi. `--no-masters` force le repli.
- **Misclick probable** : une gaffe (perte ≥ 30) qui fait passer ton % de gain de ≥ 40 à ≤ 15, **et** un coup légal de la même pièce vers une case adjacente à la case d'arrivée aurait perdu moins de 10 points (vérifié avec Stockfish à la même profondeur). Ce coup voisin est affiché comme « coup voulu probable » (et encadré en vert sur l'échiquier). Le temps passé n'entre pas en compte. Confirme ou rejette avec le bouton dans la vue de la partie : ta correction l'emporte toujours.

- **Trop réfléchir fait-il gaffer ? (Temps)** : on réfléchit plus longtemps dans les positions difficiles, où l'on gaffe plus de toute façon ; comparer naïvement temps passé et gaffes accuse donc la réflexion à tort. Chacun de tes coups (à partir du coup 6, position pas déjà perdue : % de gain ≥ 30) est classé :
  - *position dure* : un seul coup tient (Stockfish MultiPV 2, profondeur 12 : le 2ᵉ meilleur coup perd déjà ≥ 10 points) et ce coup n'est ni une parade d'échec ni une reprise sur la case où l'adversaire vient de prendre ;
  - *position simple* : tout le reste.
  Le temps passé est rapporté à ton temps habituel dans la partie (médiane de tes coups hors zeitnot) : rapide < ½×, normal ½–2×, long 2–4×, très long ≥ 4×. Le zeitnot, les misclicks détectés et les coups forcés (un seul coup légal) sont exclus. Pour chaque type de position, le site compare les gaffes pour 100 coups après une longue réflexion (≥ 2×) et en temps normal, avec un intervalle de confiance à 95 % sur l'écart. Chaque gaffe d'une partie porte l'étiquette *position dure* ou *position simple*.

- **Verdict d'une ligne (Construire)** : chaque position est évaluée par l'éval cloud de lichess (profondeur 30–70) si elle la connaît, sinon par Stockfish 19 lite dans ton navigateur (profondeur 16). *Acceptable* : aucun de tes coups ne perd ≥ 10 points de % de gain et la position finale est ≥ 40 % pour toi (≈ −0,4). *Jouable mais imprécise* : un coup perd 10–20 points, ou position finale entre 30 et 40 %. *À éviter* : au-delà. Les coups adverses qui perdent beaucoup sont signalés (« cadeau ? ») : la ligne compte alors sur une erreur.

## Tes annotations

Les misclicks confirmés, les notes et ton répertoire sont enregistrés dans ton navigateur. Pour le répertoire, *Exporter (JSON)* dans Construire, puis place le fichier dans `site/data/repertoire.json` pour le retrouver partout. Pour les sauvegarder ou les retrouver sur un autre appareil, utilise *Exporter annotations*, puis place le fichier dans `site/data/labels.json` : le site le charge au démarrage, y compris en ligne.

## Structure

```
config.py              réglages (pseudo, profondeur, seuils)
run.py                 point d'entrée
pipeline/fetch.py      import chess.com (isolé : lichess pourra s'ajouter ici)
pipeline/analyze.py    Stockfish, une éval par position, cache par partie
pipeline/openings.py   livre d'ouvertures lichess (repli)
pipeline/masters.py    explorateur lichess masters, cache par position
pipeline/report.py     calcul des erreurs, phases, théorie, temps
site/                  le site (HTML + JS)
site/builder.js        Construire (répertoire interactif)
site/vendor/           chess.js (BSD-2), Stockfish 19 lite WASM (GPL-3), pièces cburnett de lichess (GPLv2+), licences à côté
data/raw/              parties brutes par mois
data/analysis/         cache des analyses moteur (+ coups voisins des misclicks, + difficulté de chaque position), partagé entre joueurs
data/joueurs/<pseudo>/ parties brutes des autres joueurs
data/masters.json      cache de l'explorateur masters
.github/workflows/     mise à jour nocturne et publication
```
