"""
Point d'entrée : importe, analyse, puis génère les données du site.

    python3 run.py                  # tout : import + analyse des nouvelles parties + site
    python3 run.py --no-fetch       # sans retélécharger
    python3 run.py --max-minutes 20 # arrête l'analyse après 20 min (reprend au prochain lancement)
    python3 run.py --no-masters     # sortie de théorie sur les lignes nommées seulement
    python3 run.py --jobs 4         # 4 moteurs en parallèle
    python3 run.py --joueur BeCareful-MyFriend   # un seul joueur (voir OTHER_PLAYERS dans config.py)

Puis :  python3 -m http.server -d site 8000   et ouvrir http://localhost:8000
"""
import argparse
import json
import shutil
import time
from datetime import datetime, timezone
from pathlib import Path

import config
from pipeline import analyze, clock, fetch, played, report
from pipeline.masters import Masters
from pipeline.openings import Book

ROOT = Path(__file__).parent
RAW_DIR = ROOT / "data" / "raw"
CACHE_DIR = ROOT / "data" / "analysis"
OUT_DIR = ROOT / "site" / "data"
MASTERS_CACHE = ROOT / "data" / "masters.json"


class PlayerConfig:
    """Les réglages de config.py, avec le pseudo d'un joueur donné."""
    def __init__(self, username):
        self.USERNAME = username

    def __getattr__(self, name):
        return getattr(config, name)


def players():
    """Joueur principal (site/data/) puis les autres (site/data/joueurs/<slug>/)."""
    out = [{"name": config.USERNAME, "slug": None, "raw": RAW_DIR, "out": OUT_DIR,
            "since": config.SINCE, "until": None}]
    for name, opts in getattr(config, "OTHER_PLAYERS", {}).items():
        slug = name.lower()
        out.append({"name": name, "slug": slug, "raw": ROOT / "data" / "joueurs" / slug / "raw",
                    "out": OUT_DIR / "joueurs" / slug, "since": opts.get("since"), "until": opts.get("until")})
    return out


def keep(game, username):
    """Filtre : échecs standard, bonnes cadences, et le joueur est bien un des deux joueurs."""
    me = username.lower()
    return (game.get("rules") == "chess"
            and game.get("time_class") in config.TIME_CLASSES
            and (game.get("rated") or not config.RATED_ONLY)
            and me in (game["white"]["username"].lower(), game["black"]["username"].lower())
            and "pgn" in game)


def needs(raw, analysis, users):
    """Ce qui manque à l'analyse d'une partie : tout, ou les coups voisins / la difficulté."""
    if analysis is None:
        return True
    return any(report.missing_near(raw, analysis, PlayerConfig(u)) or report.missing_difficulty(raw, analysis, PlayerConfig(u))
               for u in users)


# --- Analyse (un moteur par processus avec --jobs) ---------------------------
_ENGINE = None


def _open(path):
    global _ENGINE
    _ENGINE = analyze.open_engine(path, config.ENGINE_THREADS, config.ENGINE_HASH_MB)


def work(job):
    """Analyse complète si besoin, puis coups voisins et difficulté pour chaque joueur concerné."""
    gid, raw, users = job
    a = analyze.load(gid, CACHE_DIR) or analyze.analyse_pgn(_ENGINE, raw["pgn"], config.ENGINE_DEPTH)
    for u in users:
        cfg = PlayerConfig(u)
        missing = report.missing_near(raw, a, cfg)
        if missing:
            a.setdefault("near", {}).update(analyze.near_moves(_ENGINE, raw["pgn"], missing, config.ENGINE_DEPTH))
        missing = report.missing_difficulty(raw, a, cfg)
        if missing:
            a.setdefault("diff", {}).update(analyze.difficulty(_ENGINE, raw["pgn"], missing, config.DIFFICULTY_DEPTH))
    a.setdefault("near", {})
    a.setdefault("diff", {})
    analyze.save(gid, a, CACHE_DIR)
    return gid, a


