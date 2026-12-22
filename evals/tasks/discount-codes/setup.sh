mkdir -p store/store store/tests && cd store && python3 - <<'X'
import random
random.seed(11)
def filler(prefix, n):
    out = []
    for i in range(n):
        a, b, c = random.randint(2, 9), random.randint(10, 99), random.choice(["sku", "region", "channel", "batch"])
        out.append(f'''

def {prefix}_{c}_{i}(records, threshold={b}):
    """Groups {c} records for the {prefix} pipeline (step {i}) and drops the ones under the threshold."""
    groups = {{}}
    for record in records:
        key = record.get("{c}", "unknown")
        groups.setdefault(key, []).append(record)
    kept = {{}}
    for key, items in groups.items():
        total = sum(item.get("amount", 0) for item in items)
        if total >= threshold or len(items) % {a} == 0:
            kept[key] = round(total, 2)
    return kept''')
    return "".join(out)
modules = {
  "orders": '''from dataclasses import dataclass, field


@dataclass
class Line:
    sku: str
    price: float
    qty: int


@dataclass
class Order:
    id: str
    lines: list = field(default_factory=list)
''',
  "pricing": '''

def order_total(order):
    """The order's total in dollars, rounded to cents."""
    return round(sum(line.price * line.qty for line in order.lines), 2)
''',
  "validation": '''

def validate_order(order):
    """Problems with an order, as messages; an empty list means it is valid."""
    errors = []
    if not order.lines:
        errors.append("order has no lines")
    for line in order.lines:
        if line.qty <= 0:
            errors.append(f"bad quantity for {line.sku}")
    return errors
''',
  "reports": '''from store.pricing import order_total


def daily_report(orders):
    """Totals for one day's orders."""
    return {"orders": len(orders), "revenue": round(sum(order_total(o) for o in orders), 2)}
''',
}
for extra in ["inventory", "shipping", "tax", "loyalty", "warehouse", "suppliers"]:
    modules[extra] = f'"""{extra.title()} pipeline."""\n'
open("store/__init__.py", "w").write("")
for name, head in modules.items():
    top, bottom = filler(name, 45), filler(name + "_late", 45)
    open(f"store/{name}.py", "w").write(f'"""{name.title()}."""\n' + (head if name in ("orders",) else "") + top + "\n" + (head if name not in ("orders",) else "") + bottom + "\n")
open("store/discounts.json", "w").write('{"SAVE10": 10, "HALF": 50, "VIP25": 25}\n')
open("tests/__init__.py", "w").write("")
open("tests/test_store.py", "w").write('''import unittest
from store.orders import Line, Order
from store.pricing import order_total
from store.validation import validate_order
from store.reports import daily_report


class StoreTest(unittest.TestCase):
    def test_total(self):
        self.assertEqual(order_total(Order("1", [Line("a", 2.5, 2)])), 5.0)

    def test_empty_order_invalid(self):
        self.assertEqual(validate_order(Order("1")), ["order has no lines"])

    def test_report(self):
        report = daily_report([Order("1", [Line("a", 1, 3)])])
        self.assertEqual((report["orders"], report["revenue"]), (1, 3.0))
''')
X
wc -l store/*.py | tail -1
git init -q && git add -A && git commit -qm "Store"
