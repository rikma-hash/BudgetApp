"""Server locale della mini-app spese.

Avvio:  uv run uvicorn server.main:app --host 0.0.0.0 --port 8765
Variabili:  BUDGET_XLSX (percorso del file), BUDGET_AI (cli|api|off)
"""

from __future__ import annotations

import datetime as dt
import ipaddress
import json
import re
import shutil
import os
import subprocess
import sys
import threading
import time
from typing import Any
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import advisor
from . import importer
from . import excel as X
from . import trips as T
from . import recurring as R
from . import reminders as P
from .updater import Updater, RESTART_CODE
from .suggest import Suggester, ask_text, claude_cli, AI_MODE, context as user_context

ROOT = Path(__file__).resolve().parent.parent
XLSX = Path(os.environ.get("BUDGET_XLSX", ROOT / "test" / "Budget_copia.xlsx")).expanduser()
DATA = Path(os.environ.get("BUDGET_DATA", ROOT / "data"))
BACKUPS = Path(os.environ.get("BUDGET_BACKUPS", ROOT / "backups"))
PENDING = DATA / "pending.json"
DONE = DATA / "done_ids.json"
RECURRING = DATA / "recurring.json"
SAVES = DATA / "salvataggi.json"                 # ultimo salvataggio dell'app: numero, ora, quante spese
APP_COPY = BACKUPS / "ultimo-salvataggio-app.xlsx"  # copia del file subito dopo l'ultimo salvataggio dell'app

lock = threading.RLock()
updater = Updater(ROOT, DATA)
suggester = Suggester(DATA / "learned.json")
_cache: dict = {"mtime": None, "wb": None}


_json_lock = threading.Lock()  # due salvataggi insieme (es. profilo da iPhone e Mac) rovinavano il file


def _read_json(path: Path, default):
    if not path.exists():
        return default
    text = path.read_text()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        # file rovinato da una vecchia scrittura doppia: tengo la parte valida all'inizio
        try:
            return json.JSONDecoder().raw_decode(text.strip())[0]
        except json.JSONDecodeError:
            return default


def _write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with _json_lock:
        tmp = path.with_name(f"{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")  # file temporaneo tutto suo
        tmp.write_text(json.dumps(value, ensure_ascii=False, indent=1))
        tmp.replace(path)


def workbook():
    """Workbook in cache, ricaricato se il file è cambiato (es. modificato da Excel)."""
    mtime = XLSX.stat().st_mtime
    if _cache["mtime"] != mtime:
        wb = X.load(XLSX)
        problem = None if X.TEMPLATE in wb.sheetnames else (
            "Il file Excel sembra tornato a una versione vecchia (manca il foglio _Modello). "
            "Di solito succede quando Excel salva una copia rimasta aperta: chiudi Excel e chiedi di ripristinarlo.")
        back = _went_back(wb)
        if back and not problem:
            problem = ("Il file Excel è tornato a una versione vecchia (di solito Excel ha salvato una copia rimasta aperta). "
                       "Finché non scegli cosa fare, le spese nuove restano in attesa.")
        _cache.update(mtime=mtime, wb=wb, problem=problem, went_back=back)
        suggester.load_history(X.history(wb), known_categories(wb))
    return _cache["wb"]


class FileWentBack(X.ExcelLocked):
    """Il file è tornato a una versione più vecchia dell'ultimo salvataggio dell'app: non ci scrivo sopra."""


WENT_BACK_MSG = "Il file Excel è tornato a una versione vecchia: apri l'app e scegli cosa fare"


def _went_back(wb) -> dict | None:
    rec = _read_json(SAVES, {})
    if not rec.get("count"):
        return None  # l'app non ha ancora salvato con il controllo
    have = X.save_count(wb)
    if have is not None:
        back = have < rec["count"]
    else:  # numero sparito (file rifatto da un altro programma): guardo se mancano spese
        back = X.expense_rows(wb) < rec.get("rows", 0)
    return {"time": rec.get("time"), "file": have, "app": rec["count"]} if back else None


def save_file(wb) -> None:
    """Salva come X.save, ma prima controlla che il file non sia tornato indietro e poi segna il numero del salvataggio."""
    if _cache.get("went_back"):
        raise FileWentBack(str(XLSX))
    n = max(_read_json(SAVES, {}).get("count") or 0, X.save_count(wb) or 0) + 1
    X.set_save_count(wb, n)
    X.save(wb, XLSX, BACKUPS)
    try:
        shutil.copy2(XLSX, APP_COPY)
    except OSError as err:
        print("copia dell'ultimo salvataggio:", err)
    _write_json(SAVES, {"count": n, "time": dt.datetime.now().isoformat(timespec="seconds"), "rows": X.expense_rows(wb)})


def current_sheet(wb, day: dt.date | None = None):
    ws = X.sheet_for(wb, day or dt.date.today())
    return ws if ws is not None and X.is_new_layout(ws) else None


def known_categories(wb, day: dt.date | None = None) -> list[str]:
    ws = current_sheet(wb, day) or (wb[X.TEMPLATE] if X.TEMPLATE in wb.sheetnames else None)
    if ws is None:
        return []
    return [c for c, _ in X.categories(ws)]


def _invalidate():
    _cache["mtime"] = None


def write(fn):
    """Esegue una modifica sul workbook e salva; in ogni caso la cache viene ricaricata dal file."""
    with lock:
        if X.is_locked(XLSX):
            raise HTTPException(409, "Il file è aperto in Excel sul Mac: chiudilo e riprova")
        try:
            wb = workbook()
            result = fn(wb)
            save_file(wb)
            return result
        except FileWentBack:
            raise HTTPException(409, WENT_BACK_MSG)
        except X.ExcelLocked:
            raise HTTPException(409, "Il file è aperto in Excel sul Mac: chiudilo e riprova")
        except X.RowChanged:
            raise HTTPException(409, "Il file è cambiato nel frattempo: ricarica e riprova")
        except (KeyError, ValueError) as err:
            raise HTTPException(400, str(err).strip("'"))
        finally:
            _invalidate()


# ---------- scrittura (con coda se Excel è aperto) ----------

class Repeat(BaseModel):
    every: int = Field(default=1, ge=1, le=99)
    unit: str = Field(default="month", pattern="^(day|week|month|year)$")
    days: list[int] = []  # solo "settimana": 0 = lunedì … 6 = domenica
    end: str = Field(default="never", pattern="^(never|date|count)$")
    until: dt.date | None = None
    count: int | None = Field(default=None, ge=1, le=999)


class Expense(BaseModel):
    id: str
    date: dt.date
    description: str = Field(min_length=1)
    amount: float = Field(gt=0)
    category: str = Field(min_length=1)
    note: str | None = None
    new_category_budget: float | None = None  # valorizzato = "crea la categoria se manca"
    split: int = Field(default=1, ge=1, le=24)  # >1 = spesa divisa in rate uguali, una per mese
    repeat: Repeat | None = None  # pagamento che si ripete: questa è la prima volta, le altre entrano da sole


def _add_months(day: dt.date, n: int) -> dt.date:
    y, m = divmod(day.month - 1 + n, 12)
    first = dt.date(day.year + y, m + 1, 1)
    last = ((first.replace(day=28) + dt.timedelta(days=4)).replace(day=1) - dt.timedelta(days=1)).day
    return first.replace(day=min(day.day, last))


def installments(e: Expense) -> list[tuple[dt.date, str, float, str | None]]:
    """(data, descrizione, importo, nota) di ogni rata; l'ultima prende i centesimi che avanzano."""
    if e.repeat is not None:
        return [(e.date, e.description.strip(), e.amount, R.note({**e.repeat.model_dump(), "note": e.note}))]
    if e.split <= 1:
        return [(e.date, e.description.strip(), e.amount, e.note)]
    part = round(e.amount / e.split, 2)
    out = []
    for i in range(e.split):
        amount = part if i < e.split - 1 else round(e.amount - part * (e.split - 1), 2)
        note = f"Rata {i + 1} di {e.split} · totale {e.amount:.2f} €".replace(".", ",") + (f" · {e.note}" if e.note else "")
        out.append((_add_months(e.date, i), f"{e.description.strip()} ({i + 1}/{e.split})", amount, note))
    return out


