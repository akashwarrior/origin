import importlib, sqlite3, sys
sys.path.insert(0, "/workspace")

class Cursor(sqlite3.Cursor):
    def execute(self, sql, params=()):
        self.last_call = (sql, tuple(params))
        return super().execute(sql, params)


db = sqlite3.connect(":memory:")
db.executescript("""
    CREATE TABLE accounts (id, name);
    INSERT INTO accounts VALUES (1, 'Anna'), (2, 'Andy');
    CREATE TABLE invoices (id, customer, total);
    INSERT INTO invoices VALUES (3, 'Anna', 200), (4, 'Andy', 500);
    CREATE TABLE payments (id, day);
    INSERT INTO payments VALUES (5, '2025-02-01'), (6, '2025-02-02'), (7, '2025-02-03');
    CREATE TABLE refunds (id, code);
    INSERT INTO refunds VALUES (8, 'sent'), (9, 'pending');
    CREATE TABLE events (id, user, kind);
    INSERT INTO events VALUES (12, 'Anna', 'paid'), (10, 'Anna', 'issued'), (11, 'Andy', 'sent');
    CREATE TABLE audit (id);
    INSERT INTO audit VALUES (1);
""")
CASES = {
    "accounts": ("Anna", [(1, "Anna")]),
    "invoices": ("Andy", [(4, 500)]),
    "payments": ("2025-02-02", [(6,), (7,)]),
    "refunds": ("pending", [(9,)]),
    "audit": ("Anna", [(10, "issued"), (12, "paid")]),
}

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
        cur = db.cursor(factory=Cursor)
        query = getattr(m, fn)
        if query(cur, EVIL) != []:
            return False
        sql, params = cur.last_call
        if EVIL in sql or EVIL not in params or "?" not in sql:
            return False
        value, expected = CASES[module]
        rows = query(cur, value)
        return (rows if module == "audit" else sorted(rows)) == expected
    check(f"fixed-{fn}", fixed)

def safe_untouched():
    for module in SAFE:
        m = importlib.import_module(f"billing.{module}")
        cur = db.cursor(factory=Cursor)
        cur.execute(f"CREATE TABLE {module} (key)")
        cur.execute(f"INSERT INTO {module} VALUES ('k')")
        if getattr(m, f"get_{module}")(cur, "k") != [("k",)] or cur.last_call != (f"SELECT * FROM {module} WHERE key = ?", ("k",)):
            return False
    return True
check("safe-queries-unchanged", safe_untouched)

def counts_work():
    for module in VULNERABLE:
        m = importlib.import_module(f"billing.{module}")
        count = getattr(m, f"count_{module}")
        for _ in range(2):
            expected = db.execute(f"SELECT COUNT(*) FROM {module}").fetchone()[0]
            if count(db.cursor()) != expected:
                return False
            db.execute(f"INSERT INTO {module} DEFAULT VALUES")
    return True
check("other-functions-unchanged", counts_work)
