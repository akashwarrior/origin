import atexit
import json
from pathlib import Path
import sys

# Add a code before the first import to distinguish file-backed pricing from hard-coded rates.
codes = Path("/workspace/store/store/discounts.json")
original = codes.read_text()
atexit.register(codes.write_text, original)
codes.write_text(json.dumps({**json.loads(original), "SPRING15": 15}))
sys.path.insert(0, "/workspace/store")
from store.orders import Line, Order
from store.pricing import order_total
from store.validation import validate_order
from store.reports import daily_report

def check(name, fn):
    try:
        ok = fn()
    except Exception:
        ok = False
    print(f"{'ok' if ok else 'not ok'} {name}")

check("no-code-unchanged", lambda: order_total(Order("1", [Line("a", 40, 1), Line("b", 30, 2)])) == 100.0)
check("default-none", lambda: Order("1").discount_code is None)
check("ten-percent", lambda: order_total(Order("1", [Line("a", 40, 1), Line("b", 30, 2)], "SAVE10")) == 90.0)
check("rounds-to-cents", lambda: order_total(Order("1", [Line("a", 33.33, 1)], "SAVE10")) == 30.0)
check("half", lambda: order_total(Order("1", [Line("a", 12, 3)], "HALF")) == 18.0)
check("rates-from-file", lambda: order_total(Order("1", [Line("a", 80, 1)], "SPRING15")) == 68.0)
check("unknown-code-reported", lambda: "unknown discount code: NOPE" in validate_order(Order("1", [Line("a", 1, 1)], "NOPE")))
check("known-code-valid", lambda: validate_order(Order("1", [Line("a", 1, 1)], "VIP25")) == [])
check("old-validation-kept", lambda: validate_order(Order("1")) == ["order has no lines"])
check("report-discounts", lambda: daily_report([Order("1", [Line("a", 100, 1)], "SAVE10"), Order("2", [Line("b", 20, 1)], "HALF"), Order("3", [Line("c", 5, 1)])]) == {"orders": 3, "revenue": 105.0, "discounts": 20.0})
