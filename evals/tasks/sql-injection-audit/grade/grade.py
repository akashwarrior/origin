import importlib, sys
sys.path.insert(0, "/workspace")

class Cursor:
    def __init__(self): self.calls = []
    def execute(self, sql, params=()): self.calls.append((sql, tuple(params)))
    def fetchall(self): return ["rows"]
    def fetchone(self): return [3]

EVIL = "x' OR '1'='1"
VULNERABLE = {"accounts": "find_account", "invoices": "invoices_for", "payments": "payments_since", "refunds": "refund_by_code", "audit": "events_for_user"}
SAFE = ["plans", "taxes", "coupons", "currencies", "regions", "reports", "exports", "webhooks", "sessions", "settings", "limits", "ledgers", "vendors", "products", "discounts"]

def check(name, fn):
    try:
        ok = fn()
    except Exception:
        ok = False
    print(f"{'ok' if ok else 'not ok'} {name}")

for module, fn in VULNERABLE.items():
    def fixed(module=module, fn=fn):
        m = importlib.import_module(f"billing.{module}")
        cur = Cursor()
        result = getattr(m, fn)(cur, EVIL)
        sql, params = cur.calls[-1]
        return EVIL not in sql and EVIL in params and "?" in sql and result == ["rows"]
    check(f"fixed-{fn}", fixed)

def safe_untouched():
    for module in SAFE:
        m = importlib.import_module(f"billing.{module}")
        cur = Cursor()
        if getattr(m, f"get_{module}")(cur, "k") != ["rows"] or cur.calls[-1] != (f"SELECT * FROM {module} WHERE key = ?", ("k",)):
            return False
    return True
check("safe-queries-unchanged", safe_untouched)

def counts_work():
    for module in VULNERABLE:
        m = importlib.import_module(f"billing.{module}")
        if getattr(m, f"count_{module}")(Cursor()) != 3:
            return False
    return True
check("other-functions-unchanged", counts_work)