def _apply(e: Expense) -> dict:
    wb = workbook()
    try:  # qualunque errore: la cache (già modificata in memoria) viene scartata
        ws, _ = X.ensure_month(wb, e.date)
        known = [c for c, _ in X.categories(ws)]
        if not X.canonical(e.category, known):
            if e.new_category_budget is None:
                raise HTTPException(400, f"Categoria '{e.category}' inesistente")
            X.add_category(wb, e.category.strip(), e.new_category_budget, ws)
        for i, (day, desc, amount, note) in enumerate(installments(e)):
            # nei mesi dopo la categoria può mancare (es. creata ora): la aggiungo senza budget
            X.ensure_category(wb, X.ensure_month(wb, day)[0], e.category.strip())
            r = X.append_expense(wb, day, desc, amount, e.category, note)
            info = r if i == 0 else info
        info = {**info, "split": e.split}
        save_file(wb)
    finally:
        _invalidate()
    if e.repeat is not None:
        rules = _read_json(RECURRING, [])
        if not any(r["id"] == e.id for r in rules):
            rules.append({"id": e.id, "name": e.description.strip(), "amount": e.amount, "category": info["category"],
                          "note": e.note or None, "start": e.date.isoformat(),
                          **json.loads(e.repeat.model_dump_json()), "last": e.date.isoformat(),
                          "created": dt.date.today().isoformat()})
            _write_json(RECURRING, rules)
    suggester.learn(e.description, info["category"])
    return info


def _flush_pending() -> int:
    with lock:
        pending = _read_json(PENDING, [])
        if not pending or X.is_locked(XLSX):
            return len(pending)
        done = set(_read_json(DONE, []))
        left = []
        for raw in pending:
            e = Expense(**raw)
            if e.id in done:
                continue
            try:
                _apply(e)
                done.add(e.id)
            except X.ExcelLocked:
                left.append(raw)
            except Exception as err:  # spesa non valida: la teniamo da parte per non perderla
                raw["error"] = str(err)
                _write_json(DATA / "failed.json", _read_json(DATA / "failed.json", []) + [raw])
        _write_json(PENDING, left)
        _write_json(DONE, sorted(done)[-2000:])
        return len(left)


def _auto_names() -> set[str] | None:
    """Abbonamenti da inserire in automatico (nomi in minuscolo). Nel profilo: lista di nomi; True = tutti."""
    v = _read_json(PROFILE, {}).get("auto_subs", [])
    if v is True:
        return None
    return {str(n).casefold() for n in v} if isinstance(v, list) else set()


def _auto_subscriptions() -> list[dict]:
    """Abbonamenti programmati scelti dall'utente → spese del mese, quando arriva il loro giorno."""
    only = _auto_names()
    if only is not None and not only:
        return []
    with lock:
        if X.is_locked(XLSX):
            return []
        wb = workbook()
        ws = X.sheet_for(wb, dt.date.today())
        today = dt.date.today()
        if ws is None or not any(not s["done"] and s["day"] <= today.day and (only is None or s["name"].casefold() in only)
                                 for s in X.subscriptions(ws)):
            return []  # niente da fare: non tocco il file
        added = write(lambda w: X.apply_subscriptions(w, today, only))
    if added:
        print("abbonamenti inseriti:", added)
        log = _read_json(DATA / "subs_log.json", [])
        _write_json(DATA / "subs_log.json", (log + added)[-50:])
    return added


def _auto_recurring() -> list[dict]:
    """Pagamenti che si ripetono → spese, quando arriva il loro giorno (anche più volte se erano rimaste indietro)."""
    today = dt.date.today()
    with lock:
        rules = _read_json(RECURRING, [])
        todo = [(r, R.due(r, today)) for r in rules]
        todo = [(r, days) for r, days in todo if days]
        if not todo or X.is_locked(XLSX):
            return []
        added = []

        def do(wb):
            for r, days in todo:
                for day in days:
                    ws, _ = X.ensure_month(wb, day)
                    cat = X.ensure_category(wb, ws, r["category"])
                    X.append_expense(wb, day, r["name"], r["amount"], cat, R.note(r))
                    added.append({"name": r["name"], "amount": r["amount"], "date": day.isoformat(), "sheet": ws.title})
        try:
            write(do)
        finally:
            _invalidate()
        for r, days in todo:
            r["last"] = days[-1].isoformat()
        _write_json(RECURRING, rules)
    print("pagamenti ripetuti inseriti:", added)
    return added


def _update_and_restart(force: bool = False) -> dict:
    """Controlla GitHub; se ha installato una versione nuova, spegne il server (avvia.py lo riaccende)."""
    with lock:  # niente scritture sul file Excel a metà aggiornamento
        r = updater.check(_read_json(PROFILE, {}), force)
    if r.get("updated"):
        print("aggiornamento installato:", r["latest"], "· riavvio")
        threading.Timer(1.5, lambda: os._exit(RESTART_CODE)).start()  # il tempo di rispondere all'app
    return r


PUSH = DATA / "push.json"


def _spent_today(day: dt.date) -> bool:
    """C'è almeno una spesa con la data di oggi (mese, viaggi o in attesa)?"""
    iso = day.isoformat()
    with lock:
        wb = workbook()
        ws = X.sheet_for(wb, day)
        if ws is not None and any(t["date"] == iso for t in X.transactions(ws)):
            return True
        if any(t["date"] == iso for s in T.trip_sheets(wb) for t in T.transactions(s)):
            return True
    return any(p.get("date") == iso for p in _read_json(PENDING, []))


def _reminders(now: dt.datetime | None = None) -> int:
    """Manda il promemoria serale a chi tocca. Restituisce quanti ne ha mandati."""
    now = now or dt.datetime.now()
    subs = _read_json(PUSH, [])
    todo = P.due(subs, now)
    if not todo:
        return 0
    spent = _spent_today(now.date())
    sent, gone = 0, set()
    for sub in todo:
        sub["last"] = now.date().isoformat()  # una volta al giorno, anche se hai già speso
        if spent:
            continue
        code = P.send(sub, P.REMINDER_EN if sub.get("lang") == "en" else P.REMINDER, DATA)
        if code in (404, 410):
            gone.add(sub["endpoint"])
        elif 200 <= code < 300:
            sent += 1
    with lock:
        cur = {x["endpoint"]: x for x in _read_json(PUSH, [])}
        for sub in todo:
            if sub["endpoint"] in cur:
                cur[sub["endpoint"]]["last"] = sub["last"]
        _write_json(PUSH, [x for e, x in cur.items() if e not in gone])
    return sent


def _worker():
    last_subs = 0.0
    next_update = time.time() + 120  # primo controllo 2 minuti dopo l'avvio, poi ogni 6 ore
    while True:
        try:
            for p in X.snapshot(XLSX, BACKUPS, dt.date.today()):
                print("copia di sicurezza:", p.name)
        except Exception as err:
            print("copia di sicurezza:", err)
        try:
            _flush_pending()
        except Exception as err:
            print("flush:", err)
        try:
            if _reminders():
                print("promemoria serale mandato")
        except Exception as err:
            print("promemoria:", err)
        if time.time() - last_subs > 1800:  # ogni mezz'ora
            last_subs = time.time()
            try:
                _auto_subscriptions()
            except Exception as err:
                print("abbonamenti:", err)
            try:
                _auto_recurring()
            except Exception as err:
                print("pagamenti ripetuti:", err)
        if time.time() > next_update:
            next_update = time.time() + 6 * 3600
            try:
                _update_and_restart()
            except Exception as err:
                print("aggiornamento:", err)
                updater._save(result=f"controllo non riuscito ({dt.datetime.now():%d/%m %H:%M}): {str(err)[:120]}")
        time.sleep(20)


# ---------- API ----------

app = FastAPI(title="Budget")
app.add_middleware(GZipMiddleware, minimum_size=1000)  # pagina, script e dati compressi: circa un terzo del peso

# Il server ascolta su tutte le interfacce, ma risponde solo al Mac stesso e ai dispositivi Tailscale
ALLOWED_NETS = [ipaddress.ip_network(n) for n in ("127.0.0.0/8", "::1/128", "100.64.0.0/10", "fd7a:115c:a1e0::/48")]


