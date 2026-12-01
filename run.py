"""
Point d'entrée : importe, analyse, puis génère les données du site.

    python3 run.py                  # tout : import + analyse des nouvelles parties + site
    python3 run.py --no-fetch       # sans retélécharger
    python3 run.py --max-minutes 20 # arrête l'analyse après 20 min (reprend au prochain lancement)
    python3 run.py --no-masters     # sortie de théorie sur les lignes nommées seulement

Puis :  python3 -m http.server -d site 8000   et ouvrir http://localhost:8000
"""
import argparse
import json
import shutil
import time
from datetime import datetime, timezone
from pathlib import Path

import config
from pipeline import analyze, fetch, played, report
from pipeline.masters import Masters
from pipeline.openings import Book

ROOT = Path(__file__).parent
RAW_DIR = ROOT / "data" / "raw"
CACHE_DIR = ROOT / "data" / "analysis"
OUT_DIR = ROOT / "site" / "data"
MASTERS_CACHE = ROOT / "data" / "masters.json"


def keep(game):
    """Filtre : échecs standard, bonnes cadences, et je suis bien un des deux joueurs."""
    me = config.USERNAME.lower()
    return (game.get("rules") == "chess"
            and game.get("time_class") in config.TIME_CLASSES
            and (game.get("rated") or not config.RATED_ONLY)
            and me in (game["white"]["username"].lower(), game["black"]["username"].lower())
            and "pgn" in game)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--no-fetch", action="store_true")
    parser.add_argument("--max-minutes", type=float, default=None,
                        help="durée max de l'analyse Stockfish (reprend au prochain lancement)")
    parser.add_argument("--masters-minutes", type=float, default=20,
                        help="durée max des requêtes à l'explorateur lichess masters")
    parser.add_argument("--no-masters", action="store_true", help="sortie de théorie sur les lignes nommées")
    parser.add_argument("--stockfish", default=None, help="chemin du binaire Stockfish")
    args = parser.parse_args()

    if not args.no_fetch:
        print("Import chess.com…")
        fetch.fetch_all(config.USERNAME, RAW_DIR, config.SINCE)

    games = [g for g in fetch.load_raw_games(RAW_DIR) if keep(g)]
    games.sort(key=lambda g: g.get("end_time", 0), reverse=True)  # les plus récentes d'abord
    analyses = {}
    for g in games:
        a = analyze.load(fetch.game_id(g), CACHE_DIR)
        if a is not None:
            analyses[fetch.game_id(g)] = a
    # d'abord les parties déjà analysées à qui il manque les coups voisins (rapide), puis les nouvelles
    todo = ([g for g in games if fetch.game_id(g) in analyses
             and report.missing_near(g, analyses[fetch.game_id(g)], config)]
            + [g for g in games if fetch.game_id(g) not in analyses])
    print(f"{len(games)} parties retenues, {len(games) - len(analyses)} à analyser.")

    if todo:
        path = args.stockfish or config.STOCKFISH_PATH or shutil.which("stockfish") or "/usr/games/stockfish"
        engine = analyze.open_engine(path, config.ENGINE_THREADS, config.ENGINE_HASH_MB)
        start = time.time()
        try:
            for k, g in enumerate(todo, start=1):
                if args.max_minutes and time.time() - start > 60 * args.max_minutes:
                    print("Limite de temps atteinte, la suite au prochain lancement.")
                    break
                gid = fetch.game_id(g)
                a = analyses.get(gid) or analyze.analyse_pgn(engine, g["pgn"], config.ENGINE_DEPTH)
                missing = report.missing_near(g, a, config)
                if missing:
                    a.setdefault("near", {}).update(
                        analyze.near_moves(engine, g["pgn"], missing, config.ENGINE_DEPTH))
                a.setdefault("near", {})
                analyze.save(gid, a, CACHE_DIR)
                analyses[gid] = a
                elapsed = time.time() - start
                print(f"  {k}/{len(todo)}  ({elapsed / k:.1f} s/partie, reste ~{elapsed / k * (len(todo) - k) / 60:.0f} min)")
        finally:
            engine.quit()

    masters = None
    if config.USE_MASTERS and not args.no_masters:
        print("Théorie des maîtres (explorateur lichess)…")
        masters = Masters(MASTERS_CACHE, config.MASTERS_MIN_GAMES,
                          deadline=time.time() + 60 * args.masters_minutes)

    print("Génération du site…")
    book = Book(ROOT / "pipeline" / "openings")
    (OUT_DIR / "games").mkdir(parents=True, exist_ok=True)
    summaries = []
    n_masters = 0
    try:
        for g in games:
            gid = fetch.game_id(g)
            analysis = analyses.get(gid)
            if analysis is None:
                continue  # pas encore analysée
            masters_exit = masters.exit_ply(g["pgn"]) if masters else None
            n_masters += masters_exit is not None
            summary, detail = report.build(g, analysis, book, config, gid, masters_exit)
            summaries.append(summary)
            (OUT_DIR / "games" / f"{gid}.json").write_text(json.dumps(detail))
    finally:
        if masters:
            masters.save()
    if masters:
        print(f"  {masters.requests} requêtes, {len(masters.cache)} positions en cache ; "
              f"{n_masters}/{len(summaries)} parties sur la théorie des maîtres, les autres sur les lignes nommées.")

    meta = {
        "username": config.USERNAME,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="minutes"),
        "thresholds": {k: getattr(config, k) for k in
                       ("INACCURACY", "MISTAKE", "BLUNDER", "SIGNAL_THRESHOLD", "OPENING_END_PLY",
                        "ZEITNOT_PCT", "MISCLICK_MIN_WP", "MISCLICK_MAX_WP_AFTER", "MISCLICK_ALT_MAX_LOSS",
                        "MASTERS_MIN_GAMES", "ENGINE_DEPTH")},
    }
    (OUT_DIR / "games.json").write_text(json.dumps({"meta": meta, "games": summaries}))
    # premiers coups de toutes les parties, même non analysées (onglet Construire)
    (OUT_DIR / "played.json").write_text(json.dumps(played.build(games, config.USERNAME), separators=(",", ":")))
    print(f"OK : {len(summaries)} parties analysées dans le site, {len(games)} pour les ouvertures jouées.")


if __name__ == "__main__":
    main()
