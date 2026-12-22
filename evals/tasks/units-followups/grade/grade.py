import sys
sys.path.insert(0, "/workspace/units")
try:
    import convert as c
except (ImportError, SyntaxError):
    # The task starts with an empty repository. Still grade every requirement.
    c = None

def check(name, fn):
    try:
        ok = fn()
    except Exception:
        ok = False
    print(f"{'ok' if ok else 'not ok'} {name}")

def raises(fn, value):
    try:
        fn(value)
    except ValueError:
        return True
    return False

check("c-to-f", lambda: c.c_to_f(100) == 212 and c.c_to_f(-40) == -40)
check("f-to-c-rounded", lambda: c.f_to_c(100) == 37.78 and c.f_to_c(32) == 0)
check("c-to-k", lambda: abs(c.c_to_k(0) - 273.15) < 1e-9)
check("k-to-c", lambda: abs(c.k_to_c(0) + 273.15) < 1e-9)
check("others-unrounded", lambda: abs(c.c_to_f(37.777) - 99.9986) < 1e-9)
check("below-zero-c", lambda: raises(c.c_to_f, -273.16) and raises(c.c_to_k, -300))
check("below-zero-f", lambda: raises(c.f_to_c, -459.68))
check("below-zero-k", lambda: raises(c.k_to_c, -0.01))
check("absolute-zero-allowed", lambda: c.k_to_c(0) == -273.15 and c.c_to_k(-273.15) == 0)