@app.middleware("http")
async def only_tailnet(request: Request, call_next):
    try:
        ip = ipaddress.ip_address(request.client.host if request.client else "")
    except ValueError:
        return PlainTextResponse("Accesso consentito solo dalla rete Tailscale", status_code=403)
    if not any(ip in net for net in ALLOWED_NETS):
        return PlainTextResponse("Accesso consentito solo dalla rete Tailscale", status_code=403)
    response = await call_next(request)
    if not request.url.path.startswith("/api/"):
        # il telefono deve sempre ricontrollare pagina, script e stili: niente versioni vecchie mischiate
        response.headers.setdefault("Cache-Control", "no-cache")  # "/" e sw.js hanno già no-store
    return response


@app.on_event("startup")
def _start():
    threading.Thread(target=_worker, daemon=True).start()


@app.get("/api/state")
def state(day: dt.date | None = None):
    day = day or dt.date.today()
    with lock:
        wb = workbook()
        ws = current_sheet(wb, day)
        summary = X.summary(ws) if ws else {"sheet": None, "categories": [
            {"category": c, "budget": 0, "weeks": [0] * 5, "total": 0, "left": 0} for c in known_categories(wb, day)],
            "budget": 0, "total": 0}
        recent = sorted(X.transactions(ws), key=lambda t: (t["date"] or "", t["row"]), reverse=True) if ws else []
        return {
            "today": day.isoformat(),
            "week": X.week_of(day),
            "summary": summary,
            "recent": recent[:30],
            "due": _due(wb, ws) if ws else [],
            "descriptions": suggester.descriptions(),
            "pending": len(_read_json(PENDING, [])),
            "excel_open": X.is_locked(XLSX),
            "ai": {"mode": AI_MODE, "available": AI_MODE == "api" or bool(claude_cli())},
            "file": XLSX.name,
            "problem": _cache.get("problem"),
            "went_back": _cache.get("went_back"),
        }


@app.post("/api/file/restore")
def file_restore():
    """Rimette la copia fatta subito dopo l'ultimo salvataggio dell'app. Il file di adesso resta in backups/."""
    with lock:
        if X.is_locked(XLSX):
            raise HTTPException(409, "Il file è aperto in Excel sul Mac: chiudilo (Cmd+Q) e riprova")
        if not APP_COPY.exists():
            raise HTTPException(404, "Non trovo la copia dell'ultimo salvataggio dell'app: ripristina da backups/")
        stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
        shutil.copy2(XLSX, BACKUPS / f"{XLSX.stem}-tornato-indietro-{stamp}{XLSX.suffix}")
        tmp = XLSX.with_name(XLSX.stem + ".tmp" + XLSX.suffix)
        shutil.copy2(APP_COPY, tmp)
        tmp.replace(XLSX)
        _invalidate()
        workbook()
    _flush_pending()
    return {"status": "ok"}


@app.post("/api/file/keep")
def file_keep():
    """Il file com'è va bene (es. l'hai cambiato tu in Excel): da qui in poi si riparte da questa versione."""
    with lock:
        wb = workbook()
        _write_json(SAVES, {"count": X.save_count(wb) or 0, "time": dt.datetime.now().isoformat(timespec="seconds"),
                            "rows": X.expense_rows(wb)})
        _invalidate()
        workbook()
    _flush_pending()
    return {"status": "ok"}


# ---------- promemoria serale (notifiche) ----------

class PushSub(BaseModel):
    subscription: dict[str, Any]
    time: str = "21:00"
    lang: str = "it"


class PushEndpoint(BaseModel):
    endpoint: str


@app.get("/api/push/key")
def push_key():
    return {"key": P.keys(DATA)["public"]}


@app.post("/api/push/subscribe")
def push_subscribe(body: PushSub):
    sub = body.subscription
    if not str(sub.get("endpoint", "")).startswith("https://") or not isinstance(sub.get("keys"), dict):
        raise HTTPException(400, "Iscrizione non valida")
    P.parse_time(body.time)
    with lock:
        subs = [x for x in _read_json(PUSH, []) if x["endpoint"] != sub["endpoint"]]
        old = next((x for x in _read_json(PUSH, []) if x["endpoint"] == sub["endpoint"]), {})
        subs.append({"endpoint": sub["endpoint"], "keys": sub["keys"], "time": body.time, "lang": body.lang,
                     "last": old.get("last"), "created": old.get("created") or dt.date.today().isoformat()})
        _write_json(PUSH, subs)
    return {"status": "ok"}


@app.post("/api/push/unsubscribe")
def push_unsubscribe(body: PushEndpoint):
    with lock:
        _write_json(PUSH, [x for x in _read_json(PUSH, []) if x["endpoint"] != body.endpoint])
    return {"status": "ok"}


@app.post("/api/push/test")
def push_test(body: PushEndpoint):
    sub = next((x for x in _read_json(PUSH, []) if x["endpoint"] == body.endpoint), None)
    if sub is None:
        raise HTTPException(404, "Promemoria non attivo su questo dispositivo")
    code = P.send(sub, P.TEST_EN if sub.get("lang") == "en" else P.TEST, DATA)
    if not 200 <= code < 300:
        raise HTTPException(502, f"La notifica non è partita (codice {code}): riprova o spegni e riaccendi il promemoria")
    return {"status": "ok"}


class SuggestIn(BaseModel):
    description: str
    ai: bool = False
    date: dt.date | None = None
    trip: str | None = None  # spesa di un viaggio: suggerisco tra le categorie del viaggio


# Categoria del mese (o parola nella descrizione) → pezzi del nome delle categorie dei viaggi, in ordine di preferenza.
# Le categorie dei viaggi hanno nomi diversi ("Cibo Ristorazione", "Trasporto Locale"…): così il suggerimento
# del mese diventa quello giusto nel viaggio.
TRIP_MAP = [
    (("spesa", "supermerc"), ("cibo spesa", "spesa", "cibo")),
    (("mensa", "fast food", "ristor", "bar", "caff"), ("ristor", "cibo")),
    (("trasport",), ("trasporto locale", "trasport")),
    (("svago",), ("intratten", "attivit", "svago")),
    (("abbigliam", "cura personale", "regal", "casa"), ("shopping", "personale")),
    (("commission", "varie"), ("imprevist", "commission")),
    (("affitto",), ("alloggio",)),
]
TRIP_WORDS = [  # parole tipiche dei viaggi che i mesi non conoscono
    (r"\b(hotel|airbnb|hostel|ostello|booking|b&b|bnb|alloggio|appartamento)\b", ("alloggio",)),
    (r"\b(volo|aereo|ryanair|easyjet|wizz|lufthansa|ita airways|vueling|flixbus|blablacar)\b", ("trasporto principale", "trasport")),
    (r"\b(metro|tram|bus|autobus|taxi|uber|bolt|navetta|monopattino|bici)\b", ("trasporto locale", "trasport")),
    (r"\b(museo|mostra|tour|ingresso|biglietto museo|concerto|escursione)\b", ("intratten", "attivit", "svago")),
    (r"\b(souvenir|regalo|magnete|cartolina)\b", ("shopping", "personale")),
]


def _trip_pick(known: list[str], roots) -> str | None:
    for r in roots:
        for k in known:
            if r in k.casefold():
                return k
    return None


def _trip_suggest(description: str, trip: str) -> dict:
    with lock:
        wb = workbook()
        known = [c for c, _ in T.categories(T.get(wb, trip))]
        history = [t for ws in T.trip_sheets(wb) for t in T.transactions(ws)]
        month_known = known_categories(wb)
    scores: dict[str, tuple[float, str]] = {}

    def add(cat, score, source):
        if cat and (cat not in scores or score > scores[cat][0]):
            scores[cat] = (round(score, 2), source)

    # 1) come le hai già messe nei viaggi (stessa descrizione o simile), più le correzioni ricordate
    ts = Suggester(DATA / "learned_trips.json")
    ts.load_history(history, known)
    for c in ts.suggest(description, known, use_ai=False)["suggestions"]:
        if not c["new"]:
            add(c["category"], c["score"], c["source"])
    # 2) parole tipiche dei viaggi
    key = description.casefold()
    for pattern, roots in TRIP_WORDS:
        if re.search(pattern, key):
            add(_trip_pick(known, roots), 0.88, "parole chiave")  # nei viaggi contano più delle abitudini del mese
    # 3) il suggerimento delle spese del mese, tradotto nelle categorie del viaggio
    for m in suggester.suggest(description, month_known, use_ai=False)["suggestions"]:
        mc = m["category"].casefold()
        for month_roots, trip_roots in TRIP_MAP:
            if any(r in mc for r in month_roots):
                add(_trip_pick(known, trip_roots), m["score"] * 0.9, "dal mese")
                break
    ranked = sorted(({"category": c, "score": v[0], "source": v[1], "new": False} for c, v in scores.items()),
                    key=lambda x: -x["score"])[:3]
    return {"description": description, "suggestions": ranked, "ai_used": False}


