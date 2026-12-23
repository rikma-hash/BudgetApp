"""Le funzioni principali dell'app sul file Excel: spese, rate, viaggi, budget."""

import datetime as dt
import uuid

DAY = dt.date(2026, 12, 10)


def add(client, **kw):
    body = {"id": str(uuid.uuid4()), "date": DAY.isoformat(), "description": "Lidl", "amount": 12.5, "category": "Spesa"} | kw
    r = client.post("/api/expenses", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def month(client, sheet="Dicembre"):
    r = client.get("/api/month", params={"sheet": sheet})
    assert r.status_code == 200, r.text
    return r.json()


def cat(summary, name):
    return next(c for c in summary["categories"] if c["category"] == name)


def test_spesa_crea_il_mese_e_conta_nei_totali(client):
    r = add(client)
    assert r["status"] == "saved" and r["sheet"] == "Dicembre"
    add(client, description="Mensa", amount=3.2, category="Mensa", date="2026-12-01")
    m = month(client)
    assert m["summary"]["total"] == 15.7
    assert cat(m["summary"], "Spesa")["weeks"][1] == 12.5   # 10 dicembre = settimana 2
    assert cat(m["summary"], "Mensa")["weeks"][0] == 3.2


def test_stessa_spesa_due_volte_non_si_duplica(client):
    sid = str(uuid.uuid4())
    assert add(client, id=sid)["status"] == "saved"
    assert add(client, id=sid)["status"] == "duplicate"
    assert month(client)["summary"]["total"] == 12.5


def test_categoria_nuova_solo_se_chiesta(client):
    body = {"id": str(uuid.uuid4()), "date": DAY.isoformat(), "description": "Corso", "amount": 40, "category": "Corsi"}
    assert client.post("/api/expenses", json=body).status_code >= 400
    assert add(client, description="Corso", amount=40, category="Corsi", new_category_budget=50)["status"] == "saved"
    assert cat(month(client)["summary"], "Corsi")["budget"] == 50


def test_modifica_ed_eliminazione_con_controllo_della_riga(client):
    a = add(client)
    b = add(client, description="Bar", amount=2, category="Svago")
    ok = client.post("/api/expenses/edit", json={"sheet": "Dicembre", "row": a["row"], "expect": {"description": "Lidl", "amount": 12.5},
                                                  "description": "Lidl", "amount": 20, "category": "Spesa", "date": None})
    assert ok.status_code == 200, ok.text
    # riga sbagliata ma spesa giusta: la ritrova
    r = client.post("/api/expenses/delete", json={"sheet": "Dicembre", "row": a["row"], "expect": {"description": "Bar", "amount": 2}})
    assert r.status_code == 200, r.text
    # spesa che non c'è: rifiuta invece di toccare un'altra riga
    r = client.post("/api/expenses/delete", json={"sheet": "Dicembre", "row": b["row"], "expect": {"description": "Bar", "amount": 2}})
    assert r.status_code == 409
    m = month(client)
    assert [(t["description"], t["amount"]) for t in m["transactions"]] == [("Lidl", 20)]


def test_spesa_divisa_in_rate(client):
    r = add(client, description="Palestra", amount=100, category="Varie", split=3)
    assert r["split"] == 3
    amounts = [month(client, s)["transactions"][0]["amount"] for s in ("Dicembre", "Gennaio", "Febbraio")]
    assert amounts == [33.33, 33.33, 33.34]          # l'ultima rata prende i centesimi
    assert month(client, "Gennaio")["transactions"][0]["description"] == "Palestra (2/3)"


def test_viaggio_spese_riga_nel_mese_e_nome_nuovo(client):
    assert client.post("/api/trips", json={"name": "Berlino"}).status_code == 200
    body = {"trip": "Berlino", "date": DAY.isoformat(), "description": "Treno", "amount": 30, "category": "Trasporto", "new_category_budget": 0}
    r = client.post("/api/trips/expense", json=body)
    assert r.status_code == 200, r.text
    add(client)
    link = [t for t in month(client)["transactions"] if t["trip"]]
    assert [(t["trip"], t["amount"]) for t in link] == [("Berlino", 30)]
    assert month(client)["summary"]["total"] == 42.5

    r = client.post("/api/trips/rename", json={"name": "Berlino", "new_name": "Berlino 2026"})
    assert r.status_code == 200 and r.json()["name"] == "Berlino 2026"
    link = [t for t in month(client)["transactions"] if t["trip"]]
    assert [(t["trip"], t["amount"], t["description"]) for t in link] == [("Berlino 2026", 30, "✈️ Viaggio: Berlino 2026")]
    assert client.get("/api/trip", params={"name": "Berlino"}).status_code == 404
    trip = client.get("/api/trip", params={"name": "Berlino 2026"}).json()
    assert trip["summary"]["total"] == 30

    t = trip["transactions"][0]
    r = client.post("/api/trips/delete-expense", json={"trip": "Berlino 2026", "row": t["row"], "expect": {"description": "Treno", "amount": 30}})
    assert r.status_code == 200
    assert not [t for t in month(client)["transactions"] if t["trip"]]   # riga del mese tolta
    assert month(client)["summary"]["total"] == 12.5


def test_rinomina_con_nome_gia_usato(client):
    client.post("/api/trips", json={"name": "Roma"})
    client.post("/api/trips", json={"name": "Parigi"})
    r = client.post("/api/trips/rename", json={"name": "Roma", "new_name": "Parigi"})
    assert r.status_code == 400


def test_budget_del_mese(client):
    add(client)
    r = client.put("/api/budgets", json={"sheet": "Dicembre", "budgets": {"Spesa": 200, "Svago": 50}, "income": {}})
    assert r.status_code == 200, r.text
    s = month(client)["summary"]
    assert s["budget"] == 250 and cat(s, "Spesa")["left"] == 187.5


def test_file_tornato_indietro_si_blocca_e_si_ripristina(client):
    import shutil
    from server import main
    add(client)                                    # 1° salvataggio dell'app
    vecchio = main.XLSX.with_name("vecchio.xlsx")
    shutil.copy(main.XLSX, vecchio)                # "Excel" tiene aperta questa versione
    add(client, description="Bar", amount=2, category="Svago")
    shutil.copy(vecchio, main.XLSX)                # ... e la salva sopra: il Bar sparisce
    main._invalidate()
    st = client.get("/api/state", params={"day": DAY.isoformat()}).json()
    assert st["went_back"] and "versione vecchia" in st["problem"]
    # le spese nuove non si scrivono sul file vecchio: restano in attesa
    assert add(client, description="Pane", amount=1, category="Spesa")["status"] == "queued"
    r = client.put("/api/budgets", json={"sheet": "Dicembre", "budgets": {"Spesa": 10}, "income": {}})
    assert r.status_code == 409
    # rimetto la versione dell'app: torna il Bar, e la spesa in attesa viene scritta
    assert client.post("/api/file/restore").status_code == 200
    st = client.get("/api/state", params={"day": DAY.isoformat()}).json()
    assert not st["went_back"] and not st["problem"] and st["pending"] == 0
    assert sorted(t["description"] for t in month(client)["transactions"]) == ["Bar", "Lidl", "Pane"]


def test_file_tornato_indietro_tengo_quello_che_ce(client):
    import shutil
    from server import main
    add(client)
    vecchio = main.XLSX.with_name("vecchio.xlsx")
    shutil.copy(main.XLSX, vecchio)
    add(client, description="Bar", amount=2, category="Svago")
    shutil.copy(vecchio, main.XLSX)
    main._invalidate()
    assert client.post("/api/file/keep").status_code == 200
    assert not client.get("/api/state").json()["went_back"]
    assert add(client, description="Pane", amount=1, category="Spesa")["status"] == "saved"
    assert sorted(t["description"] for t in month(client)["transactions"]) == ["Lidl", "Pane"]


def test_modifica_fatta_in_excel_non_e_un_problema(client):
    import openpyxl
    from server import main
    add(client)
    wb = openpyxl.load_workbook(main.XLSX)         # l'utente cambia una cella in Excel e salva
    wb["Dicembre"]["F10"] = "nota scritta in Excel"
    wb.save(main.XLSX)
    main._invalidate()
    assert not client.get("/api/state").json()["went_back"]
    assert add(client, description="Bar", amount=2, category="Svago")["status"] == "saved"


def test_categorie_suggerite_nei_viaggi(client):
    client.post("/api/trips", json={"name": "Lisbona"})
    def best(text):
        r = client.post("/api/suggest", json={"description": text, "trip": "Lisbona"}).json()
        return r["suggestions"][0]["category"] if r["suggestions"] else None
    assert best("Lidl") == "Cibo Spesa"              # parola chiave del mese → categoria del viaggio
    assert best("Airbnb centro") == "Alloggio"
    assert best("Ryanair") == "Trasporto Principale"
    assert best("Bolt") == "Trasporto Locale"
    # quello che scegli nei viaggi si impara
    body = {"trip": "Lisbona", "date": DAY.isoformat(), "description": "Pastel de nata", "amount": 2, "category": "Cibo Ristorazione"}
    assert client.post("/api/trips/expense", json=body).status_code == 200
    assert best("Pastel de nata") == "Cibo Ristorazione"


def test_promemoria_serale(client, monkeypatch):
    from server import main, reminders
    sent = []
    monkeypatch.setattr(reminders, "send", lambda sub, payload, data: sent.append(payload["title"]) or 201)
    assert client.get("/api/push/key").json()["key"]
    sub = {"endpoint": "https://web.push.apple.com/abc", "keys": {"p256dh": "x", "auth": "y"}}
    assert client.post("/api/push/subscribe", json={"subscription": sub, "time": "21:00"}).status_code == 200
    sera = dt.datetime(2026, 12, 10, 21, 5)
    assert main._reminders(dt.datetime(2026, 12, 10, 20, 0)) == 0       # troppo presto
    assert main._reminders(sera) == 1 and sent == ["Spese di oggi"]     # nessuna spesa oggi: avviso
    assert main._reminders(sera.replace(minute=30)) == 0                # una volta sola al giorno
    add(client, date="2026-12-11")
    assert main._reminders(dt.datetime(2026, 12, 11, 21, 1)) == 0       # spesa registrata: niente avviso
    assert client.post("/api/push/unsubscribe", json={"endpoint": sub["endpoint"]}).status_code == 200
    assert main._reminders(dt.datetime(2026, 12, 12, 21, 1)) == 0


def test_mese_con_viaggi_scritti_a_mano_non_raddoppia(client):
    import openpyxl
    from server import main, excel as X
    add(client)                                     # crea Dicembre
    wb = openpyxl.load_workbook(main.XLSX)
    wb["Dicembre"][X.MANUAL_TRIPS_CELL] = X.MANUAL_TRIPS_TEXT
    wb.save(main.XLSX)
    main._invalidate()
    client.post("/api/trips", json={"name": "Oslo"})
    body = {"trip": "Oslo", "date": DAY.isoformat(), "description": "Treno", "amount": 30, "category": "Trasporto Locale"}
    assert client.post("/api/trips/expense", json=body).status_code == 200
    assert not [t for t in month(client)["transactions"] if t["trip"]]
    assert month(client)["summary"]["total"] == 12.5


def test_ancora_da_pagare(client):
    """Abbonamenti non registrati = da pagare; spariscono quando una spesa del mese contiene il loro nome."""
    add(client)
    items = [{"name": "Netflix", "amount": 9.99, "day": 28}, {"name": "Palestra", "amount": 15, "day": 6}]
    assert client.put("/api/subscriptions", json={"sheet": "Dicembre", "items": items}).status_code == 200
    due = {d["name"]: d for d in month(client)["due"]}
    assert set(due) == {"Netflix", "Palestra"}
    assert due["Netflix"]["amount"] == 9.99 and due["Netflix"]["category"] == "Abbonamenti"
    add(client, description="Rata palestra dicembre", amount=16.5, category="Abbonamenti")
    assert [d["name"] for d in month(client)["due"]] == ["Netflix"]
