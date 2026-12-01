"""
Récit d'une partie, à la manière du résumé de chess.com : quel genre de partie
(domination, remontée, montagnes russes, nulle tranquille…), qui était mieux à la fin
de chaque phase, et le moment où la partie s'est décidée.

Tout se lit sur ma courbe de % de gain (wp[i] = mon % de gain après i demi-coups),
avec les seuils ci-dessous (en points de % de gain, formule lichess) :
    58 ≈ +0,9   « un peu mieux »
    70 ≈ +2,3   « net avantage »
    90 ≈ +6     « gagnant »
"""
SLIGHT, CLEAR, WINNING = 58, 70, 90
LEAD = 65          # zone « un camp mène » pour compter les renversements
DECIDED = 60       # le vainqueur ne repasse plus sous ce seuil après le moment décisif


def state(w):
    """Phrase courte décrivant la position, de mon point de vue."""
    if w >= WINNING:
        return "tu es gagnant"
    if w >= CLEAR:
        return "tu as un net avantage"
    if w >= SLIGHT:
        return "tu es un peu mieux"
    if w > 100 - SLIGHT:
        return "c'est équilibré"
    if w > 100 - CLEAR:
        return "l'adversaire est un peu mieux"
    if w > 100 - WINNING:
        return "l'adversaire a un net avantage"
    return "l'adversaire est gagnant"


def lead_changes(wp):
    """Nombre de fois où le camp qui mène nettement (≥ LEAD) change."""
    zones = [1 if w >= LEAD else -1 if w <= 100 - LEAD else 0 for w in wp]
    zones = [z for z in zones if z]
    return sum(1 for a, b in zip(zones, zones[1:]) if a != b)


def decisive_moment(wp, my_win):
    """Demi-coup après lequel le vainqueur ne repasse plus sous DECIDED, ou None."""
    side = [w if my_win else 100 - w for w in wp]
    if side[-1] < DECIDED:
        return None  # gagnée au temps ou sur abandon prématuré : pas de moment net
    last_below = max((i for i, w in enumerate(side) if w < DECIDED), default=None)
    return None if last_below is None else last_below + 1


def phase_of(ply, open_end, end_start):
    if ply <= open_end:
        return "opening"
    if ply <= end_start:
        return "middlegame"
    return "endgame"


PHASE_NAMES = {"opening": "l'ouverture", "middlegame": "le milieu de jeu", "endgame": "la finale"}