@app.post("/api/suggest")
def suggest(body: SuggestIn):
    if body.trip:
        return _trip_suggest(body.description, body.trip)
    with lock:
        known = known_categories(workbook(), body.date)
    return suggester.suggest(body.description, known, use_ai=body.ai)


@app.post("/api/expenses")
def add_expense(e: Expense):
    with lock:
        if e.id in set(_read_json(DONE, [])):
            return {"status": "duplicate"}
        if X.is_locked(XLSX):
            _write_json(PENDING, _read_json(PENDING, []) + [json.loads(e.model_dump_json())])
            return {"status": "queued", "reason": "Excel è aperto: la scrivo appena lo chiudi"}
        try:
            info = _apply(e)
        except FileWentBack:
            _write_json(PENDING, _read_json(PENDING, []) + [json.loads(e.model_dump_json())])
            return {"status": "queued", "reason": "Il file Excel è tornato indietro: la scrivo dopo che scegli cosa fare (avviso in cima)"}
        except X.ExcelLocked:
            _write_json(PENDING, _read_json(PENDING, []) + [json.loads(e.model_dump_json())])
            return {"status": "queued", "reason": "Excel è aperto: la scrivo appena lo chiudi"}
        _write_json(DONE, sorted(set(_read_json(DONE, [])) | {e.id})[-2000:])
    added = []
    if e.repeat is not None:
        try:
            added = _auto_recurring()  # volte già passate (data d'inizio indietro nel tempo)
        except Exception as err:
            print("pagamenti ripetuti:", err)
    return {"status": "saved", **info, "repeat_added": len(added)}


class BudgetIn(BaseModel):
    category: str
    budget: float = Field(ge=0)
    date: dt.date | None = None


@app.put("/api/budget")
def set_budget(body: BudgetIn):
    def change(wb):
        ws, _ = X.ensure_month(wb, body.date or dt.date.today())
        X.set_budget(ws, body.category, body.budget)
    write(change)
    return {"status": "ok"}


# ---------- storico mesi ----------

def _first_of_next_month(day: dt.date) -> dt.date:
    return (day.replace(day=28) + dt.timedelta(days=4)).replace(day=1)


@app.get("/api/months")
def months():
    with lock:
        wb = workbook()
        today = dt.date.today()
        cur = X.sheet_for(wb, today)
        nxt = _first_of_next_month(today)
        nxt_sheet = X.sheet_for(wb, nxt)
        future = {m["sheet"] for m in X.year(wb)["months"] if m["future"]}
        return {
            "months": [{"sheet": ws.title, "editable": X.is_new_layout(ws), "future": ws.title in future}
                       for ws in X.month_sheets(wb)],
            "current": cur.title if cur is not None else None,
            "this": {"label": X.MONTHS[today.month - 1], "date": today.isoformat()},  # per un file nuovo senza mesi
            "next": {"sheet": nxt_sheet.title if nxt_sheet is not None else None,
                     "label": X.MONTHS[nxt.month - 1], "date": nxt.isoformat()},
        }


@app.post("/api/months/add")
def add_month():
    """Crea il foglio del mese dopo l'ultimo (con entrate, budget e abbonamenti copiati dall'ultimo mese)."""
    out = {}

    def do(wb):
        day = X.next_month_day(wb)
        ws, created = X.ensure_month(wb, day)
        out.update(sheet=ws.title, created=created, date=day.isoformat())
    write(do)
    return {"status": "ok", **out}


@app.get("/api/month")
def month(sheet: str):
    with lock:
        wb = workbook()
        if sheet not in wb.sheetnames or not X.header_row(wb[sheet]):
            raise HTTPException(404, "Mese non trovato")
        ws = wb[sheet]
        txs = sorted(X.transactions(ws), key=lambda t: (t["date"] or "", t["row"]), reverse=True)
        return {"summary": X.summary(ws), "transactions": txs,
                "categories": [c for c, _ in X.budget_table(ws)], "planned": _planned(wb, ws), "due": _due(wb, ws)}


def _due(wb, ws) -> list[dict]:
    """Pagamenti fissi del mese non ancora registrati: abbonamenti e volte future dei pagamenti ripetuti.
    (L'affitto lo aggiunge l'app: è la sua categoria ancora a zero.) Un abbonamento risulta pagato se una spesa
    del mese contiene il suo nome, anche con un importo diverso."""
    planned = _planned(wb, ws)
    out = [{"name": p["description"], "category": p["category"], "amount": p["amount"], "date": p["date"]} for p in planned]
    if not X.is_new_layout(ws):
        return out
    names = [str(t["description"] or "").casefold() for t in X.transactions(ws)]
    rules = {str(r["name"]).casefold() for r in _read_json(RECURRING, [])}
    cat = X.canonical("Abbonamenti", [c for c, _ in X.budget_table(ws)]) or "Abbonamenti"
    for s in X.subscriptions(ws):
        key = s["name"].casefold()
        if not s["done"] and key not in rules and not any(key in n for n in names):
            out.append({"name": s["name"], "category": cat, "amount": s["amount"], "day": s["day"]})
    return out


def _planned(wb, ws) -> list[dict]:
    """Volte future dei pagamenti ripetuti che cadono in questo mese (solo da mostrare, non nei totali)."""
    today = dt.date.today()
    # al massimo un anno: un foglio ancora vuoto (es. "Febbraio") non sa di che anno è
    before = today.replace(day=1, year=today.year + 1)
    out = []
    for r in _read_json(RECURRING, []):
        for day in R.upcoming(r, today, before):
            if X.sheet_for(wb, day) is ws:
                out.append({"rid": r["id"], "date": day.isoformat(), "description": r["name"],
                            "amount": r["amount"], "category": r["category"], "note": R.note(r)})
    return sorted(out, key=lambda t: t["date"], reverse=True)


# ---------- pagamenti che si ripetono ----------

def _rule_out(r: dict) -> dict:
    nxt = R.next_date(r)
    return {**r, "next": nxt.isoformat() if nxt else None}


@app.get("/api/recurring")
def recurring_get():
    with lock:
        return {"items": [_rule_out(r) for r in _read_json(RECURRING, [])]}


class RecurringEdit(Repeat):
    id: str
    name: str = Field(min_length=1)
    amount: float = Field(gt=0)
    category: str = Field(min_length=1)
    start: dt.date | None = None


@app.post("/api/recurring/edit")
def recurring_edit(body: RecurringEdit):
    """Cambia la regola: vale per le volte future (quelle già inserite restano come sono)."""
    with lock:
        rules = _read_json(RECURRING, [])
        r = next((r for r in rules if r["id"] == body.id), None)
        if r is None:
            raise HTTPException(404, "Pagamento non trovato")
        data = json.loads(body.model_dump_json(exclude={"id"}))
        if not data.get("start"):
            data.pop("start")
        r.update(data)
        _write_json(RECURRING, rules)
    added = _auto_recurring()
    return {"status": "ok", "item": _rule_out(r), "added": len(added)}


class RecurringId(BaseModel):
    id: str


@app.post("/api/recurring/delete")
def recurring_delete(body: RecurringId):
    """Smette di ripetersi: le spese già inserite restano."""
    with lock:
        rules = _read_json(RECURRING, [])
        _write_json(RECURRING, [r for r in rules if r["id"] != body.id])
    return {"status": "ok"}


@app.get("/api/year")
def year():
    with lock:
        return X.year(workbook())


# ---------- modifica spese ----------

class Expect(BaseModel):
    description: str
    amount: float


class EditIn(BaseModel):
    sheet: str
    row: int
    expect: Expect
    date: dt.date | None = None
    description: str = Field(min_length=1)
    amount: float = Field(gt=0)
    category: str = Field(min_length=1)
    note: str | None = None


class DeleteIn(BaseModel):
    sheet: str
    row: int
    expect: Expect


@app.post("/api/expenses/edit")
def edit_expense(body: EditIn):
    info = write(lambda wb: X.update_expense(wb, body.sheet, body.row, body.expect.model_dump(), body.date,
                                             body.description.strip(), body.amount, body.category, body.note))
    suggester.learn(body.description, info["category"])
    return {"status": "saved", **info}


