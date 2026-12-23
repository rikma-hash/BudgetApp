"""Promemoria serale: notifica "Hai registrato le spese di oggi?" sull'iPhone (web push).

Ogni dispositivo che attiva il promemoria (Impostazioni) lascia qui la sua "iscrizione" e l'ora scelta.
Il server, se a quell'ora oggi non c'è nessuna spesa registrata, manda la notifica (una volta al giorno).
Serve il Mac acceso a quell'ora; se si accende più tardi la manda solo entro LATE_HOURS ore.
Le chiavi (VAPID) si creano da sole al primo uso in data/vapid.json; le iscrizioni stanno in data/push.json.
"""

from __future__ import annotations

import base64
import datetime as dt
import json
from pathlib import Path

LATE_HOURS = 3
CLAIMS = {"sub": "mailto:budgetapp@example.com"}  # contatto richiesto dal protocollo: niente dati personali. Apple rifiuta "@localhost" (403 BadJwtToken)


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def keys(data: Path) -> dict:
    """Chiave privata (PEM) e pubblica (quella che serve al telefono per iscriversi)."""
    path = data / "vapid.json"
    if path.exists():
        return json.loads(path.read_text())
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    key = ec.generate_private_key(ec.SECP256R1())
    pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    pub = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    out = {"private": pem, "public": _b64(pub)}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(out))
    path.chmod(0o600)
    return out


def parse_time(text: str) -> dt.time:
    h, m = (int(x) for x in str(text).split(":")[:2])
    return dt.time(min(23, max(0, h)), min(59, max(0, m)))


def due(subs: list[dict], now: dt.datetime) -> list[dict]:
    """Le iscrizioni a cui tocca il promemoria adesso (non ancora mandato oggi, ora passata da poco)."""
    out = []
    today = now.date().isoformat()
    for s in subs:
        if s.get("last") == today:
            continue
        at = dt.datetime.combine(now.date(), parse_time(s.get("time", "21:00")))
        if at <= now < at + dt.timedelta(hours=LATE_HOURS):
            out.append(s)
    return out


def send(sub: dict, payload: dict, data: Path) -> int:
    """Manda una notifica. Restituisce il codice HTTP (404/410 = iscrizione scaduta, da togliere)."""
    from py_vapid import Vapid
    from pywebpush import WebPushException, webpush
    vapid = Vapid.from_pem(keys(data)["private"].encode())
    try:
        r = webpush({"endpoint": sub["endpoint"], "keys": sub["keys"]}, json.dumps(payload, ensure_ascii=False),
                    vapid_private_key=vapid, vapid_claims=dict(CLAIMS), ttl=6 * 3600, timeout=15)
        return getattr(r, "status_code", 201)
    except WebPushException as err:
        return getattr(err.response, "status_code", 0) or 0
    except Exception as err:  # rete, chiave… : non deve fermare gli altri né ripetersi ogni 20 secondi
        print("notifica non partita:", err)
        return 0


REMINDER = {"title": "Spese di oggi", "body": "Non hai ancora registrato spese oggi: tocca per aggiungerle.", "url": "/#add"}
REMINDER_EN = {"title": "Today's expenses", "body": "You haven't logged any expenses today: tap to add them.", "url": "/#add"}
TEST = {"title": "Promemoria attivo ✓", "body": "Riceverai questo avviso la sera, se quel giorno non hai registrato spese.", "url": "/#home"}
TEST_EN = {"title": "Reminder on ✓", "body": "You'll get this in the evening if you haven't logged any expenses that day.", "url": "/#home"}