def build(wp, plies, result, reason, open_end, end_start, has_endgame, cfg):
    """
    wp : mon % de gain, longueur len(plies) + 1.
    plies : dicts avec "me", "loss", "label", "best".
    result : "W" / "D" / "L" ; reason : code chess.com de fin de partie.
    Renvoie {"type", "headline", "tags", "phases", "moment"}.
    """
    n = len(plies)
    tags = []
    tag = lambda k, t: tags.append({"k": k, "t": t})

    mistakes = [p for p in plies if p["loss"] >= cfg.MISTAKE]
    my_mistakes = sum(p["me"] for p in mistakes)
    opp_mistakes = len(mistakes) - my_mistakes
    swings = lead_changes(wp[1:])
    # après les premiers coups (l'éval de départ ne dit rien)
    body = wp[min(6, n):] or wp
    my_min, my_max = min(body), max(body)
    decisive = result in ("W", "L")
    my_win = result == "W"
    winner_min = (my_min if my_win else 100 - my_max) if decisive else None

    # --- genre de partie (un seul, le plus parlant) ---
    if result == "D":
        if my_max >= WINNING and wp[-1] < CLEAR:
            kind, head = "gachee", "Nulle : tu étais gagnant et tu as laissé filer."
        elif my_min <= 100 - WINNING and wp[-1] > 100 - CLEAR:
            kind, head = "sauvee", "Nulle arrachée : tu étais perdu et tu as sauvé le demi-point."
        elif swings >= 2:
            kind, head = "rebondissements", "Nulle après une partie pleine de rebondissements."
        elif my_min >= 100 - CLEAR and my_max <= CLEAR:
            kind, head = "nulle", "Nulle tranquille, sans grand déséquilibre."
        else:
            kind, head = "nulle", "Nulle après des hauts et des bas."
    elif winner_min >= 100 - SLIGHT:
        kind = "domination"
        head = "Domination : tu as mené de bout en bout." if my_win else "L'adversaire a dominé la partie de bout en bout."
    elif winner_min <= 100 - WINNING:
        kind = "remontee"
        head = ("Remontée : tu étais perdu et tu as retourné la partie." if my_win
                else "Victoire gâchée : tu étais gagnant et tu as perdu.")
    elif swings >= 3:
        kind, head = "montagnes", "Montagnes russes : l'avantage a changé de camp plusieurs fois."
    elif winner_min <= 100 - CLEAR:
        kind = "retournement"
        head = ("Retournement : l'adversaire avait un net avantage avant que tu prennes le dessus." if my_win
                else "Retournement : tu avais un net avantage avant que l'adversaire prenne le dessus.")
    else:
        kind = "serree"
        head = "Partie serrée jusqu'au moment décisif." if my_win else "Partie serrée, perdue sur le moment décisif."

    # --- étiquettes secondaires ---
    if decisive and n <= 50:
        tag("miniature", "Miniature (≤ 25 coups)")
    if swings >= 2 and kind not in ("montagnes", "rebondissements"):
        tag("rebondissements", f"{swings} renversements")
    if len(mistakes) >= 6:
        tag("tranchee", f"Très tranchée ({len(mistakes)} erreurs au total)")
    elif not mistakes and n >= 40:
        tag("propre", "Partie propre (aucune erreur des deux côtés)")
    if open_end < len(wp):
        w = wp[open_end]
        if w >= WINNING or w <= 100 - WINNING:
            tag("ouverture", "Décidée dès l'ouverture")
    if reason == "timeout" or reason == "timevsinsufficient":
        if result == "L" and wp[-1] >= CLEAR:
            tag("temps", "Perdue au temps en meilleure position")
        elif result == "W" and wp[-1] <= 100 - CLEAR:
            tag("temps", "Gagnée au temps en moins bonne position")
        else:
            tag("temps", "Fin au temps")
    if reason == "stalemate" and my_max >= WINNING:
        tag("pat", "Pat : gain envolé")
    elif reason == "stalemate" and my_min <= 100 - WINNING:
        tag("pat", "Sauvé par le pat")

    # --- la gaffe qui a tout changé ---
    turning = None
    for i, p in enumerate(plies, start=1):
        before = wp[i - 1] if p["me"] else 100 - wp[i - 1]
        after = wp[i] if p["me"] else 100 - wp[i]
        if before >= 100 - SLIGHT and after <= 100 - CLEAR and (turning is None or p["loss"] > turning["loss"]):
            turning = {"ply": i, "move": p["label"], "me": p["me"], "loss": p["loss"], "best": p["best"]}
    # « a tout changé » : le camp qui gaffe ne revient plus jamais à 50 % et perd
    if turning and decisive and turning["me"] == (not my_win):
        side_after = [w if turning["me"] else 100 - w for w in wp[turning["ply"]:]]
        if max(side_after) < 50:
            tag("gaffe", f"Gaffe décisive : {turning['move']}")
        else:
            turning = None
    else:
        turning = None

    # --- moment décisif ---
    moment = None
    if decisive:
        k = decisive_moment(wp, my_win)
        if k is not None and k <= n:
            p = plies[k - 1]
            ph = phase_of(k, open_end, end_start)
            moment = {"ply": k, "move": p["label"], "me": p["me"], "phase": ph, "loss": p["loss"], "best": p["best"]}
            tag("phase-" + ph, f"Décidée dans {PHASE_NAMES[ph]}")

    # --- récit par phase ---
    def fault(i, p):
        what = "gaffe" if round(p["loss"]) >= cfg.BLUNDER else "erreur"  # comme affiché
        who = ("ta " if p["me"] else "la ") if what == "gaffe" else ("ton " if p["me"] else "l'")
        return f"{who}{what}{'' if p['me'] else ' adverse'} {p['label']} (−{p['loss']:.0f} pts)"

    def phase_line(name, start, end):
        if end <= start:
            return None
        span = range(start + 1, end + 1)
        # pire faute de chaque camp dans la phase, dans l'ordre chronologique
        worst = {}
        for i in span:
            p = plies[i - 1]
            if p["loss"] >= cfg.MISTAKE and p["loss"] > worst.get(p["me"], (0, 0, None))[0]:
                worst[p["me"]] = (p["loss"], i, p)
        events = sorted(worst.values(), key=lambda e: e[1])
        others = sum(1 for i in span if plies[i - 1]["loss"] >= cfg.MISTAKE) - len(events)
        w_end = wp[end]
        txt = state(w_end)[0].upper() + state(w_end)[1:]
        if events:
            txt += ", après " + " puis ".join(fault(i, p) for _, i, p in events)
            if others:
                txt += f" (+{others} autre{'s' if others > 1 else ''} erreur{'s' if others > 1 else ''})"
        elif abs(w_end - wp[start]) < cfg.SIGNAL_THRESHOLD:
            txt += ", sans erreur notable"
        else:
            txt += f", au fil de petites imprécisions {'adverses' if w_end > wp[start] else 'de ta part'}"
        # avantage passager que l'état de fin de phase ne montre pas
        seg = wp[start:end + 1]
        if w_end >= 50 and min(seg) <= 100 - CLEAR:
            txt += f". L'adversaire a eu {'une position gagnante' if min(seg) <= 100 - WINNING else 'un net avantage'} en cours de route"
        elif w_end <= 50 and max(seg) >= CLEAR:
            txt += f". Tu as eu {'une position gagnante' if max(seg) >= WINNING else 'un net avantage'} en cours de route"
        return {"phase": name, "start": start, "end": end, "wp_end": round(w_end, 1), "text": txt + ".",
                "ply": events[0][1] if events else None}

    phases = [x for x in (
        phase_line("opening", 0, min(open_end, n)),
        phase_line("middlegame", min(open_end, n), end_start),
        phase_line("endgame", end_start, n) if has_endgame else None,
    ) if x]

    return {"type": kind, "headline": head, "tags": tags, "phases": phases, "moment": moment,
            "turning": turning, "swings": swings, "mistakes": [my_mistakes, opp_mistakes]}