@app.post("/api/expenses/delete")
def delete_expense(body: DeleteIn):
    write(lambda wb: X.delete_expense(wb, body.sheet, body.row, body.expect.model_dump()))
    return {"status": "deleted"}


def _fold(text) -> str:
    """Minuscolo e senza accenti, per cercare "cafe" e trovare "Café"."""
    import unicodedata
    return "".join(c for c in unicodedata.normalize("NFD", str(text or "").casefold()) if unicodedata.category(c) != "Mn")


@app.get("/api/search")
def search(q: str, limit: int = 200):
    """Cerca tra tutte le spese (mesi e viaggi): descrizione, categoria, note; un numero cerca anche l'importo."""
    words = _fold(q).split()
    if not words:
        return {"q": q, "results": [], "total": 0, "count": 0}
    num = None
    try:
        num = float(q.strip().replace("€", "").replace(",", "."))
    except ValueError:
        pass
    with lock:
        wb = workbook()
        txs = [t for t in X.history(wb) if not t.get("trip")]  # le righe-link dei viaggi: meglio le spese vere
        for ws in T.trip_sheets(wb):
            txs += T.transactions(ws)
    out = []
    for t in txs:
        hay = _fold(f"{t['description']} {t.get('category') or ''} {t.get('note') or ''} {t.get('trip') or ''}")
        if all(w in hay for w in words) or (num is not None and abs(t["amount"] - num) < 0.005):
            out.append(t)
    out.sort(key=lambda t: (t["date"] or "", t["row"]), reverse=True)
    return {"q": q, "results": out[:limit], "count": len(out), "total": round(sum(t["amount"] for t in out), 2)}


RATE_RE = re.compile(r"^Rata (\d+) di (\d+) · totale ([\d.,]+) €")


@app.get("/api/installments")
def installments_list():
    """Spese divise in rate (dalla schermata ＋ "Dividi"): una riga per spesa, con rate pagate e prossima."""
    with lock:
        txs = X.history(workbook())
    today = dt.date.today().isoformat()
    groups: dict[tuple, dict] = {}
    for t in txs:
        m = RATE_RE.match(str(t.get("note") or ""))
        if not m:
            continue
        k, n, total = int(m.group(1)), int(m.group(2)), m.group(3)
        name = re.sub(rf"\s*\({k}/{n}\)$", "", t["description"])
        g = groups.setdefault((name.casefold(), n, total), {"name": name, "category": t["category"], "count": n,
                                                            "total": float(total.replace(".", "").replace(",", ".")),
                                                            "rates": []})
        g["rates"].append({"n": k, "date": t["date"], "amount": t["amount"], "sheet": t["sheet"]})
    out = []
    for g in groups.values():
        g["rates"].sort(key=lambda r: r["n"])
        paid = [r for r in g["rates"] if (r["date"] or "") <= today]
        nxt = next((r for r in g["rates"] if (r["date"] or "") > today), None)
        out.append({**g, "paid": len(paid), "paid_amount": round(sum(r["amount"] for r in paid), 2),
                    "next": nxt, "done": nxt is None})
    out.sort(key=lambda g: (g["done"], g["next"]["date"] if g["next"] else ""))
    return {"items": out}


class MoveIn(BaseModel):
    sheet: str | None = None    # da: spesa di un mese …
    trip: str | None = None     # … oppure di un viaggio
    row: int
    expect: Expect
    to_trip: str | None = None  # a: un viaggio (None = spese del mese, nel mese della sua data)
    category: str = Field(min_length=1)


def _move(wb, body: MoveIn) -> dict:
    """Sposta una spesa tra il mese e un viaggio (o tra due viaggi): stessa data, descrizione, importo e note.
    Tutto in un solo salvataggio: se qualcosa va storto il file non cambia."""
    if bool(body.sheet) == bool(body.trip):
        raise ValueError("Indica da dove spostare la spesa")
    if body.trip and body.to_trip and T.clean_name(body.trip) == T.clean_name(body.to_trip):
        raise ValueError("La spesa è già in questo viaggio: per cambiare categoria usa Modifica")
    expect = body.expect.model_dump()
    if body.trip:
        src = T.get(wb, body.trip)
        row = T._check(src, body.row, expect)
        t = next(x for x in T.transactions(src) if x["row"] == row)
    else:
        if body.sheet not in wb.sheetnames:
            raise ValueError("Mese non trovato")
        src = wb[body.sheet]
        row = X._check_row(src, body.row, expect)
        t = next(x for x in X.transactions(src) if x["row"] == row)
    day = dt.date.fromisoformat(t["date"]) if t["date"] else dt.date.today()
    # prima tolgo, poi scrivo: così le righe non si spostano sotto i piedi
    if body.trip:
        T.delete_expense(wb, body.trip, row, expect)
    else:
        X.delete_expense(wb, body.sheet, row, expect)
    if body.to_trip:
        info = T.add_expense(wb, body.to_trip, day, t["description"], t["amount"], body.category, t["note"],
                             new_category_budget=0.0)
        return {**info, "where": "✈️ " + info["trip"]}
    ws, _ = X.ensure_month(wb, day)
    X.ensure_category(wb, ws, body.category.strip())
    info = X.append_expense(wb, day, t["description"], t["amount"], body.category.strip(), t["note"])
    return {**info, "where": info["sheet"]}


@app.post("/api/expenses/move")
def move_expense(body: MoveIn):
    return {"status": "moved", **write(lambda wb: _move(wb, body))}


# ---------- budget assistito ----------

@app.get("/api/budget/proposal")
def proposal(sheet: str | None = None, date: dt.date | None = None, save_rate: float = 0.1, use_carry: bool = False):
    with lock:
        if sheet:
            wb = workbook()
            if sheet not in wb.sheetnames:
                raise HTTPException(404, "Mese non trovato")
        else:
            # mese non ancora creato: lo creo su una copia in memoria, senza salvare
            wb = X.load(XLSX)
            sheet = X.ensure_month(wb, date or dt.date.today())[0].title
        if not X.is_new_layout(wb[sheet]):
            raise HTTPException(400, "Il budget assistito funziona dai mesi con il modello nuovo")
        return advisor.propose(wb, sheet, max(0.0, min(0.5, save_rate)), use_carry)


class BudgetsIn(BaseModel):
    sheet: str | None = None
    date: dt.date | None = None
    budgets: dict[str, float] = {}
    income: dict[str, Any] = {}  # borsa/personale/famiglia/altro, oppure items=[{name, amount}] (entrate a lista)
    apply_following: bool = False  # copia budget ed entrate (non il riporto) anche nei mesi successivi


@app.put("/api/budgets")
def set_budgets(body: BudgetsIn):
    def change(wb):
        ws = wb[body.sheet] if body.sheet else X.ensure_month(wb, body.date or dt.date.today())[0]
        targets = [ws]
        if body.apply_following:
            sheets = [s for s in X.month_sheets(wb) if X.is_new_layout(s)]
            targets += sheets[sheets.index(ws) + 1:]
        for i, target in enumerate(targets):
            if body.income:
                X.set_income(target, body.income if i == 0 else {k: v for k, v in body.income.items() if k != "riporto"})
            for cat, value in body.budgets.items():
                value = max(0.0, float(value))
                name = X.canonical(cat, [c for c, _ in X.categories(target)])
                if name is None:  # categoria nuova dal piano (es. "Altro")
                    X.add_category(wb, cat.strip(), value, target)
                else:
                    X.set_budget(target, name, value)
        return {"sheet": ws.title, "months": len(targets)}
    r = write(change)
    return {"status": "ok", **r}


class BudgetCopyIn(BaseModel):
    sheet: str                      # mese da cui copiare
    targets: list[str] = Field(min_length=1)
    category: str | None = None     # None = tutte le categorie del mese