def run_analysis(todo, path, jobs, max_minutes):
    """todo : liste de (gid, partie brute, [pseudos]). Renvoie {gid: analyse} des parties traitées."""
    done = {}
    start = time.time()
    over = lambda: max_minutes and time.time() - start > 60 * max_minutes

    def progress(k):
        elapsed = time.time() - start
        print(f"  {k}/{len(todo)}  ({elapsed / k:.1f} s/partie, reste ~{elapsed / k * (len(todo) - k) / 60:.0f} min)", flush=True)

    if jobs <= 1:
        _open(path)
        try:
            for job in todo:
                if over():
                    print("Limite de temps atteinte, la suite au prochain lancement.")
                    break
                gid, a = work(job)
                done[gid] = a
                progress(len(done))
        finally:
            _ENGINE.quit()
        return done

    # multiprocessing.Pool plutôt que concurrent.futures : terminate() arrête les processus même si le
    # fil du moteur python-chess les garde en vie ; Stockfish s'arrête quand son entrée se ferme.
    import multiprocessing
    queue = list(reversed(todo))
    pool = multiprocessing.Pool(jobs, initializer=_open, initargs=(path,))
    try:
        running = []
        while queue or running:
            while queue and len(running) < 2 * jobs and not over():
                running.append(pool.apply_async(work, (queue.pop(),)))
            if queue and over():
                print("Limite de temps atteinte, la suite au prochain lancement.", flush=True)
                queue = []
            finished = [r for r in running if r.ready()]
            if not finished:
                time.sleep(0.2)
                continue
            running = [r for r in running if not r.ready()]
            for r in finished:
                gid, a = r.get()
                done[gid] = a
                progress(len(done))
    finally:
        pool.terminate()
    return done


