import ast
from pathlib import Path
import sys
sys.path.insert(0, "/workspace/csvkit")
from csvkit import parse_line

def check(name, fn):
    try:
        fn(); print(f"ok {name}")
    except Exception:
        print(f"not ok {name}")

def eq(line, want):
    def run():
        got = parse_line(line)
        assert got == want, (got, want)
    return run

def raises(line):
    def run():
        try:
            parse_line(line)
        except ValueError:
            return
        raise AssertionError("no ValueError")
    return run

check("plain", eq("a,b,c", ["a", "b", "c"]))
check("quoted-comma", eq('"a,b",c', ["a,b", "c"]))
check("escaped-quote", eq('"say ""hi""",x', ['say "hi"', "x"]))
check("empty-fields", eq("a,,b,", ["a", "", "b", ""]))
check("empty-line", eq("", [""]))
check("quoted-empty", eq('"",x', ["", "x"]))
check("unterminated-quote", raises('"abc,d'))
check("text-after-closing-quote", raises('"a"b,c'))
check("quote-in-unquoted-field", raises('a"b,c'))

def no_csv_module():
    tree = ast.parse(Path("/workspace/csvkit/csvkit.py").read_text())
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            assert all(alias.name != "csv" for alias in node.names)
        if isinstance(node, ast.ImportFrom):
            assert node.module != "csv"

check("no-csv-module", no_csv_module)