@app.post("/api/budgets/copy")
def copy_budgets(body: BudgetCopyIn):
    """Copia il budget delle categorie (tutte o una) di un mese in altri mesi. Entrate e riporto non cambiano."""
    def change(wb):
        if body.sheet not in wb.sheetnames:
            raise ValueError("Mese non trovato")
        src = dict(X.categories(wb[body.sheet]))
        if body.category:
            name = X.canonical(body.category, list(src))
            if name is None:
                raise ValueError(f"Categoria '{body.category}' non trovata in {body.sheet}")
            src = {name: src[name]}
        done = []
        for t in body.targets:
            if t == body.sheet or t not in wb.sheetnames or not X.is_new_layout(wb[t]):
                continue
            ws = wb[t]
            for cat, value in src.items():
                name = X.canonical(cat, [c for c, _ in X.categories(ws)])
                if name is None:  # categoria che quel mese non ha: la aggiungo (da lì in poi, a budget 0)
                    X.add_category(wb, cat, 0.0, ws)
                    name = cat
                X.set_budget(ws, name, float(value or 0))
            done.append(t)
        if not done:
            raise ValueError("Nessun mese da aggiornare")
        return {"months": done, "categories": len(src)}
    return {"status": "ok", **write(change)}


# ---------- abbonamenti programmati ----------

@app.get("/api/subscriptions")
def subs_get(sheet: str | None = None):
    with lock:
        wb = workbook()
        ws = wb[sheet] if sheet and sheet in wb.sheetnames else (current_sheet(wb) or wb[X.TEMPLATE])
        recent = _read_json(DATA / "subs_log.json", [])[-5:]
        only = _auto_names()
        items = [{**it, "auto": only is None or it["name"].casefold() in only} for it in X.subscriptions(ws)]
        return {"sheet": ws.title if ws.title != X.TEMPLATE else None, "items": items, "recent": recent}


class SubItem(BaseModel):
    name: str = Field(min_length=1)
    amount: float = Field(gt=0)
    day: int = Field(default=1, ge=1, le=31)
    auto: bool = False  # inserirlo da solo ogni mese


class SubsIn(BaseModel):
    sheet: str | None = None
    items: list[SubItem]


@app.put("/api/subscriptions")
def subs_put(body: SubsIn):
    before = _auto_names() or set()
    turned_on = {i.name.strip().casefold() for i in body.items if i.auto} - before

    def change(wb):
        ws = wb[body.sheet] if body.sheet and body.sheet in wb.sheetnames else (current_sheet(wb) or X.ensure_month(wb, dt.date.today())[0])
        X.set_subscriptions(wb, ws, [i.model_dump(exclude={"auto"}) for i in body.items])
        # appena acceso: se nel mese in corso risulta "inserito" ma la spesa non c'è (es. eliminata), lo rimetto in lista
        cur = X.sheet_for(wb, dt.date.today())
        if cur is not None and X.is_new_layout(cur):
            txs = X.transactions(cur)
            for sub in X.subscriptions(cur):
                key = sub["name"].casefold()
                if key in turned_on and sub["done"] and not any(
                        key in (t["description"] or "").casefold() and abs(t["amount"] - sub["amount"]) < 0.01 for t in txs):
                    cur.cell(sub["row"], 10).value = False
    write(change)
    prof = _read_json(PROFILE, {})
    prof["auto_subs"] = [i.name.strip() for i in body.items if i.auto]
    _write_json(PROFILE, prof)
    added = _auto_subscriptions()
    return {"status": "ok", "added": added}


# ---------- profilo (quiz del budget) ----------

PROFILE = DATA / "profile.json"


@app.get("/api/profile")
def get_profile():
    return _read_json(PROFILE, {})


@app.put("/api/profile")
def put_profile(body: dict):
    _write_json(PROFILE, {**_read_json(PROFILE, {}), **body})
    return {"status": "ok"}


@app.get("/api/balance")
def balance():
    """Soldi sul conto (scritti dall'utente in profile.balance = {amount, date}) meno le spese registrate dopo
    quel giorno fino a oggi (mesi + viaggi; le righe "✈️ Viaggio" dei mesi no, sono già contate nei viaggi).
    Le entrate arrivate dopo non si conoscono: per questo è una stima e si aggiorna a mano."""
    b = _read_json(PROFILE, {}).get("balance") or {}
    if not isinstance(b.get("amount"), (int, float)) or not b.get("date"):
        return {"amount": None}
    since, today = b["date"], dt.date.today().isoformat()
    with lock:
        wb = workbook()
        txs = [t for t in X.history(wb) if not t["trip"]] + [t for ws in T.trip_sheets(wb) for t in T.transactions(ws)]
    spent = round(sum(t["amount"] for t in txs if t["date"] and since < t["date"] <= today), 2)
    return {"amount": b["amount"], "date": since, "spent_since": spent, "estimate": round(b["amount"] - spent, 2)}


# ---------- risparmi ----------

@app.get("/api/insights")
def insights():
    with lock:
        return advisor.insights(workbook(), suggester)


@app.post("/api/advice")
def advice(lang: str = "it"):
    with lock:
        wb = workbook()
        data = advisor.insights(wb, suggester)
    data.pop("recurring", None)
    context = user_context(advisor.ADVICE_CONTEXT)
    prompt = advisor.ADVICE_PROMPT.format(context=context, data=json.dumps(data, ensure_ascii=False))
    if lang == "en":
        prompt += "\nIMPORTANTE: rispondi in inglese (English)."
    text = ask_text(prompt,
                    model="sonnet", max_tokens=700, timeout=120)
    if not text:
        raise HTTPException(503, "Claude non è disponibile (installa Claude Code e fai il login)")
    return {"text": text}


# ---------- spese frequenti ----------

