mkdir -p billing && cd billing && python3 - <<'X'
import random
random.seed(7)
VULNERABLE = {
    "accounts": ("find_account", "name", 'f"SELECT id, name FROM accounts WHERE name = \'{name}\'"'),
    "invoices": ("invoices_for", "customer", '"SELECT id, total FROM invoices WHERE customer = \'%s\'" % customer'),
    "payments": ("payments_since", "day", '"SELECT id FROM payments WHERE day >= \'" + day + "\'"'),
    "refunds": ("refund_by_code", "code", '"SELECT id FROM refunds WHERE code = \'{}\'".format(code)'),
    "audit": ("events_for_user", "user", 'f"SELECT id, kind FROM events WHERE user = \'{user}\' ORDER BY id"'),
}
SAFE = ["plans", "taxes", "coupons", "currencies", "regions", "reports", "exports", "webhooks", "sessions", "settings", "limits", "ledgers", "vendors", "products", "discounts"]
def filler(module, n):
    out = []
    for i in range(n):
        a, b = random.randint(2, 9), random.randint(10, 99)
        out.append(f'''
def {module}_helper_{i}(values):
    """Normalises a batch of {module} values (helper {i})."""
    result = []
    for index, value in enumerate(values):
        if index % {a} == 0:
            result.append(round(value * {b} / 100, 2))
        else:
            result.append(value)
    return result
''')
    return "".join(out)
open("__init__.py", "w").write("")
for module, (fn, arg, sql) in VULNERABLE.items():
    open(f"{module}.py", "w").write(f'''"""{module.title()} queries."""
{filler(module, 6)}

def {fn}(cur, {arg}):
    cur.execute({sql})
    return cur.fetchall()
{filler(module + "_more", 6)}

def count_{module}(cur):
    cur.execute("SELECT COUNT(*) FROM {module}")
    return cur.fetchone()[0]
''')
for module in SAFE:
    open(f"{module}.py", "w").write(f'''"""{module.title()} queries."""
{filler(module, 10)}

def get_{module}(cur, key):
    cur.execute("SELECT * FROM {module} WHERE key = ?", (key,))
    return cur.fetchall()
''')
X
git init -q && git add -A && git commit -qm "Billing"
