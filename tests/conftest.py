"""Prove automatiche: il server lavora su una copia del modello vuoto in una cartella temporanea.

Avvio:  ~/.local/bin/uv run --group test pytest -q
Non toccano mai il file vero né data/ (le variabili d'ambiente sono impostate prima di importare il server).
"""

import os
import shutil
import tempfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
TMP = Path(tempfile.mkdtemp(prefix="budget-prove-"))
os.environ.update(BUDGET_XLSX=str(TMP / "Budget.xlsx"), BUDGET_DATA=str(TMP / "data"),
                  BUDGET_BACKUPS=str(TMP / "backups"), BUDGET_AI="off", BUDGET_AUTOUPDATE="off")
shutil.copy(ROOT / "modello" / "Budget_Tracker_vuoto.xlsx", TMP / "Budget.xlsx")

from fastapi.testclient import TestClient  # noqa: E402

from server import main  # noqa: E402


@pytest.fixture
def client():
    """Un file nuovo (copia del modello vuoto) e dati vuoti per ogni prova."""
    shutil.copy(ROOT / "modello" / "Budget_Tracker_vuoto.xlsx", main.XLSX)
    shutil.rmtree(main.DATA, ignore_errors=True)
    main.DATA.mkdir(parents=True)
    main._invalidate()
    # niente "with": così non partono i lavori in sottofondo (abbonamenti, backup, aggiornamenti)
    yield TestClient(main.app, client=("127.0.0.1", 50000))
