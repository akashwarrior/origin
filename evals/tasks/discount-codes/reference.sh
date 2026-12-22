cd /workspace/store && python3 - <<'X'
import re
p = "store/orders.py"; s = open(p).read()
s = s.replace("    lines: list = field(default_factory=list)\n", "    lines: list = field(default_factory=list)\n    discount_code: str | None = None\n")
open(p, "w").write(s)
p = "store/pricing.py"; s = open(p).read()
s = s.replace('''def order_total(order):
    """The order's total in dollars, rounded to cents."""
    return round(sum(line.price * line.qty for line in order.lines), 2)''', '''import json, os

DISCOUNTS = json.load(open(os.path.join(os.path.dirname(__file__), "discounts.json")))


def subtotal(order):
    return sum(line.price * line.qty for line in order.lines)


def order_total(order):
    """The order's total in dollars, rounded to cents."""
    total = subtotal(order)
    if order.discount_code in DISCOUNTS:
        total = total * (100 - DISCOUNTS[order.discount_code]) / 100
    return round(total, 2)''')
open(p, "w").write(s)
p = "store/validation.py"; s = open(p).read()
s = s.replace('''            errors.append(f"bad quantity for {line.sku}")
    return errors''', '''            errors.append(f"bad quantity for {line.sku}")
    from store.pricing import DISCOUNTS
    if order.discount_code is not None and order.discount_code not in DISCOUNTS:
        errors.append(f"unknown discount code: {order.discount_code}")
    return errors''')
open(p, "w").write(s)
p = "store/reports.py"; s = open(p).read()
s = s.replace('''    return {"orders": len(orders), "revenue": round(sum(order_total(o) for o in orders), 2)}''', '''    from store.pricing import subtotal
    revenue = sum(order_total(o) for o in orders)
    return {"orders": len(orders), "revenue": round(revenue, 2), "discounts": round(sum(subtotal(o) for o in orders) - revenue, 2)}''')
open(p, "w").write(s)
open("tests/test_discounts.py", "w").write("""import unittest
from store.orders import Line, Order
from store.pricing import order_total
class T(unittest.TestCase):
    def test_save10(self): self.assertEqual(order_total(Order("1", [Line("a", 100, 1)], "SAVE10")), 90.0)
""")
X
