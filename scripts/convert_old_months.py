"""Porta i mesi col modello vecchio (es. Settembre e Ottobre del primo anno) al modello nuovo.

Uso:  uv run python scripts/convert_old_months.py <file.xlsx> [--salva]
Senza --salva fa solo la prova e stampa il confronto. Con --salva scrive il file (prima ne fa una copia in
backups/originale/). Server fermo ed Excel chiuso ovunque prima di usarlo sul file vero.

Cosa tiene: spese (data, descrizione, importo, categoria, note), categorie e budget nello stesso ordine, entrate
(borsa, personale, famiglia e la nota "borsa ricevuta"). Cosa cambia: le settimane si calcolano dalla data
(1–7, 8–14, …) invece di quelle scritte a mano, e nel Riassunto il mese prende i totali dal foglio invece dei
numeri scritti a mano.
"""

import datetime as dt
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from server import excel as X  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent


def first_day(ws) -> dt.date:
    days = sorted(dt.date.fromisoformat(t["date"]) for t in X.transactions(ws) if t["date"])
    if not days:
        raise ValueError(f"{ws.title}: nessuna spesa con la data, non so di che anno è")
    return days[0].replace(day=1)


def convert(wb, name: str) -> dict:
    old = wb[name]
    if X.is_new_layout(old):
        raise ValueError(f"{name} ha già il modello nuovo")
    idx = wb.sheetnames.index(name)
    day = first_day(old)
    txs = X.transactions(old)
    cats = X.budget_table(old)
    inc = X.income(old)
    before = X.summary(old)
    received = (old["D2"].value, old["E2"].value)

    old.title = f"{name} vecchio"
    ws, _ = X.ensure_month(wb, day, summary=False)
    assert ws.title == name, ws.title
    # categorie e budget del mese vecchio, nello stesso ordine; niente abbonamenti (mese passato)
    if len(cats) > X.CAT_LAST - X.CAT_FIRST + 1:
        raise ValueError(f"{name}: troppe categorie")
    for n, r in enumerate(range(X.CAT_FIRST, X.CAT_LAST + 1)):
        ws.cell(r, 8).value, ws.cell(r, 9).value = cats[n] if n < len(cats) else (None, None)
    for r in range(X.SUB_FIRST, X.SUB_LAST + 1):
        for col in (8, 9, 10):
            ws.cell(r, col).value = None
    ws["D2"], ws["E2"] = received
    ws[X.MANUAL_TRIPS_CELL] = X.MANUAL_TRIPS_TEXT  # i viaggi qui sono già spese singole: niente righe ✈️
    X.set_income(ws, {"borsa": inc["borsa"], "personale": inc["personale"], "famiglia": inc["famiglia"], "altro": inc["altro"]})
    known = [c for c, _ in X.categories(ws)]
    for t in txs:  # nello stesso foglio anche se la data è di un altro mese (come stava prima)
        d = dt.date.fromisoformat(t["date"])
        cat = X.canonical(t["category"] or "", known) or t["category"]
        r = X.first_free_row(ws)
        ws.cell(r, 2).value = dt.datetime(d.year, d.month, d.day)
        ws.cell(r, 2).number_format = X.DATE_FMT
        ws.cell(r, 3).value = t["description"]
        ws.cell(r, 4).value = round(float(t["amount"]), 2)
        ws.cell(r, 4).number_format = X.EUR_FMT
        ws.cell(r, 5).value = cat
        ws.cell(r, 6).value = t["note"] or None
        if d.replace(day=1) != day:
            print(f"   nota: '{t['description']}' ({d}) sta in {name} ma ha la data di un altro mese")
    # nel Riassunto la riga del mese prende i totali dal foglio nuovo
    s = wb[X.SUMMARY]
    row = next(r for r in range(4, 200) if s.cell(r, 1).value == name)
    typed = (s.cell(row, 2).value, s.cell(row, 3).value)
    s.cell(row, 2).value = f"='{name}'!I{X.TOT_ROW}"
    s.cell(row, 3).value = f"='{name}'!O{X.TOT_ROW}"
    wb.move_sheet(ws, offset=idx - wb.sheetnames.index(name))
    del wb[old.title]
    return {"name": name, "before": before, "after": X.summary(ws), "typed": typed, "count": (len(txs), len(X.transactions(ws)))}


def main(path: Path, save: bool) -> None:
    wb = X.load(path)
    old = [ws.title for ws in X.month_sheets(wb) if not X.is_new_layout(ws)]
    if not old:
        print("Nessun mese col modello vecchio.")
        return
    for name in old:
        r = convert(wb, name)
        b, a = r["before"], r["after"]
        print(f"\n== {name}: spese {r['count'][0]} → {r['count'][1]} · speso {b['total']} → {a['total']} · "
              f"budget {b['budget']} → {a['budget']} · entrate {b['income']['base']} → {a['income']['base']}")
        print(f"   Riassunto prima (scritto a mano): budget {r['typed'][0]}, speso {r['typed'][1]}")
        for cb in b["categories"]:
            ca = next((c for c in a["categories"] if c["category"] == cb["category"]), None)
            ok = ca and abs(ca["total"] - cb["total"]) < 0.005 and abs(ca["budget"] - cb["budget"]) < 0.005
            print(f"   {'✓' if ok else '✗'} {cb['category']}: {cb['total']} / {cb['budget']}" + ("" if ok else f" → {ca}"))
    print("\nFogli:", wb.sheetnames)
    if save:
        dest = ROOT / "backups" / "originale" / f"{path.stem}-PRIMA-DELLA-CONVERSIONE-{dt.date.today():%Y%m%d}{path.suffix}"
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, dest)
        X.save(wb, path, ROOT / "backups")
        print("Salvato. Copia di prima:", dest)
    else:
        print("Prova: niente salvato (aggiungi --salva per scrivere).")


if __name__ == "__main__":
    main(Path(sys.argv[1]).expanduser(), "--salva" in sys.argv[2:])
