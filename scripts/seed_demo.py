#!/usr/bin/env python3
"""Seed a realistic UK small-distributor demo dataset into warehouse2.

Direct-install edition: no containers are involved. The API runs
directly on this machine (uvicorn on http://127.0.0.1:8000) and the
few host-side steps run with the backend Python interpreter, working
directory set to the backend folder, code fed on stdin and payloads
base64-encoded in an environment variable, so nothing depends on
shell quoting. ``scripts/refresh-local-db.ps1`` in the repo runs it for
you with the right paths.

Dataset: "Demo Distribution Ltd", 2 warehouses with locations, 40
products (4 lot-tracked, supplier links, barcodes, reorder policies),
12 customers, 8 suppliers, trade/key-account/retail price lists, valued
opening stock, purchase orders through GRN + 3-way invoice + payment,
sales orders through allocation/picking/dispatch/invoice/receipt with
aged debtors, overhead journals, a bank statement import and an open
reconciliation with the last two lines left unmatched. Dates are
relative to the run date, so re-seeding after a reset re-ages the data
to "today".

Improvements over the sandbox original:
  * The demo login is created if missing (OPERATIONS + VIEWER plus the
    non-sensitive SUPERVISOR permissions as direct grants, no MFA -- the
    SUPERVISOR role itself now carries MFA-gated accounting scopes) instead
    of assuming somebody created it by hand. An existing user's
    password is never reset.
  * Temporary finance scopes are direct grants to the demo user, only
    the ones actually missing, revoked afterwards -- role bundles are
    never touched.
  * Deterministic barcodes (hashlib, not the per-process hash()).
  * ETag parsing tolerates a compressing proxy's "-gzip"/"-zstd"
    suffix (issue 126), although a direct install has no such proxy.
  * Exit code 3 when data already exists, so the PowerShell wrapper
    can treat "already seeded" as success and carry on.

Three steps still cannot go through the API with the demo roles, so
they use the app's own services directly, exactly as the sandbox seed
did: fiscal-year generation, opening/overhead journals
(control/system accounts), and backdated sales invoices (AR cutoff).
Everything else goes through the API, so GL journals, WAC,
allocations and aged balances are produced by the app itself.

Usage (normally via scripts/refresh-local-db.ps1):
    py -3 seed_demo.py --base-url http://127.0.0.1:8000 \
        --backend-dir C:\\Users\\msbuk\\Documents\\warehouse2\\backend
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import http.cookiejar
import json
import os
import subprocess
from pathlib import Path
import sys
import urllib.error
import urllib.request
import uuid
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP

NS = uuid.UUID("6f1d2c3a-0000-4000-8000-warehouse2seed".replace("warehouse2seed", "000000000001"))

TEMP_SCOPES = [
    "accounting:account:edit",
    "accounting:bank:edit",
    "accounting:journal:create",
    "accounting:journal:post",
    "accounting:reconciliation:finalise",
    "accounting:reconciliation:run",
    "accounting:vat:edit",
    "documents:design:edit",
    "finance:receipt:post",
    "purchasing:payment:create",
    "reports:financial:view",
]

TODAY = date.today()


def d(days_ago: int) -> str:
    return (TODAY - timedelta(days=days_ago)).isoformat()


def d_fwd(days: int) -> str:
    return (TODAY + timedelta(days=days)).isoformat()


def money(value) -> Decimal:
    return Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


class Api:
    def __init__(self, base_url: str):
        self.base = base_url.rstrip("/") + "/api/v1"
        self.cj = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(self.cj)
        )
        self.count = 0

    def req(self, method, path, data=None, headers=None, raw=None, ctype=None):
        h = {}
        body = raw
        if data is not None:
            body = json.dumps(data).encode()
            h["Content-Type"] = "application/json"
        if ctype:
            h["Content-Type"] = ctype
        if headers:
            h.update(headers)
        if method in ("POST", "PATCH", "PUT", "DELETE"):
            h.setdefault(
                "Idempotency-Key",
                str(uuid.uuid5(NS, f"{method} {path} {json.dumps(data, sort_keys=True, default=str) if data is not None else (raw[:200] if raw else '')}")),
            )
        request = urllib.request.Request(
            self.base + path, method=method, data=body, headers=h
        )
        try:
            with self.opener.open(request, timeout=60) as resp:
                payload = resp.read()
                self.count += 1
                return resp.status, (json.loads(payload) if payload else None), dict(resp.headers)
        except urllib.error.HTTPError as e:
            payload = e.read()
            try:
                detail = json.loads(payload)
            except Exception:
                detail = payload.decode(errors="ignore")
            raise RuntimeError(f"{method} {path} -> {e.code}: {detail}") from None

    def get(self, path):
        return self.req("GET", path)[1]

    def post(self, path, data=None, **kw):
        return self.req("POST", path, data if data is not None else {}, **kw)[1]

    def patch(self, path, data, version=None):
        headers = {"If-Match": f'"{version}"'} if version is not None else None
        return self.req("PATCH", path, data, headers=headers)[1]

    def list_all(self, path):
        sep = "&" if "?" in path else "?"
        rows, page = [], 1
        while True:
            payload = self.get(f"{path}{sep}page_size=100&page={page}")
            rows.extend(payload["data"])
            if page >= payload["pagination"]["pages"]:
                return rows
            page += 1


# ---------------------------------------------------------------------------
# Bootstrap (DB scope grant/revoke + fiscal year via app service)
# ---------------------------------------------------------------------------

class Bootstrap:
    """Host-side steps run directly with the backend interpreter.

    ``mode`` is "local" (default: run snippets with ``python_exe``,
    working directory ``backend_dir``, so ``app`` imports and the
    backend ``.env`` resolve exactly as they do for uvicorn) or
    "none" (API only; fiscal year, opening/overhead journals and
    backdated invoices are skipped or will fail, as in the sandbox
    seed's --bootstrap none).
    """

    def __init__(self, mode: str, login: str, backend_dir: str | None = None,
                 python_exe: str | None = None):
        self.mode = mode
        self.login = login
        self.backend_dir = backend_dir
        self.python_exe = python_exe or sys.executable
        self.granted: list[str] = []

    def _run(self, argv: list[str], stdin: str = "", env=None, cwd=None) -> str:
        if self.mode == "none":
            raise RuntimeError("bootstrap mode 'none' cannot run host commands")
        proc = subprocess.run(
            argv, input=stdin.encode(), capture_output=True,
            timeout=300, cwd=cwd, env=env,
        )
        if proc.returncode != 0:
            raise RuntimeError(
                f"bootstrap command failed ({' '.join(argv)}): "
                f"{proc.stderr.decode(errors='ignore')[-2000:]}"
            )
        return proc.stdout.decode(errors="ignore")

    def _api_python(self, code: str, payload=None) -> str:
        """Run Python against the backend, as uvicorn would see it.

        Code arrives on stdin (``python -``); the JSON payload travels
        base64-encoded in an environment variable, so nothing depends
        on shell quoting. The working directory is the backend folder
        so ``app`` imports and ``.env`` loading match the API process.
        """
        env = dict(os.environ)
        if payload is not None:
            env["SEED_PAYLOAD_B64"] = base64.b64encode(
                json.dumps(payload).encode()).decode()
        return self._run([self.python_exe, "-"], code,
                         env=env, cwd=self.backend_dir)

    def ensure_demo_user(self, password: str):
        """Create the demo login if missing; never reset its password."""
        code = (
            "import base64,json,os\n"
            "from sqlalchemy import select\n"
            "from app.core.config import get_settings\n"
            "from app.core.db import get_session_factory\n"
            "from app.core.security import hash_password\n"
            "from app.domains.identity.models import AppUser, Role, UserRole, RolePermission, UserPermission\n"
            "from app.domains.identity.policy import is_sensitive_permission\n"
            "payload=json.loads(base64.b64decode(os.environ['SEED_PAYLOAD_B64']))\n"
            "s=get_session_factory()()\n"
            "user=s.execute(select(AppUser).where(AppUser.login==payload['login'])).scalar_one_or_none()\n"
            "created=False\n"
            "if user is None:\n"
            "    settings=get_settings()\n"
            "    user=AppUser(login=payload['login'],display_name='Demo User',"
            "password_hash=hash_password(payload['password'],n=settings.scrypt_n,"
            "r=settings.scrypt_r,p=settings.scrypt_p),is_active=True,mfa_required=False)\n"
            "    s.add(user); s.flush(); created=True\n"
            "for code in ('OPERATIONS','VIEWER'):\n"
            "    role=s.execute(select(Role).where(Role.code==code)).scalar_one()\n"
            "    link=s.execute(select(UserRole).where(UserRole.user_id==user.id,"
            "UserRole.role_id==role.id,UserRole.revoked_at.is_(None))).scalar_one_or_none()\n"
            "    if link is None:\n"
            "        s.add(UserRole(user_id=user.id,role_id=role.id,assigned_by='seed'))\n"
            "# Supervisor now carries MFA-gated accounting scopes, so grant its\n"
            "# non-sensitive permissions directly instead of the role itself\n"
            "# (the demo login is deliberately no-MFA).\n"
            "supervisor=s.execute(select(Role).where(Role.code=='SUPERVISOR')).scalar_one()\n"
            "existing={g.permission_code for g in s.execute(select(UserPermission)"
            ".where(UserPermission.user_id==user.id)).scalars()}\n"
            "for grant in s.execute(select(RolePermission).where(RolePermission.role_id==supervisor.id)).scalars():\n"
            "    code=grant.permission_code\n"
            "    if code not in existing and not is_sensitive_permission(code):\n"
            "        s.add(UserPermission(user_id=user.id,permission_code=code,"
            "granted_by='seed',reason='demo supervisor access without MFA-gated scopes'))\n"
            "s.commit()\n"
            "print('created' if created else 'exists', payload['login'])\n"
        )
        out = self._api_python(code, {"login": self.login, "password": password})
        print(f"bootstrap: demo user {out.strip()}")

    def grant_scopes(self):
        """Direct-grant only the temporary scopes the user lacks."""
        code = (
            "import base64,json,os\n"
            "from sqlalchemy import select\n"
            "from app.core.db import get_session_factory\n"
            "from app.domains.identity.models import AppUser, UserPermission\n"
            "payload=json.loads(base64.b64decode(os.environ['SEED_PAYLOAD_B64']))\n"
            "s=get_session_factory()()\n"
            "user=s.execute(select(AppUser).where(AppUser.login==payload['login'])).scalar_one()\n"
            "existing={g.permission_code for g in s.execute(select(UserPermission)"
            ".where(UserPermission.user_id==user.id)).scalars()}\n"
            "granted=[]\n"
            "for code in payload['scopes']:\n"
            "    if code not in existing:\n"
            "        s.add(UserPermission(user_id=user.id,permission_code=code,"
            "granted_by='seed',reason='temporary demo-seed grant'))\n"
            "        granted.append(code)\n"
            "s.commit()\n"
            "print(json.dumps(granted))\n"
        )
        out = self._api_python(code, {"login": self.login, "scopes": TEMP_SCOPES})
        self.granted = json.loads(out.strip().splitlines()[-1])
        print(f"bootstrap: granted {len(self.granted)} temporary scopes to {self.login}")

    def revoke_scopes(self):
        if not self.granted:
            return
        code = (
            "import base64,json,os\n"
            "from sqlalchemy import select\n"
            "from app.core.db import get_session_factory\n"
            "from app.domains.identity.models import AppUser, UserPermission\n"
            "payload=json.loads(base64.b64decode(os.environ['SEED_PAYLOAD_B64']))\n"
            "s=get_session_factory()()\n"
            "user=s.execute(select(AppUser).where(AppUser.login==payload['login'])).scalar_one()\n"
            "for code in payload['scopes']:\n"
            "    grant=s.get(UserPermission,(user.id,code))\n"
            "    if grant is not None:\n"
            "        s.delete(grant)\n"
            "s.commit()\n"
            "print('revoked', len(payload['scopes']))\n"
        )
        self._api_python(code, {"login": self.login, "scopes": self.granted})
        print("bootstrap: revoked temporary scopes")
        self.granted = []

    def post_journals(self, journals):
        """Post journals through the app's internal journal seam.

        Manual API journals refuse control/system accounts (R2R-86), and
        opening balances (feature 00) are not built yet, so opening and
        cashbook-style overhead journals go through JournalPostingService
        with allow_control/allow_system directly against the backend. Source
        keys make re-runs idempotent.
        """
        code = (
            "import base64,json,os\n"
            "from datetime import date\n"
            "from decimal import Decimal\n"
            "from sqlalchemy import select\n"
            "from app.core.db import get_session_factory\n"
            "from app.domains.finance.ledger.models import Account\n"
            "from app.domains.finance.ledger.service import JournalPostingService\n"
            "journals=json.loads(base64.b64decode(os.environ['SEED_PAYLOAD_B64']))\n"
            "s=get_session_factory()()\n"
            "accounts={a.code:a for a in s.execute(select(Account)).scalars()}\n"
            "svc=JournalPostingService(s)\n"
            "for j in journals:\n"
            "    lines=[{'account_id':accounts[l['code']].id,'debit':Decimal(l['debit']),"
            "'credit':Decimal(l['credit']),'description':l.get('description')} for l in j['lines']]\n"
            "    entry=svc.post('seed',lines,date.fromisoformat(j['date']),"
            "description=j['description'],source=('SEED',j['key']),"
            "allow_control=True,allow_system=True)\n"
            "    print(j['key'],entry.journal_number)\n"
            "s.commit()\n"
        )
        out = self._api_python(code, journals)
        print("bootstrap: journals posted:", out.strip().replace("\n", "; "))

    def issue_sales_invoice(self, sales_order_id, lines, document_date):
        """Issue a backdated sales invoice via the app service.

        The AR cutoff rejects API invoices dated in a past period, so
        aged demo invoices are issued directly with
        today=document_date -- the same service the API route calls.
        """
        code = (
            "import base64,json,os,uuid\n"
            "from datetime import date\n"
            "from decimal import Decimal\n"
            "from app.core.db import get_session_factory\n"
            "from app.domains.sales.invoices.services import "
            "SalesInvoiceLineInput, SalesInvoiceService\n"
            "payload=json.loads(base64.b64decode(os.environ['SEED_PAYLOAD_B64']))\n"
            "s=get_session_factory()()\n"
            "doc=date.fromisoformat(payload['document_date'])\n"
            "inv=SalesInvoiceService(s).issue('seed',"
            "sales_order_id=uuid.UUID(payload['sales_order_id']),"
            "document_date=doc,today=doc,lines=[SalesInvoiceLineInput("
            "sales_order_line_id=uuid.UUID(l['sales_order_line_id']),"
            "quantity=Decimal(l['quantity']),"
            "shipment_line_id=uuid.UUID(l['shipment_line_id']),"
            "vat_code_id=uuid.UUID(l['vat_code_id'])) for l in payload['lines']])\n"
            "s.commit()\n"
            "print(json.dumps({'id':str(inv.id),'grand_total':str(inv.grand_total),"
            "'due_date':str(inv.due_date),'document_number':inv.document_number}))\n"
        )
        out = self._api_python(code, {"sales_order_id": sales_order_id,
                                      "lines": lines,
                                      "document_date": document_date})
        return json.loads(out.strip().splitlines()[-1])

    def ensure_fiscal_year(self):
        code = (
            "from app.core.db import get_session_factory\n"
            "from app.domains.finance.ledger.service import FiscalCalendarService\n"
            "from sqlalchemy import select\n"
            "from app.domains.finance.ledger.models import FiscalYear\n"
            "s=get_session_factory()()\n"
            "existing=s.execute(select(FiscalYear)).scalars().first()\n"
            "if existing is None:\n"
            "    fy=FiscalCalendarService(s).generate_fiscal_year(4, actor='seed')\n"
            "    s.commit(); print('created', fy.name, fy.start_date, fy.end_date)\n"
            "else:\n"
            "    print('exists', existing.name, existing.start_date, existing.end_date)\n"
        )
        out = self._api_python(code)
        print("bootstrap: fiscal year:", out.strip().splitlines()[-1] if out.strip() else "?")


# ---------------------------------------------------------------------------
# Demo dataset (fictional UK industrial distributor)
# ---------------------------------------------------------------------------

# sku, description, category, uom, cost, sell, reorder_point, supplier#, lot, expiry
PRODUCTS = [
    ("BOLT-M8-50", "Hex bolt M8 x 50mm zinc (box 100)", "FAS", "BOX", "8.40", "13.95", 20, 1, False, False),
    ("NUT-M8", "Hex nut M8 zinc (box 100)", "FAS", "BOX", "3.10", "5.60", 25, 1, False, False),
    ("WASH-M8", "Flat washer M8 (box 200)", "FAS", "BOX", "2.25", "4.20", 20, 1, False, False),
    ("SCREW-4025", "Wood screw 4.0 x 25mm (box 200)", "FAS", "BOX", "4.60", "7.95", 30, 1, False, False),
    ("ANCHOR-M10", "Through anchor M10 x 100mm (pack 50)", "FAS", "PACK", "11.20", "18.50", 12, 1, False, False),
    ("DRILL-BIT-SET", "HSS drill bit set 19pc", "TL", "EA", "14.75", "24.99", 15, 2, False, False),
    ("ANGLE-GRINDER", "Angle grinder 115mm 900W", "TL", "EA", "38.50", "59.95", 8, 2, False, False),
    ("TAPE-5M", "Tape measure 5m", "TL", "EA", "4.90", "8.95", 40, 2, False, False),
    ("SPANNER-SET", "Combination spanner set 12pc", "TL", "EA", "19.80", "32.50", 10, 2, False, False),
    ("HEX-KEY-SET", "Hex key set ball-end 9pc", "TL", "EA", "6.40", "11.25", 25, 2, False, False),
    ("CABLE-25-100", "Twin & earth cable 2.5mm 100m drum", "ELC", "EA", "52.00", "74.95", 10, 3, False, False),
    ("LED-BATTEN", "LED batten 1500mm 40W", "ELC", "EA", "16.90", "27.50", 20, 3, False, False),
    ("SOCKET-2G", "Double socket 13A white", "ELC", "EA", "2.85", "4.95", 60, 3, False, False),
    ("CONDUIT-20", "PVC conduit 20mm x 3m", "ELC", "EA", "1.65", "2.95", 80, 3, False, False),
    ("CABLE-TIE-300", "Cable ties 300mm black (pack 100)", "ELC", "PACK", "2.40", "4.50", 50, 3, False, False),
    ("PIPE-CU15", "Copper pipe 15mm x 3m", "PLB", "EA", "9.80", "14.75", 30, 4, False, False),
    ("VALVE-BALL15", "Ball valve 15mm lever", "PLB", "EA", "5.60", "9.40", 35, 4, False, False),
    ("FIT-ELBOW15", "Compression elbow 15mm (pack 10)", "PLB", "PACK", "6.20", "10.25", 25, 4, False, False),
    ("TRAP-40", "Bottle trap 40mm chrome", "PLB", "EA", "7.30", "12.60", 15, 4, False, False),
    ("PTFE-TAPE", "PTFE tape 12mm x 12m", "PLB", "EA", "0.55", "1.20", 120, 4, False, False),
    ("BOX-403030", "Cardboard box 400x300x300 (pack 25)", "PKG", "PACK", "9.50", "15.95", 40, 5, False, False),
    ("TAPE-PACK-BRN", "Packing tape brown 48mm x 66m", "PKG", "EA", "1.10", "2.10", 100, 5, False, False),
    ("WRAP-500", "Pallet wrap 500mm x 250m", "PKG", "EA", "6.75", "10.95", 35, 5, False, False),
    ("PALLET-EURO", "Euro pallet 1200x800 new", "PKG", "EA", "11.50", "16.95", 50, 5, False, False),
    ("LABEL-A4", "A4 labels 21-up (pack 100 sheets)", "PKG", "PACK", "8.90", "14.50", 20, 5, False, False),
    ("GLOVE-NIT-L", "Nitrile gloves large (box 100)", "SAF", "BOX", "5.90", "9.75", 45, 6, True, False),
    ("GOGGLE-CLEAR", "Safety goggles clear anti-fog", "SAF", "EA", "3.40", "6.25", 40, 6, False, False),
    ("MASK-FFP2", "FFP2 respirator masks (pack 20)", "SAF", "PACK", "7.80", "12.95", 30, 6, True, True),
    ("VEST-HIVIS-L", "Hi-vis vest large yellow", "SAF", "EA", "2.60", "4.95", 50, 6, False, False),
    ("BOOT-SIZE9", "Safety boots size 9 S3", "SAF", "EA", "29.50", "44.95", 12, 6, False, False),
    ("ADHESIVE-EPOXY", "Epoxy adhesive 2-part 25ml", "CHM", "EA", "3.85", "6.95", 35, 7, True, True),
    ("LUBE-WD400", "Multi-use lubricant spray 400ml", "CHM", "EA", "3.20", "5.95", 48, 7, True, False),
    ("CLEANER-DEG", "Degreaser concentrate 5L", "CHM", "EA", "11.40", "18.25", 15, 7, False, False),
    ("PAINT-PRIMER", "Metal primer grey 750ml", "CHM", "EA", "6.90", "11.50", 20, 7, False, False),
    ("SEALANT-SIL", "Silicone sealant clear 310ml", "CHM", "EA", "2.95", "5.25", 60, 7, False, False),
    ("STEEL-ANGLE-3M", "Steel angle 40x40x4mm 3m", "RM", "EA", "13.60", "19.95", 18, 8, False, False),
    ("ALI-SHEET-2MM", "Aluminium sheet 2mm 1000x500", "RM", "EA", "18.25", "27.95", 10, 8, False, False),
    ("TIMBER-CLS-24", "CLS timber 38x89mm 2.4m", "RM", "EA", "4.85", "7.60", 60, 8, False, False),
    ("PLY-18-1220", "Plywood 18mm 1220x2440", "RM", "EA", "34.00", "49.95", 8, 8, False, False),
    ("ROD-THREADED-M10", "Threaded rod M10 x 1m zinc", "RM", "EA", "2.75", "4.60", 70, 8, False, False),
]

SUPPLIERS = [
    ("SUP-FAST", "Fastenings Direct Ltd", "Leeds", "LS10 1AB", 30, 3),
    ("SUP-TOOL", "ToolSource UK Ltd", "Sheffield", "S9 2AB", 30, 4),
    ("SUP-ELEC", "VoltEdge Electrical Ltd", "Birmingham", "B7 4AB", 30, 3),
    ("SUP-PLUMB", "FlowLine Plumbing Supplies Ltd", "Bristol", "BS2 8AB", 30, 2),
    ("SUP-PACK", "PackRight Packaging Ltd", "Milton Keynes", "MK9 1AB", 14, 2),
    ("SUP-SAFE", "SafeWork PPE Ltd", "Manchester", "M17 1AB", 30, 3),
    ("SUP-CHEM", "ChemBond Industrial Ltd", "Widnes", "WA8 7AB", 30, 5),
    ("SUP-METAL", "MetalStock Distribution Ltd", "Scunthorpe", "DN16 1AB", 45, 5),
]

# code, name, city, postcode, credit limit, terms days, group
CUSTOMERS = [
    ("CUST-HARBOUR", "Harbour Engineering Ltd", "Poole", "BH15 1AB", "25000", 30, "TRADE"),
    ("CUST-NORTHGATE", "Northgate Building Services Ltd", "Leeds", "LS11 5AB", "40000", 30, "KEY"),
    ("CUST-AVON", "Avon Facilities Management Ltd", "Bristol", "BS1 4AB", "15000", 30, "TRADE"),
    ("CUST-KINGS", "Kingsway Electrical Contractors Ltd", "Southampton", "SO15 1AB", "20000", 30, "TRADE"),
    ("CUST-MILL", "Millbrook Manufacturing Ltd", "Derby", "DE21 4AB", "30000", 45, "KEY"),
    ("CUST-COAST", "Coastal Property Maintenance Ltd", "Bournemouth", "BH2 5AB", "10000", 14, "TRADE"),
    ("CUST-PEAK", "Peak District Joinery Ltd", "Buxton", "SK17 6AB", "12000", 30, "TRADE"),
    ("CUST-RIVER", "Riverdale Housing Association", "Exeter", "EX2 8AB", "50000", 30, "PUBLIC"),
    ("CUST-ORCHARD", "Orchard Farm Supplies Ltd", "Taunton", "TA1 2AB", "8000", 30, "TRADE"),
    ("CUST-GRANITE", "Granite City Civils Ltd", "Aberdeen", "AB12 3AB", "35000", 30, "KEY"),
    ("CUST-LITTLE", "Little Acorn Retail Group Ltd", "Salisbury", "SP1 2AB", "6000", 14, "TRADE"),
    ("CUST-OLDMILL", "Old Mill Restoration Ltd", "Dorchester", "DT1 1AB", "5000", 30, "TRADE"),
]


class Seed:
    def __init__(self, api: Api, bootstrap=None):
        self.api = api
        self.bootstrap = bootstrap
        self.bank_movements = []  # (date, signed amount, reference, description)
        self.stats = {}

    def bump(self, key, n=1):
        self.stats[key] = self.stats.get(key, 0) + n

    # -- master data ---------------------------------------------------------
    def master_data(self):
        api = self.api
        profile = api.get("/documents/company-profile")
        api.patch("/documents/company-profile", {
            "company_name": "Demo Distribution Ltd",
            "address_line1": "Unit 4, Ferndown Industrial Estate",
            "address_line2": "Wimborne Road",
            "city": "Ferndown",
            "county": "Dorset",
            "postcode": "BH21 7AB",
            "country_code": "GB",
            "vat_registration_number": "GB 999 9999 73",
            "phone": "01202 555010",
            "email": "sales@demo-distribution.example",
        }, version=profile["version"])
        print("company profile set")

        self.accounts = {a["code"]: a for a in api.list_all("/accounts")}
        for code, name, atype in [
            ("5200", "Rent", "EXPENSE"),
            ("5300", "Wages & Salaries", "EXPENSE"),
            ("5400", "Utilities", "EXPENSE"),
            ("5500", "Delivery Costs", "EXPENSE"),
        ]:
            if code not in self.accounts:
                self.accounts[code] = api.post("/accounts", {
                    "code": code, "name": name, "account_type": atype,
                })

        self.vat = {v["code"]: v for v in api.list_all("/vat-codes")}
        rates = {"STANDARD": "20", "REDUCED": "5", "ZERO": "0", "EXEMPT": "0", "OUTSIDE": "0"}
        for code, rate in rates.items():
            v = self.vat[code]
            if not v["rates"]:
                api.post(f"/vat-codes/{v['id']}/rates", {
                    "rate_pct": rate, "valid_from": d(270),
                })
            if v.get("output_account_id") is None or v.get("input_account_id") is None:
                _, _, resp_headers = api.req("GET", f"/vat-codes/{v['id']}")
                etag = resp_headers.get("ETag") or resp_headers.get("etag") or '"1"'
                self.vat[code] = api.patch(f"/vat-codes/{v['id']}", {
                    "output_account_id": self.accounts["2200"]["id"],
                    "input_account_id": self.accounts["2300"]["id"],
                }, version=int(etag.strip('"').split("-")[0]))  # tolerate -gzip/-zstd (issue 126)
        self.vat_std = self.vat["STANDARD"]["id"]
        print("VAT codes wired with rates")

        self.uoms = {u["code"]: u for u in api.list_all("/uoms")}
        for code, desc in [("BOX", "Box"), ("PACK", "Pack"), ("M", "Metre"), ("L", "Litre")]:
            if code not in self.uoms:
                self.uoms[code] = api.post("/uoms", {
                    "code": code, "description": desc, "precision": 0,
                })
        self.categories = {c["code"]: c for c in api.list_all("/product-categories")}
        self.types = {t["code"]: t for t in api.list_all("/product-types")}

        self.terms = {}
        for days in (14, 30, 45):
            self.terms[days] = api.post("/payment-terms", {
                "code": f"NET{days}", "name": f"Net {days} days", "days": days,
            })
        self.methods = {m["code"]: m for m in api.list_all("/payment-methods")}

        self.warehouses = {}
        self.locations = {}
        for code, name, addr in [
            ("MAIN", "Ferndown Main Warehouse", "Unit 4, Ferndown Industrial Estate, BH21 7AB"),
            ("NORTH", "Leeds Northern Depot", "Unit 9, Cross Green Industrial Estate, Leeds LS9 0AB"),
        ]:
            wh = api.post("/warehouses", {"code": code, "name": name, "address": addr})
            self.warehouses[code] = wh
            for loc_code, loc_name, loc_type, zone in [
                ("GOODS-IN", "Goods in", "STAGING", "IN"),
                ("BULK-01", "Bulk storage 01", "BULK", "B"),
                ("PICK-A01", "Pick face A01", "PICKING", "A"),
                ("PICK-A02", "Pick face A02", "PICKING", "A"),
                ("QC-HOLD", "QC hold", "QC_HOLD", "Q"),
            ]:
                loc = api.post("/locations", {
                    "warehouse_id": wh["id"], "code": loc_code, "name": loc_name,
                    "location_type": loc_type, "zone": zone,
                })
                self.locations[(code, loc_code)] = loc
        print("warehouses + locations created")

        self.suppliers = []
        for i, (code, name, city, pc, term_days, lead) in enumerate(SUPPLIERS, 1):
            sup = api.post("/suppliers", {
                "code": code, "name": name,
                "payment_term_id": self.terms[term_days]["id"],
                "vat_registration_number": f"GB 8{i}0 0000 {10 + i}",
                "currency": "GBP",
                "email": f"orders@{code.lower().replace('sup-', '')}-demo.example",
                "phone": f"0113 555 01{i:02d}",
                "lead_time_days": lead,
                "address_line1": f"Unit {i}, Demo Trade Park",
                "city": city, "postcode": pc, "country_code": "GB",
                "vat_code_id": self.vat_std,
            })
            self.suppliers.append(sup)

        self.products = {}
        for (sku, desc, cat, uom, cost, sell, rop, sup_no, lot, expiry) in PRODUCTS:
            payload = {
                "sku": sku, "description": desc,
                "category_code": self.categories[cat]["code"],
                "type_code": self.types["STANDARD"]["code"],
                "uom_id": self.uoms[uom]["id"],
                "retail_price": sell,
                "lead_time_days": SUPPLIERS[sup_no - 1][5],
                "net_weight_kg": "1.000", "gross_weight_kg": "1.100",
                "unit_volume_m3": "0.010",
                "lot_tracked": lot, "expiry_tracked": expiry,
                "vat_code_id": self.vat_std,
            }
            if lot:
                payload["lot_policy"] = "FEFO"
            product = api.post("/products", payload)
            product["_cost"] = Decimal(cost)
            product["_sell"] = Decimal(sell)
            product["_rop"] = rop
            product["_supplier"] = self.suppliers[sup_no - 1]
            product["_lot"] = lot
            product["_expiry"] = expiry
            self.products[sku] = product
            api.post(f"/products/{product['id']}/suppliers", {
                "supplier_id": product["_supplier"]["id"],
                "lead_time_days": SUPPLIERS[sup_no - 1][5],
                "unit_cost": cost, "moq": "1", "is_default": True,
            })
            api.post(f"/products/{product['id']}/barcodes", {
                "barcode": "50" + f"{int(hashlib.sha256(sku.encode()).hexdigest()[:12], 16) % 10**11:011d}",
                "is_primary": True,
            })
        self.stats["products"] = len(self.products)
        print(f"{len(self.products)} products, {len(self.suppliers)} suppliers")

        # Product-warehouse links + reorder policies
        for sku, product in self.products.items():
            for wh_code in ("MAIN", "NORTH"):
                link = api.post("/product-warehouses", {
                    "product_id": product["id"],
                    "warehouse_id": self.warehouses[wh_code]["id"],
                    "default_location_id": self.locations[(wh_code, "PICK-A01")]["id"],
                })
                rop = product["_rop"] if wh_code == "MAIN" else max(2, product["_rop"] // 2)
                api.patch(f"/planning/policies/{link['id']}", {
                    "reorder_point": str(rop),
                    "safety_stock": str(max(1, rop // 3)),
                    "moq": "1",
                    "lead_time_days": product["lead_time_days"],
                    "planning_method": "MANUAL",
                }, version=link["version"])
        print("product-warehouse links + reorder points set")

        # Price lists: trade (all), key-account (customer-specific), retail
        def price_range(factor):
            return [{
                "valid_from": d(90),
                "products": [
                    {
                        "product_id": p["id"],
                        "unit_price": str(money(p["_sell"] * factor)),
                        "breaks": [
                            {"min_qty": "25", "unit_price": str(money(p["_sell"] * factor * Decimal("0.95")))}
                        ],
                    }
                    for p in self.products.values()
                ],
            }]

        self.trade_list = api.post("/price-lists", {
            "name": "Trade 2026", "ranges": price_range(Decimal("1")),
        })
        self.retail_list = api.post("/price-lists", {
            "name": "Retail", "ranges": price_range(Decimal("1.15")),
        })

        self.groups = {}
        for code, name, plist in [
            ("TRADE", "Trade", self.trade_list),
            ("KEY", "Key accounts", None),
            ("PUBLIC", "Public sector", self.trade_list),
        ]:
            payload = {"code": code, "name": name}
            if plist:
                payload["default_price_list_id"] = plist["id"]
            self.groups[code] = api.post("/customer-groups", payload)

        self.customers = {}
        for i, (code, name, city, pc, limit, term_days, group) in enumerate(CUSTOMERS, 1):
            cust = api.post("/customers", {
                "code": code, "name": name,
                "payment_term_id": self.terms[term_days]["id"],
                "credit_limit": limit, "currency": "GBP",
                "vat_registration_number": f"GB 7{i}0 0000 {20 + i}",
                "customer_group_id": self.groups[group]["id"],
                "credit_warn_only": code == "CUST-LITTLE",
                "email": f"accounts@{code.lower().replace('cust-', '')}-demo.example",
                "phone": f"01202 555 02{i:02d}",
                "address_line1": f"{i} Demo Business Park",
                "city": city, "postcode": pc, "country_code": "GB",
                "vat_code_id": self.vat_std,
            })
            if code == "CUST-OLDMILL":
                cust = api.post(f"/customers/{cust['id']}/hold",
                                {"reason": "Demo: account on stop pending payment."})
            self.customers[code] = cust
        self.stats["customers"] = len(self.customers)

        # Customer-specific key-account lists (-7.5%)
        for code in ("CUST-NORTHGATE", "CUST-MILL", "CUST-GRANITE"):
            api.post("/price-lists", {
                "name": f"Key account - {self.customers[code]['name']}",
                "customer_id": self.customers[code]["id"],
                "ranges": price_range(Decimal("0.925")),
            })
        print("customers, groups, price lists created")

        # Bank account (existing seeded Main Bank Account)
        bank = api.list_all("/bank-accounts")[0]
        self.bank = api.patch(f"/bank-accounts/{bank['id']}", {
            "name": "Demo Current Account",
            "account_number": "12345678",
            "sort_code": "20-00-00",
            "opening_balance": "25000",
            "opening_balance_date": d(75),
        }, version=bank["version"])
        print("bank account set")

    # -- opening stock ---------------------------------------------------------
    def opening_stock(self):
        api = self.api
        total_value = Decimal("0")
        for wh_code, factor, loc_code in [("MAIN", 3, "PICK-A01"), ("NORTH", 1, "BULK-01")]:
            lines = []
            for idx, (sku, p) in enumerate(sorted(self.products.items())):
                if wh_code == "NORTH" and idx % 5 in (3, 4):
                    continue  # northern depot stocks ~60% of range
                qty = p["_rop"] * factor + (idx % 7)
                if wh_code == "NORTH":
                    qty = max(2, qty // 2)
                line = {
                    "product_id": p["id"],
                    "location_id": self.locations[(wh_code, loc_code)]["id"],
                    "quantity": str(qty),
                    "unit_cost": str(p["_cost"]),
                }
                if p["_lot"]:
                    line["lot_number"] = f"LOT-{sku}-{wh_code}-01"
                    line["supplier_id"] = p["_supplier"]["id"]
                    line["received_date"] = d(74)
                    if p["_expiry"]:
                        line["expiry_date"] = d_fwd(300)
                lines.append(line)
                total_value += Decimal(qty) * p["_cost"]
            # Chunk to keep request sizes sane
            for i in range(0, len(lines), 20):
                api.post("/stock/movements", {
                    "movement_type": "IN",
                    "warehouse_id": self.warehouses[wh_code]["id"],
                    "source_type": "OPENING",
                    "source_id": f"seed-opening-{wh_code}-{i // 20}",
                    "lines": lines[i:i + 20],
                })
                self.bump("opening_stock_lines", len(lines[i:i + 20]))
        self.opening_stock_value = money(total_value)
        print(f"opening stock value £{self.opening_stock_value}")

        # Opening journal: stock IN has no GL, so agree inventory + bank
        # to retained earnings. Manual API journals refuse control/system
        # accounts and feature 00 (opening balances) is not built, so this
        # goes through the app journal service directly against the backend.
        opening_bank = Decimal("25000")
        if self.bootstrap:
            self.bootstrap.post_journals([{
                "key": "opening-balances",
                "date": d(75),
                "description": "Opening balances (demo seed)",
                "lines": [
                    {"code": "1300", "debit": str(self.opening_stock_value),
                     "credit": "0", "description": "Opening inventory"},
                    {"code": "1100", "debit": str(opening_bank),
                     "credit": "0", "description": "Opening bank balance"},
                    {"code": "3200", "debit": "0",
                     "credit": str(money(self.opening_stock_value + opening_bank)),
                     "description": "Opening retained earnings"},
                ],
            }])
            self.bump("journals")
        else:
            print("WARNING: no bootstrap; opening GL journal skipped")

    # -- purchasing ------------------------------------------------------------
    def purchase_order(self, supplier_no, wh_code, order_days_ago, lines,
                       receipt=None, invoice=None, payment=None, reference=""):
        """lines: [(sku, qty)]; receipt: (days_ago, fraction);
        invoice: days_ago; payment: (days_ago, fraction_of_gross)."""
        api = self.api
        supplier = self.suppliers[supplier_no - 1]
        po = api.post("/purchase-orders", {
            "initial_status": 20,
            "supplier_id": supplier["id"],
            "warehouse_id": self.warehouses[wh_code]["id"],
            "order_date": d(order_days_ago),
            "payment_term_id": supplier["payment_term_id"],
            "reference": reference or f"Seed PO {supplier['code']}",
            "lines": [
                {
                    "product_id": self.products[sku]["id"],
                    "quantity": str(qty),
                    "unit_cost": str(self.products[sku]["_cost"]),
                    "expected_date": d(max(0, order_days_ago - 4)) if receipt else d_fwd(5),
                    "vat_code_id": self.vat_std,
                }
                for sku, qty in lines
            ],
        })
        po = api.post(f"/purchase-orders/{po['id']}/confirm", {})
        self.bump("purchase_orders")
        result = {"po": po}
        if receipt:
            receipt_days, fraction = receipt
            grn_lines = []
            for po_line, (sku, qty) in zip(po["lines"], lines):
                recv_qty = max(1, int(qty * fraction))
                line = {
                    "purchase_order_line_id": po_line["id"],
                    "quantity": str(recv_qty),
                    "location_id": self.locations[(wh_code, "GOODS-IN")]["id"],
                }
                if self.products[sku]["_lot"]:
                    line["lot_number"] = f"LOT-{sku}-GRN-{order_days_ago}"
                    if self.products[sku]["_expiry"]:
                        line["expiry_date"] = d_fwd(330)
                grn_lines.append(line)
            grn = api.post("/goods-receipts", {
                "purchase_order_id": po["id"],
                "receipt_date": d(receipt_days),
                "reference": f"DN-{po['document_number']}",
                "lines": grn_lines,
            })
            self.bump("goods_receipts")
            result["grn"] = grn
            if invoice is not None:
                by_product = {prod["id"]: prod for prod in self.products.values()}
                inv_lines = []
                for grn_line in grn["lines"]:
                    inv_lines.append({
                        "purchase_order_line_id": grn_line["purchase_order_line_id"],
                        "goods_receipt_line_id": grn_line["id"],
                        "quantity": str(grn_line["quantity"]),
                        "unit_cost": str(by_product[grn_line["product_id"]]["_cost"]),
                        "vat_code_id": self.vat_std,
                    })
                pinv = api.post("/purchase-invoices", {
                    "purchase_order_id": po["id"],
                    "invoice_reference": f"{supplier['code']}-INV-{order_days_ago}",
                    "document_date": d(invoice),
                    "lines": inv_lines,
                })
                self.bump("purchase_invoices")
                result["invoice"] = pinv
                if payment:
                    pay_days, pay_fraction = payment
                    amount = money(Decimal(str(pinv["grand_total"])) * Decimal(str(pay_fraction)))
                    pay = api.post("/payments", {
                        "payment_type": "PAYMENT",
                        "supplier_id": supplier["id"],
                        "bank_account_id": self.bank["id"],
                        "payment_method_id": self.methods["BACS"]["id"],
                        "amount": str(amount),
                        "document_date": d(pay_days),
                        "reference": f"BACS {supplier['code']}",
                        "allocations": [{
                            "purchase_invoice_id": pinv["id"],
                            "amount": str(amount),
                        }],
                    })
                    self.bump("payments")
                    result["payment"] = pay
                    self.bank_movements.append((
                        d(pay_days), -amount, f"BACS {supplier['code']}",
                        f"Payment to {supplier['name']}",
                    ))
        return result

    def purchasing(self):
        self.purchase_order(1, "MAIN", 68,
                            [("BOLT-M8-50", 40), ("NUT-M8", 50), ("SCREW-4025", 60)],
                            receipt=(65, 1.0), invoice=64, payment=(34, 1.0))
        self.purchase_order(2, "MAIN", 55,
                            [("DRILL-BIT-SET", 25), ("TAPE-5M", 80), ("HEX-KEY-SET", 40)],
                            receipt=(52, 1.0), invoice=51, payment=(20, 0.6))
        self.purchase_order(3, "NORTH", 40,
                            [("LED-BATTEN", 40), ("SOCKET-2G", 120), ("CABLE-TIE-300", 60)],
                            receipt=(37, 0.6), invoice=36)
        self.purchase_order(4, "MAIN", 18,
                            [("PIPE-CU15", 50), ("VALVE-BALL15", 40), ("PTFE-TAPE", 200)],
                            receipt=(15, 1.0), invoice=14)
        self.purchase_order(5, "MAIN", 10,
                            [("BOX-403030", 80), ("WRAP-500", 50), ("TAPE-PACK-BRN", 150)])
        self.purchase_order(6, "NORTH", 4,
                            [("GLOVE-NIT-L", 60), ("MASK-FFP2", 40), ("VEST-HIVIS-L", 60)])
        self.purchase_order(7, "MAIN", 25,
                            [("ADHESIVE-EPOXY", 50), ("LUBE-WD400", 72), ("SEALANT-SIL", 90)],
                            receipt=(22, 1.0))  # GRNI outstanding, no invoice yet
        self.purchase_order(8, "MAIN", 80,
                            [("TIMBER-CLS-24", 100), ("ROD-THREADED-M10", 100)],
                            receipt=(76, 1.0), invoice=75, payment=(45, 1.0))
        print("purchasing chain seeded")

    # -- sales -----------------------------------------------------------------
    def sales_order(self, customer_code, wh_code, order_days_ago, lines,
                    ship_days_ago=None, invoice_days_ago=None, receipt=None,
                    acknowledge=True, pick_only=False, reference=""):
        """lines: [(sku, qty)]; receipt: (days_ago, fraction_of_gross)."""
        api = self.api
        customer = self.customers[customer_code]
        so = api.post("/sales-orders", {
            "initial_status": 20,
            "customer_id": customer["id"],
            "warehouse_id": self.warehouses[wh_code]["id"],
            "order_date": d(order_days_ago),
            "required_date": d(max(0, order_days_ago - 3)) if ship_days_ago else d_fwd(4),
            "payment_term_id": customer["payment_term_id"],
            "price_list_id": self.trade_list["id"],
            "reference": reference or f"Seed SO {customer_code}",
            "lines": [
                {
                    "product_id": self.products[sku]["id"],
                    "quantity": str(qty),
                    "vat_code_id": self.vat_std,
                }
                for sku, qty in lines
            ],
        })
        self.bump("sales_orders")
        result = {"so": so}
        if not acknowledge:
            return result
        so = api.post(f"/sales-orders/{so['id']}/acknowledge", {})
        result["so"] = so
        if ship_days_ago is None and not pick_only:
            return result  # open, allocated
        shipments = api.post("/shipments", {
            "sales_order_id": so["id"], "warehouse_id": self.warehouses[wh_code]["id"],
        })["data"]
        if not shipments:
            raise RuntimeError(f"no shipment created for {so['document_number']}")
        shipment = shipments[0]
        api.post(f"/shipments/{shipment['id']}/pick", {
            "lines": [
                {"shipment_line_id": line["id"],
                 "quantity_picked": str(line["quantity_allocated"])}
                for line in shipment["lines"]
            ],
        })
        api.post(f"/shipments/{shipment['id']}/packages", {
            "packages": [{"weight_kg": "12.5", "dimensions_text": "60x40x40cm"}],
        })
        self.bump("shipments")
        result["shipment"] = shipment
        if pick_only:
            return result
        dispatched = api.post(f"/shipments/{shipment['id']}/dispatch", {
            "carrier": "DPD Local",
            "tracking_number": f"DEMO{abs(hash(so['id'])) % 10**10:010d}",
            "dispatch_date": d(ship_days_ago),
        })
        result["shipment"] = dispatched
        if invoice_days_ago is not None:
            inv_lines = []
            for ship_line in dispatched["lines"]:
                qty = ship_line["quantity_shipped"] or ship_line["quantity_allocated"]
                inv_lines.append({
                    "sales_order_line_id": ship_line["sales_order_line_id"],
                    "shipment_line_id": ship_line["id"],
                    "quantity": str(qty),
                    "vat_code_id": self.vat_std,
                })
            invoice_date = TODAY - timedelta(days=invoice_days_ago)
            if self.bootstrap and invoice_date.replace(day=1) < TODAY.replace(day=1):
                # Past-period invoice: AR cutoff blocks the API route.
                sinv = self.bootstrap.issue_sales_invoice(
                    so["id"], inv_lines, invoice_date.isoformat())
            else:
                sinv = api.post("/sales-invoices", {
                    "sales_order_id": so["id"],
                    "document_date": invoice_date.isoformat(),
                    "lines": inv_lines,
                })
            self.bump("sales_invoices")
            result["invoice"] = sinv
            if receipt:
                receipt_days, fraction = receipt
                amount = money(Decimal(str(sinv["grand_total"])) * Decimal(str(fraction)))
                pay = api.post("/payments", {
                    "payment_type": "RECEIPT",
                    "customer_id": customer["id"],
                    "bank_account_id": self.bank["id"],
                    "payment_method_id": self.methods["BACS"]["id"],
                    "amount": str(amount),
                    "document_date": d(receipt_days),
                    "reference": f"BACS {customer_code}",
                    "allocations": [{
                        "sales_invoice_id": sinv["id"],
                        "amount": str(amount),
                    }],
                })
                self.bump("receipts")
                result["receipt"] = pay
                self.bank_movements.append((
                    d(receipt_days), amount, f"BACS {customer_code}",
                    f"Receipt from {customer['name']}",
                ))
        return result

    def sales(self):
        self.sales_order("CUST-HARBOUR", "MAIN", 66,
                         [("BOLT-M8-50", 20), ("DRILL-BIT-SET", 10), ("GLOVE-NIT-L", 30)],
                         ship_days_ago=64, invoice_days_ago=64, receipt=(34, 1.0))
        self.sales_order("CUST-NORTHGATE", "NORTH", 52,
                         [("LED-BATTEN", 30), ("SOCKET-2G", 80), ("CABLE-TIE-300", 40)],
                         ship_days_ago=50, invoice_days_ago=50, receipt=(15, 0.5))
        self.sales_order("CUST-AVON", "MAIN", 38,
                         [("BOX-403030", 40), ("WRAP-500", 25), ("TAPE-PACK-BRN", 60)],
                         ship_days_ago=36, invoice_days_ago=36)
        self.sales_order("CUST-KINGS", "MAIN", 20,
                         [("CABLE-25-100", 8), ("CONDUIT-20", 60), ("LED-BATTEN", 15)],
                         ship_days_ago=18, invoice_days_ago=18)
        self.sales_order("CUST-MILL", "MAIN", 8,
                         [("STEEL-ANGLE-3M", 20), ("ROD-THREADED-M10", 50), ("SPANNER-SET", 8)],
                         ship_days_ago=6, invoice_days_ago=6)
        self.sales_order("CUST-COAST", "MAIN", 3,
                         [("SEALANT-SIL", 40), ("PAINT-PRIMER", 15), ("VEST-HIVIS-L", 30)])
        self.sales_order("CUST-PEAK", "NORTH", 1,
                         [("TIMBER-CLS-24", 40), ("SCREW-4025", 30), ("PLY-18-1220", 6)])
        self.sales_order("CUST-RIVER", "MAIN", 12,
                         [("PIPE-CU15", 25), ("VALVE-BALL15", 20), ("TRAP-40", 10)],
                         pick_only=True)
        self.sales_order("CUST-ORCHARD", "MAIN", 45,
                         [("MASK-FFP2", 20), ("GOGGLE-CLEAR", 25), ("BOOT-SIZE9", 6)],
                         ship_days_ago=43, invoice_days_ago=43, receipt=(13, 1.0))
        self.sales_order("CUST-GRANITE", "NORTH", 28,
                         [("ANCHOR-M10", 15), ("ANGLE-GRINDER", 4), ("HEX-KEY-SET", 20)],
                         ship_days_ago=26, invoice_days_ago=26, receipt=(5, 0.4))
        # One planned (draft) order, not acknowledged
        self.sales_order("CUST-LITTLE", "MAIN", 0,
                         [("LABEL-A4", 10), ("BOX-403030", 20)],
                         acknowledge=False)
        print("sales chain seeded")

    # -- overheads, bank statement, reconciliation -----------------------------
    def overheads_and_bank(self):
        api = self.api
        journals = [
            (60, "Rent - Ferndown unit", "5200", "1850"),
            (30, "Rent - Ferndown unit", "5200", "1850"),
            (2, "Rent - Ferndown unit", "5200", "1850"),
            (45, "Wages - warehouse team", "5300", "6400"),
            (15, "Wages - warehouse team", "5300", "6400"),
            (40, "Utilities - electricity", "5400", "420"),
            (10, "Utilities - electricity", "5400", "465"),
            (7, "Delivery costs - DPD", "5500", "286"),
        ]
        if self.bootstrap:
            self.bootstrap.post_journals([
                {
                    "key": f"overhead-{i}",
                    "date": d(days_ago),
                    "description": desc,
                    "lines": [
                        {"code": account_code, "debit": amount, "credit": "0",
                         "description": desc},
                        {"code": "1100", "debit": "0", "credit": amount,
                         "description": desc},
                    ],
                }
                for i, (days_ago, desc, account_code, amount) in enumerate(journals)
            ])
            self.bump("journals", len(journals))
        for days_ago, desc, account_code, amount in journals:
            self.bank_movements.append((d(days_ago), -Decimal(amount), desc.upper()[:30], desc))

        # Bank charges + interest as statement lines matched via post-charge
        charges = [(35, Decimal("-18.50"), "Bank charges"), (5, Decimal("-18.50"), "Bank charges")]
        for days_ago, amount, desc in charges:
            self.bank_movements.append((d(days_ago), amount, "BANK CHARGES", desc))

        self.bank_movements.sort(key=lambda row: row[0])
        balance = Decimal("25000")
        rows = ["date,amount,reference,external_id,balance,description"]
        for i, (txn_date, amount, reference, desc) in enumerate(self.bank_movements, 1):
            balance += amount
            rows.append(
                f"{txn_date},{amount:.2f},{reference},SEED-{i:04d},{balance:.2f},{desc}"
            )
        csv_bytes = ("\n".join(rows) + "\n").encode()
        boundary = "----warehouse2seedboundary"
        body = b""
        body += f"--{boundary}\r\nContent-Disposition: form-data; name=\"bank_account_id\"\r\n\r\n{self.bank['id']}\r\n".encode()
        body += f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"demo-statement.csv\"\r\nContent-Type: text/csv\r\n\r\n".encode()
        body += csv_bytes
        body += f"\r\n--{boundary}--\r\n".encode()
        result = api.req(
            "POST", "/bank-statements/import", raw=body,
            ctype=f"multipart/form-data; boundary={boundary}",
        )[1]
        print(f"bank statement import: {result}")
        self.stats["bank_transactions"] = result["imported"]
        self.statement_closing = balance

        # Reconciliation: match everything except the two most recent lines
        recon = api.post("/reconciliations", {
            "bank_account_id": self.bank["id"], "as_at_date": TODAY.isoformat(),
        })
        detail = api.get(f"/reconciliations/{recon['id']}")
        lines = sorted(detail["lines"], key=lambda row: row["transaction_date"])
        matched = 0
        for line in lines[:-2]:
            suggestions = api.get(
                f"/reconciliations/{recon['id']}/suggestions"
                f"?bank_transaction_id={line['id']}"
            )
            candidates = suggestions.get("exact") or suggestions.get("fuzzy") or []
            if not candidates:
                # Bank charges: post-charge creates the journal + match
                if "charge" in (line.get("description") or "").lower():
                    version = api.get(f"/reconciliations/{recon['id']}")["version"]
                    api.post(
                        f"/reconciliations/{recon['id']}/bank-transactions/{line['id']}/post-charge",
                        {"kind": "CHARGE", "description": "Bank charges"},
                        headers={"If-Match": f'"{version}"'},
                    )
                    matched += 1
                continue
            version = api.get(f"/reconciliations/{recon['id']}")["version"]
            api.post(f"/reconciliations/{recon['id']}/match", {
                "bank_transaction_id": line["id"],
                "journal_line_id": candidates[0]["journal_line_id"],
            }, headers={"If-Match": f'"{version}"'})
            matched += 1
        self.stats["bank_matched"] = matched
        self.stats["bank_unmatched"] = len(lines) - matched
        print(f"reconciliation open: {matched} matched, {len(lines) - matched} unmatched")

    def verify(self):
        api = self.api
        report = {}
        report["products"] = api.get("/products?page_size=1")["pagination"]["total"]
        report["customers"] = api.get("/customers?page_size=1")["pagination"]["total"]
        report["suppliers"] = api.get("/suppliers?page_size=1")["pagination"]["total"]
        report["purchase_orders"] = api.get("/purchase-orders?page_size=1")["pagination"]["total"]
        report["sales_orders"] = api.get("/sales-orders?page_size=1")["pagination"]["total"]
        report["sales_invoices"] = api.get("/sales-invoices?page_size=1")["pagination"]["total"]
        report["purchase_invoices"] = api.get("/purchase-invoices?page_size=1")["pagination"]["total"]
        report["payments"] = api.get("/payments?page_size=1")["pagination"]["total"]
        report["stock_valuation"] = api.get("/stock/valuation")["total"]
        aging = api.get("/sales-invoices/aging")
        report["aged_debtors_open"] = aging["grand_total_open"]
        for path, key in [
            ("/reports/financial/aged-receivables", "aged_receivables_report"),
            ("/reports/financial/aged-payables", "aged_payables_report"),
            ("/reports/financial/trial-balance", "trial_balance"),
            ("/reports/dashboard", "dashboard"),
        ]:
            try:
                report[key] = api.get(path)
            except Exception as exc:  # report shape varies; keep seed result
                report[key] = f"unavailable: {exc}"
        return report



def sign_in(api: Api, login: str, password: str) -> dict:
    _, session, _ = api.req("POST", "/auth/sign-in",
                            {"login": login, "password": password})
    if session.get("status") != "authenticated":
        raise SystemExit(
            f"sign-in as {login!r} did not authenticate: {session}. "
            "If the demo user already existed with a different password, "
            "pass that password with --password (the seed never resets it)."
        )
    print(f"signed in as {login} ({len(session['user']['permissions'])} scopes)")
    return session



def resolve_backend_dir(given: str | None) -> str:
    """Find the backend folder (the one containing app/ and .env)."""
    candidates = []
    if given:
        candidates.append(Path(given))
    if os.environ.get("WAREHOUSE2_BACKEND_DIR"):
        candidates.append(Path(os.environ["WAREHOUSE2_BACKEND_DIR"]))
    candidates += [Path.cwd() / "backend", Path.cwd(),
                   Path(__file__).resolve().parent / "backend"]
    for cand in candidates:
        if (cand / "app" / "domains" / "identity" / "models.py").is_file():
            return str(cand.resolve())
    raise SystemExit(
        "could not find the backend folder (expected app/domains/identity/"
        "models.py under it); pass --backend-dir C:\\path\\to\\warehouse2\\backend"
    )


def main():
    parser = argparse.ArgumentParser(
        description="Seed the warehouse2 demo dataset (direct-install edition).")
    parser.add_argument("--base-url", default="http://127.0.0.1:8000",
                        help="API base URL (default: http://127.0.0.1:8000)")
    parser.add_argument("--login", default="demo")
    parser.add_argument("--password",
                        default=os.environ.get("SEED_PASSWORD", "Warehouse2Demo!"),
                        help="demo login password (created with it if missing; "
                             "never reset if the user already exists)")
    parser.add_argument("--bootstrap", choices=["local", "none"], default="local",
                        help="local: host steps via the backend interpreter "
                             "(default); none: API only")
    parser.add_argument("--backend-dir", default=None,
                        help="backend folder containing app/ and .env "
                             "(default: $WAREHOUSE2_BACKEND_DIR, else "
                             "./backend or the current folder if it is one)")
    parser.add_argument("--python", default=None,
                        help="Python interpreter for host steps "
                             "(default: the interpreter running this script)")
    parser.add_argument("--force", action="store_true",
                        help="seed even if products already exist (not recommended)")
    args = parser.parse_args()

    backend_dir = resolve_backend_dir(args.backend_dir) \
        if args.bootstrap == "local" else None
    bootstrap = Bootstrap(args.bootstrap, args.login,
                          backend_dir=backend_dir, python_exe=args.python)
    if args.bootstrap != "none":
        bootstrap.ensure_demo_user(args.password)

    api = Api(args.base_url)
    sign_in(api, args.login, args.password)

    existing = api.get("/products?page_size=1")["pagination"]["total"]
    if existing and not args.force:
        print(f"{existing} products already exist; already seeded, nothing to do. "
              "Use scripts/refresh-local-db.ps1 to start again.")
        try:
            api.req("POST", "/auth/sign-out", {})
        except Exception:
            pass
        return 3

    seed = Seed(api, bootstrap if args.bootstrap != "none" else None)
    try:
        if args.bootstrap != "none":
            bootstrap.ensure_fiscal_year()
            bootstrap.grant_scopes()
            # Re-sign-in so the session actor picks up the granted scopes
            api.req("POST", "/auth/sign-out", {})
            sign_in(api, args.login, args.password)
        seed.master_data()
        seed.opening_stock()
        seed.purchasing()
        seed.sales()
        seed.overheads_and_bank()
        report = seed.verify()
    finally:
        if args.bootstrap != "none":
            bootstrap.revoke_scopes()
        try:
            api.req("POST", "/auth/sign-out", {})
        except Exception:
            pass

    print("\n=== seed stats ===")
    for key in sorted(seed.stats):
        print(f"{key}: {seed.stats[key]}")
    print(f"api_calls: {api.count}")
    print(f"opening_stock_value: \u00a3{seed.opening_stock_value}")
    print("\n=== verification (demo login) ===")
    for key in ["products", "customers", "suppliers", "purchase_orders",
                "sales_orders", "sales_invoices", "purchase_invoices",
                "payments", "stock_valuation", "aged_debtors_open"]:
        print(f"{key}: {report.get(key)}")
    for key in ["aged_receivables_report", "aged_payables_report"]:
        print(f"{key}: {json.dumps(report.get(key), default=str)[:800]}")
    tb = report.get("trial_balance")
    print(f"trial_balance: {json.dumps(tb, default=str)[:1200]}")

    expected = {"products": 40, "customers": 12, "suppliers": 8}
    short = {k: report.get(k) for k, v in expected.items() if report.get(k) != v}
    if short:
        print(f"WARNING: verification counts differ from expected {expected}: {short}")
        return 1
    print("seed verification passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