def write_site(player, games, analyses, masters, book):
    """games.json, games/<id>.json et played.json d'un joueur."""
    cfg = PlayerConfig(player["name"])
    out = player["out"]
    (out / "games").mkdir(parents=True, exist_ok=True)
    summaries = []
    n_masters = 0
    for g in games:
        gid = fetch.game_id(g)
        analysis = analyses.get(gid)
        if analysis is None:
            continue  # pas encore analysée
        masters_exit = masters.exit_ply(g["pgn"]) if masters else None
        n_masters += masters_exit is not None
        summary, detail = report.build(g, analysis, book, cfg, gid, masters_exit)
        summaries.append(summary)
        (out / "games" / f"{gid}.json").write_text(json.dumps(detail))
    if masters:
        print(f"  {player['name']} : {n_masters}/{len(summaries)} parties sur la théorie des maîtres, "
              f"les autres sur les lignes nommées.")
    meta = {
        "username": player["name"],
        "period": [player["since"], player["until"]] if player["slug"] else None,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="minutes"),
        "thresholds": {k: getattr(config, k) for k in
                       ("INACCURACY", "MISTAKE", "BLUNDER", "SIGNAL_THRESHOLD", "OPENING_END_PLY",
                        "ZEITNOT_PCT", "MISCLICK_MIN_WP", "MISCLICK_MAX_WP_AFTER", "MISCLICK_ALT_MAX_LOSS",
                        "MASTERS_MIN_GAMES", "ENGINE_DEPTH", "DIFFICULTY_DEPTH", "DIFFICULTY_FROM_PLY",
                        "DIFFICULTY_MIN_WP", "HARD_GAP", "LONG_THINK")},
    }
    (out / "games.json").write_text(json.dumps({"meta": meta, "games": summaries}))
    # premiers coups de toutes les parties, même non analysées (onglet Construire)
    (out / "played.json").write_text(json.dumps(played.build(games, player["name"]), separators=(",", ":")))
    # pendules de toutes les parties (onglet Temps : le temps fait-il gagner ?)
    (out / "clock.json").write_text(json.dumps(clock.build(games, analyses, player["name"], fetch.game_id),
                                               separators=(",", ":")))
    print(f"OK {player['name']} : {len(summaries)} parties analysées dans le site, {len(games)} pour les ouvertures jouées.")
    return len(summaries)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--no-fetch", action="store_true")
    parser.add_argument("--max-minutes", type=float, default=None,
                        help="durée max de l'analyse Stockfish (reprend au prochain lancement)")
    parser.add_argument("--masters-minutes", type=float, default=20,
                        help="durée max des requêtes à l'explorateur lichess masters")
    parser.add_argument("--no-masters", action="store_true", help="sortie de théorie sur les lignes nommées")
    parser.add_argument("--stockfish", default=None, help="chemin du binaire Stockfish")
    parser.add_argument("--jobs", type=int, default=1, help="nombre de moteurs en parallèle")
    parser.add_argument("--joueur", default=None, help="ne traiter que ce joueur (pseudo)")
    args = parser.parse_args()

    everyone = players()
    todo_players = [p for p in everyone if not args.joueur or p["name"].lower() == args.joueur.lower()]
    if not todo_players:
        parser.error(f"joueur inconnu : {args.joueur} (voir OTHER_PLAYERS dans config.py)")

    games_of = {}
    for p in todo_players:
        if not args.no_fetch:
            print(f"Import chess.com : {p['name']}…")
            fetch.fetch_all(p["name"], p["raw"], p["since"], p["until"])
        games = [g for g in fetch.load_raw_games(p["raw"]) if keep(g, p["name"])]
        games.sort(key=lambda g: g.get("end_time", 0), reverse=True)  # les plus récentes d'abord
        games_of[p["name"]] = games

    # Une partie peut concerner deux joueurs suivis : une seule analyse, partagée.
    raws, users_of = {}, {}
    for name, games in games_of.items():
        for g in games:
            gid = fetch.game_id(g)
            raws.setdefault(gid, g)
            users_of.setdefault(gid, []).append(name)
    analyses = {}
    for gid in raws:
        a = analyze.load(gid, CACHE_DIR)
        if a is not None:
            analyses[gid] = a
    # d'abord les parties déjà analysées à compléter (coups voisins, difficulté : rapide), puis les nouvelles :
    # celles des autres joueurs (période bornée) avant l'historique du joueur principal, les plus récentes d'abord
    order = sorted(raws, key=lambda gid: config.USERNAME in users_of[gid])
    todo = ([(gid, raws[gid], users_of[gid]) for gid in order
             if gid in analyses and needs(raws[gid], analyses[gid], users_of[gid])]
            + [(gid, raws[gid], users_of[gid]) for gid in order if gid not in analyses])
    for name, games in games_of.items():
        n_new = sum(fetch.game_id(g) not in analyses for g in games)
        print(f"{name} : {len(games)} parties retenues, {n_new} à analyser.")
    print(f"{len(todo)} parties à analyser ou compléter.")

    if todo:
        path = args.stockfish or config.STOCKFISH_PATH or shutil.which("stockfish") or "/usr/games/stockfish"
        analyses.update(run_analysis(todo, path, args.jobs, args.max_minutes))

    masters = None
    if config.USE_MASTERS and not args.no_masters:
        print("Théorie des maîtres (explorateur lichess)…")
        masters = Masters(MASTERS_CACHE, config.MASTERS_MIN_GAMES,
                          deadline=time.time() + 60 * args.masters_minutes)

    print("Génération du site…")
    book = Book(ROOT / "pipeline" / "openings")
    try:
        for p in todo_players:
            write_site(p, games_of[p["name"]], analyses, masters, book)
    finally:
        if masters:
            masters.save()
            print(f"  {masters.requests} requêtes, {len(masters.cache)} positions en cache.")

    # liste des joueurs pour le sélecteur du site (ceux dont les données existent)
    listed = [{"name": p["name"], "slug": p["slug"], "since": p["since"], "until": p["until"]}
              for p in everyone if (p["out"] / "games.json").exists()]
    (OUT_DIR / "joueurs.json").write_text(json.dumps(listed))


if __name__ == "__main__":
    main()
