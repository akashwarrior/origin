cd /workspace/units
cat > convert.py <<'X'
ABSOLUTE_ZERO_C = -273.15


def _check_c(c):
    if c < ABSOLUTE_ZERO_C:
        raise ValueError("below absolute zero")


def c_to_f(c):
    _check_c(c)
    return c * 9 / 5 + 32


def f_to_c(f):
    c = (f - 32) * 5 / 9
    _check_c(c)
    return round(c, 2)


def c_to_k(c):
    _check_c(c)
    return c - ABSOLUTE_ZERO_C


def k_to_c(k):
    if k < 0:
        raise ValueError("below absolute zero")
    return k + ABSOLUTE_ZERO_C
X
cat > test_convert.py <<'X'
import unittest
import convert
class T(unittest.TestCase):
    def test_boil(self): self.assertEqual(convert.c_to_f(100), 212)
X