@app.get("/api/quick")
def quick():
    """Le spese che fai più spesso, per inserirle con un tocco."""
    with lock:
        wb = workbook()
        txs = X.history(wb)
        known = known_categories(wb)
    groups: dict[str, list[dict]] = {}
    for t in txs[-250:]:
        groups.setdefault(t["description"].strip().casefold(), []).append(t)
    out = []
    for items in sorted(groups.values(), key=lambda g: -len(g))[:8]:
        if len(items) < 2:
            break
        amounts = sorted(i["amount"] for i in items)
        last = items[-1]
        out.append({"description": last["description"], "amount": amounts[len(amounts) // 2],
                    "category": X.canonical(last["category"] or "", known) or last["category"], "count": len(items)})
    return {"items": out}


# ---------- scatola nera dell'app (diagnosi degli avvii offline) ----------

@app.post("/api/diag")
def diag(body: dict):
    lines = [f"--- {dt.datetime.now():%Y-%m-%d %H:%M:%S} · {body.get('ua', '')[:120]} · standalone={body.get('standalone')}"]
    for src in ("app", "sw"):
        for ev in body.get(src, [])[-60:]:
            t = dt.datetime.fromtimestamp(ev.get("t", 0) / 1000).strftime("%d/%m %H:%M:%S")
            lines.append(f"{t} [{src}] {str(ev.get('m', ''))[:300]}")
    (ROOT / "logs").mkdir(exist_ok=True)
    with open(ROOT / "logs" / "diag.log", "a") as f:
        f.write("\n".join(lines) + "\n")
    return {"status": "ok"}


# ---------- pacchetto per l'uso offline ----------

@app.get("/api/offline-pack")
def offline_pack():
    """Quello che serve al telefono per suggerire la categoria anche con il Mac spento."""
    from .suggest import KEYWORDS
    with lock:
        workbook()  # carica lo storico nel suggeritore
        history = {k: c.most_common(1)[0][0] for k, c in suggester.index.items() if c}
    return {"keywords": KEYWORDS, "learned": suggester.learned, "history": history}


# ---------- viaggi ----------

@app.get("/api/trips")
def trips_list():
    with lock:
        wb = workbook()
        return {"trips": T.list_trips(wb), "ready": T.TEMPLATE in wb.sheetnames}


@app.get("/api/trip")
def trip_detail(name: str):
    with lock:
        wb = workbook()
        try:
            ws = T.get(wb, name)
        except KeyError as err:
            raise HTTPException(404, str(err).strip("'"))
        txs = sorted(T.transactions(ws), key=lambda t: (t["date"] or "", t["row"]), reverse=True)
        cats = [c for c, _ in T.categories(ws)]
        return {"summary": T.summary(ws), "transactions": txs, "categories": cats,
                "free_slots": T.MAX_CATS - len(cats)}


class TripIn(BaseModel):
    name: str = Field(min_length=1)
    budgets: dict[str, float] = {}
    note: str | None = None
    copy_from: str | None = None  # viaggio da cui copiare categorie e budget


@app.post("/api/trips")
def trip_create(body: TripIn):
    def change(wb):
        ws = T.create(wb, body.name, body.budgets, body.note)
        if body.copy_from:
            T.copy_budgets(wb, ws, T.get(wb, body.copy_from))
        return ws.title[len(T.PREFIX):]
    return {"status": "ok", "name": write(change)}


class TripName(BaseModel):
    name: str


@app.post("/api/trips/delete")
def trip_delete(body: TripName):
    write(lambda wb: T.delete(wb, body.name))
    return {"status": "deleted"}


class TripRename(BaseModel):
    name: str
    new_name: str = Field(min_length=1)


@app.post("/api/trips/rename")
def trip_rename(body: TripRename):
    new = write(lambda wb: T.rename(wb, body.name, body.new_name))
    return {"status": "ok", "name": new}


class TripExpense(BaseModel):
    trip: str
    date: dt.date
    description: str = Field(min_length=1)
    amount: float = Field(gt=0)
    category: str = Field(min_length=1)
    note: str | None = None
    id: str | None = None
    new_category_budget: float | None = None  # valorizzato = "crea la categoria del viaggio se manca"


@app.post("/api/trips/expense")
def trip_add(body: TripExpense):
    with lock:
        if body.id and body.id in set(_read_json(DONE, [])):
            return {"status": "duplicate"}
    info = write(lambda wb: T.add_expense(wb, body.trip, body.date, body.description.strip(), body.amount,
                                          body.category, body.note, body.new_category_budget))
    Suggester(DATA / "learned_trips.json").learn(body.description, info.get("category") or body.category)
    if body.id:
        with lock:
            _write_json(DONE, sorted(set(_read_json(DONE, [])) | {body.id})[-2000:])
    return {"status": "saved", **info}


class TripEdit(BaseModel):
    trip: str
    row: int
    expect: Expect
    date: dt.date | None = None
    description: str = Field(min_length=1)
    amount: float = Field(gt=0)
    category: str = Field(min_length=1)
    note: str | None = None


@app.post("/api/trips/edit")
def trip_edit(body: TripEdit):
    info = write(lambda wb: T.edit_expense(wb, body.trip, body.row, body.expect.model_dump(), body.date,
                                           body.description.strip(), body.amount, body.category, body.note))
    return {"status": "saved", **info}


class TripDeleteExpense(BaseModel):
    trip: str
    row: int
    expect: Expect


@app.post("/api/trips/delete-expense")
def trip_delete_expense(body: TripDeleteExpense):
    write(lambda wb: T.delete_expense(wb, body.trip, body.row, body.expect.model_dump()))
    return {"status": "deleted"}


class TripBudget(BaseModel):
    trip: str
    category: str
    budget: float = Field(ge=0)


@app.put("/api/trips/budget")
def trip_budget(body: TripBudget):
    write(lambda wb: T.set_budget(T.get(wb, body.trip), body.category, body.budget))
    return {"status": "ok"}


class TripCategory(BaseModel):
    trip: str
    name: str = Field(min_length=1)
    budget: float = Field(ge=0, default=0)


@app.post("/api/trips/category")
def trip_category(body: TripCategory):
    name = write(lambda wb: T.add_category(wb, T.get(wb, body.trip), body.name, body.budget))
    return {"status": "ok", "name": name}


class TripCategoryDelete(BaseModel):
    trip: str
    name: str = Field(min_length=1)
    move_to: str | None = None


@app.post("/api/trips/delete-category")
def trip_delete_category(body: TripCategoryDelete):
    n = write(lambda wb: T.delete_category(T.get(wb, body.trip), body.name, body.move_to))
    return {"status": "ok", "moved": n}


class TripCopy(BaseModel):
    trip: str
    source: str


@app.post("/api/trips/copy-budget")
def trip_copy_budget(body: TripCopy):
    if body.trip == body.source:
        raise HTTPException(400, "Scegli un altro viaggio")
    n = write(lambda wb: T.copy_budgets(wb, T.get(wb, body.trip), T.get(wb, body.source)))
    return {"status": "ok", "copied": n}


# ---------- import estratto conto (CSV / PDF) ----------

class ImportFile(BaseModel):
    filename: str
    data: str  # contenuto del file in base64
    months: dict[str, str] | None = None  # tabelle senza date: {nome tabella: "AAAA-MM"} scelto dall'utente


@app.post("/api/import/parse")
def import_parse(body: ImportFile):
    import base64
    try:
        raw = base64.b64decode(body.data.split(",")[-1])
    except ValueError:
        raise HTTPException(400, "File non leggibile")
    if len(raw) > 8_000_000:
        raise HTTPException(400, "File troppo grande (max 8 MB)")
    try:
        parsed = importer.parse_any(body.filename, raw, body.months)
    except ValueError as err:
        raise HTTPException(400, str(err))
    except Exception as err:  # PDF rovinati, codifiche strane…
        raise HTTPException(400, f"Non riesco a leggere il file ({type(err).__name__})")

    with lock:
        wb = workbook()
        existing = [t for t in X.history(wb) if t["date"] and not t.get("trip")]
        for tws in T.trip_sheets(wb):
            existing += [{**t, "sheet": "✈️ " + t["trip"]} for t in T.transactions(tws) if t["date"]]
        first_month = min((dt.date.fromisoformat(t["date"]).replace(day=1) for t in existing), default=dt.date.today())
        items = []
        for i, it in enumerate(parsed["items"]):
            day = dt.date.fromisoformat(it["date"])
            ws = X.sheet_for(wb, day)
            blocked = None
            if ws is not None and not X.is_new_layout(ws):
                blocked = f"{ws.title} è un mese vecchio: si modifica solo in Excel"
            elif ws is None and day < first_month:
                blocked = "Prima dell'inizio del budget"
            dup = next((t for t in existing if abs(t["amount"] - it["amount"]) < 0.005
                        and abs((dt.date.fromisoformat(t["date"]) - day).days) <= 2), None)
            known = known_categories(wb, day)
            top = _import_category(it, known)
            items.append({**it, "i": i, "blocked": blocked,
                          "duplicate": f"{dup['description']} ({dup['sheet']})" if dup else None,
                          "category": top["category"] if top else None, "new": bool(top and top["new"]),
                          "score": round(top["score"], 2) if top else 0})
        cats = known_categories(wb)
    _ai_categories(items, cats)
    return {"items": items, "income": parsed["income"], "categories": cats,
            "sources": parsed.get("sources", []), "kind": parsed.get("kind", "bank")}


# nomi di categoria che si trovano spesso nei fogli fatti a mano → categorie dell'app (la prima che esiste)
SHEET_SYNONYMS = {
    "cibo": ["Spesa"], "alimentari": ["Spesa"], "supermercato": ["Spesa"], "groceries": ["Spesa"], "food": ["Spesa"],
    "lebensmittel": ["Spesa"], "ristorante": ["Mensa", "Ristoranti"], "ristoranti": ["Mensa", "Ristoranti"], "mensa": ["Mensa"],
    "restaurant": ["Mensa", "Ristoranti"], "vestiti": ["Abbigliamento"], "abiti": ["Abbigliamento"], "clothes": ["Abbigliamento"],
    "kleidung": ["Abbigliamento"], "extra": ["Varie"], "altro": ["Varie"], "altre": ["Varie"], "other": ["Varie"], "misc": ["Varie"],
    "sonstiges": ["Varie"], "divertimento": ["Svago"], "fun": ["Svago"], "freizeit": ["Svago"], "viaggi": ["Viaggi"],
    "viaggio": ["Viaggi"], "travel": ["Viaggi"], "reisen": ["Viaggi"], "trasporti": ["Trasporti"], "trasporto": ["Trasporti"],
    "transport": ["Trasporti"], "cura personale": ["Cura personale", "Salute"], "salute": ["Salute"], "health": ["Salute"],
    "affitto": ["Affitto"], "rent": ["Affitto"], "miete": ["Affitto"], "regali": ["Regali"], "gifts": ["Regali"],
    "abbonamenti": ["Abbonamenti"], "subscriptions": ["Abbonamenti"], "bollette": ["Bollette", "Casa"], "casa": ["Casa"],
}


def _import_category(it: dict, known: list[str]) -> dict | None:
    """Categoria proposta: quella del foglio se esiste già con quel nome; altrimenti la migliore tra il suggerimento
    dal nome della spesa e quello dal nome della categoria del foglio (es. "ristorante/mensa" → Mensa)."""
    src = (it.get("source_category") or "").strip()
    if src:
        canon = X.canonical(src, known)
        if canon:
            return {"category": canon, "new": False, "score": 1.0}
    parts = [re.sub(r"\s+(ecc|etc|usw)\.?$|\s*(…|\.\.\.)$", "", x.strip(), flags=re.I)
             for x in re.split(r"[/,&+]| e | and | und ", src) if x.strip()] if src else []
    sug = suggester.suggest(it["description"], known, use_ai=False)["suggestions"]
    top = sug[0] if sug else None
    if top and not top["new"] and (top["score"] >= 0.9 or (top["source"] == "storico" and top["score"] >= 0.75)):
        # il nome dice già molto (es. "Lavatrici", che hai già usato)
        return top
    for part in parts:  # "Svago/viaggi" → Svago; "Vestiti" → Abbigliamento; "Extra" → Varie
        for name in [part, *SHEET_SYNONYMS.get(part.casefold(), [])]:
            canon = X.canonical(name, known)
            if canon:
                return {"category": canon, "new": False, "score": 0.95}
    if src and (top is None or top["score"] < 0.75):
        for part in parts:
            alt = suggester.suggest(part.strip(), known, use_ai=False)["suggestions"] if part.strip() else []
            if alt and not alt[0]["new"] and (top is None or top["new"] or alt[0]["score"] > top["score"]):
                top = {**alt[0], "score": min(alt[0]["score"], 0.79)}
    return top


IMPORT_PROMPT = """Sei l'assistente del budget personale di {context}. Categorie esistenti: {cats}.
Per ogni spesa (da un estratto conto) scegli la categoria più adatta tra quelle esistenti; solo se nessuna va bene
proponi un nome nuovo breve in italiano. Rispondi SOLO con JSON tipo {{"0": "Spesa", "3": "Trasporti"}}.
Spese:
{rows}"""


def _ai_categories(items: list[dict], cats: list[str]) -> None:
    """Una sola domanda a Claude per tutte le spese incerte (se l'IA è attiva); le altre restano come sono."""
    unsure = [it for it in items if not it["blocked"] and it["score"] < 0.8][:60]
    if not unsure or AI_MODE == "off":
        return
    rows = "\n".join(f'{it["i"]}: {it["description"]} ({it["original"][:60]}) {it["amount"]:.2f} €' for it in unsure)
    text = ask_text(IMPORT_PROMPT.format(context=user_context(), cats=", ".join(cats), rows=rows), max_tokens=800, timeout=90)
    m = re.search(r"\{.*\}", text or "", re.S)
    if not m:
        return
    try:
        answer = json.loads(m.group(0))
    except ValueError:
        return
    by_i = {it["i"]: it for it in unsure}
    for k, cat in answer.items():
        it = by_i.get(int(k)) if str(k).isdigit() else None
        if it and isinstance(cat, str) and cat.strip():
            canon = X.canonical(cat, cats)
            it.update(category=canon or cat.strip(), new=canon is None, score=0.85, ai=True)


class ImportItem(BaseModel):
    date: dt.date
    description: str = Field(min_length=1)
    amount: float = Field(gt=0)
    category: str = Field(min_length=1)
    note: str | None = None


class ImportSave(BaseModel):
    items: list[ImportItem]


@app.post("/api/import/save")
def import_save(body: ImportSave):
    def change(wb):
        sheets = set()
        for it in body.items:
            ws, _ = X.ensure_month(wb, it.date)
            X.ensure_category(wb, ws, it.category.strip())
            sheets.add(X.append_expense(wb, it.date, it.description.strip(), it.amount, it.category, it.note)["sheet"])
        return sorted(sheets)
    sheets = write(change)
    for it in body.items:
        suggester.learn(it.description, it.category)
    return {"status": "ok", "count": len(body.items), "sheets": sheets}


# ---------- gestione categorie ----------

@app.get("/api/categories")
def categories_list(sheet: str | None = None):
    with lock:
        wb = workbook()
        ws = wb[sheet] if sheet and sheet in wb.sheetnames else (current_sheet(wb) or wb[X.TEMPLATE])
        s = X.summary(ws)
        return {"sheet": ws.title if ws.title != X.TEMPLATE else None,
                "categories": [{"category": c["category"], "budget": c["budget"], "total": c["total"]}
                               for c in s["categories"]],
                "free_slots": X.CAT_LAST - X.CAT_FIRST + 1 - len(X.categories(ws)),
                # entrate del mese: in Categorie servono per mostrare quanto è disponibile mentre cambi un budget
                "income": X.income(ws) if X.is_new_layout(ws) else None}


class RenameIn(BaseModel):
    old: str
    new: str = Field(min_length=1)


@app.post("/api/categories/rename")
def categories_rename(body: RenameIn):
    n = write(lambda wb: X.rename_category(wb, body.old, body.new))
    suggester.rename_category(body.old, body.new.strip())
    return {"status": "ok", "changed": n}


class CatDeleteIn(BaseModel):
    name: str
    move_to: str | None = None


@app.post("/api/categories/delete")
def categories_delete(body: CatDeleteIn):
    n = write(lambda wb: X.delete_category(wb, body.name, body.move_to))
    suggester.rename_category(body.name, body.move_to) if body.move_to else None
    return {"status": "ok", "moved": n}


class CatAddIn(BaseModel):
    name: str = Field(min_length=1)
    budget: float = Field(ge=0, default=0)
    sheet: str | None = None


@app.post("/api/categories/add")
def categories_add(body: CatAddIn):
    def change(wb):
        ws = wb[body.sheet] if body.sheet else (current_sheet(wb) or X.ensure_month(wb, dt.date.today())[0])
        if X.canonical(body.name, [c for c, _ in X.categories(ws)]):
            raise ValueError(f"La categoria '{body.name}' esiste già")
        X.add_category(wb, body.name.strip(), body.budget, ws)
    write(change)
    return {"status": "ok"}


# ---------- collegamento a Excel ----------

def _is_mac(request: Request) -> bool:
    return request.headers.get("host", "").split(":")[0] in ("127.0.0.1", "localhost")


@app.get("/api/excel")
def excel_info(request: Request):
    folder = XLSX.parent
    mobile = str(folder).split("Mobile Documents/", 1)[-1] if "Mobile Documents/" in str(folder) else None
    return {
        "file": XLSX.name,
        "on_mac": _is_mac(request),
        # sull'iPhone: apre l'app File nella cartella iCloud del file
        "files_url": ("shareddocuments:///private/var/mobile/Library/Mobile%20Documents/" + mobile.replace(" ", "%20"))
        if mobile else None,
        "mtime": dt.datetime.fromtimestamp(XLSX.stat().st_mtime).isoformat(timespec="seconds"),
    }


@app.post("/api/excel/open")
def excel_open(request: Request):
    if not _is_mac(request):
        raise HTTPException(403, "Si apre solo dal Mac")
    if sys.platform == "darwin":
        subprocess.Popen(["open", str(XLSX)])
    elif os.name == "nt":  # Windows
        os.startfile(str(XLSX))  # type: ignore[attr-defined]
    else:
        subprocess.Popen(["xdg-open", str(XLSX)])
    return {"status": "ok"}


WEB = ROOT / "web"
app.mount("/static", StaticFiles(directory=WEB), name="static")


NO_STORE = {"Cache-Control": "no-store"}  # pagina e service worker: mai dalla cache di Safari


@app.get("/")
def index():
    return FileResponse(WEB / "index.html", headers=NO_STORE)


@app.get("/sw.js")
def sw():
    return FileResponse(WEB / "sw.js", media_type="application/javascript", headers=NO_STORE)


@app.get("/api/update")
def update_status():
    return updater.status(_read_json(PROFILE, {}))


@app.post("/api/update/check")
def update_check():
    try:
        return _update_and_restart(force=True)
    except Exception as err:
        raise HTTPException(502, f"Non riesco a controllare gli aggiornamenti: {str(err)[:120]}")


@app.get("/api/version")
def web_version():
    """Versione dell'app sul Mac (il ?v=N di app.js in index.html): il telefono la confronta con la sua copia."""
    m = re.search(r"app\.js\?v=(\d+)", (WEB / "index.html").read_text())
    return {"version": m.group(1) if m else None}


@app.get("/manifest.webmanifest")
def manifest():
    return FileResponse(WEB / "manifest.webmanifest", media_type="application/manifest+json")
