"""
Import des parties depuis l'API publique de chess.com (sans authentification).

Les parties brutes sont stockées par mois dans data/raw/AAAA-MM.json.
Un mois déjà téléchargé n'est plus redemandé, sauf les deux derniers
(le mois en cours et le précédent peuvent encore recevoir des parties).
Isoler l'import ici permettra d'ajouter lichess plus tard sans toucher au reste.
"""
import json
import time
import urllib.error
import urllib.request

HEADERS = {"User-Agent": "outil-perso-analyse-parties (python urllib)"}


def get_json(url, retries=4):
    """GET une URL et renvoie le JSON. Réessaie en cas de limite de débit (429)."""
    for attempt in range(retries):
        try:
            request = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(request, timeout=30) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            if error.code == 429 and attempt < retries - 1:
                time.sleep(10 * (attempt + 1))
                continue
            raise


def fetch_all(username, raw_dir, since=None, until=None):
    """
    Télécharge les archives mensuelles manquantes, de `since` à `until` inclus (« AAAA-MM »).
    Requêtes en série, jamais en parallèle.
    """
    raw_dir.mkdir(parents=True, exist_ok=True)
    user = username.lower()
    archives = get_json(f"https://api.chess.com/pub/player/{user}/games/archives")["archives"]
    recent = set(archives[-2:])
    for url in archives:
        year, month = url.split("/")[-2:]
        name = f"{year}-{month}"
        if (since and name < since) or (until and name > until):
            continue
        path = raw_dir / f"{name}.json"
        if path.exists() and url not in recent:
            continue
        print(f"  téléchargement {name}")
        games = get_json(url)["games"]
        path.write_text(json.dumps(games))
        time.sleep(1)  # politesse envers l'API


def load_raw_games(raw_dir):
    """Toutes les parties brutes, tous mois confondus, sans doublons (clé = url)."""
    games = {}
    for path in sorted(raw_dir.glob("*.json")):
        for game in json.loads(path.read_text()):
            games[game["url"]] = game
    return list(games.values())


def game_id(game):
    """Identifiant stable : la fin de l'URL chess.com."""
    return game["url"].rstrip("/").split("/")[-1]
