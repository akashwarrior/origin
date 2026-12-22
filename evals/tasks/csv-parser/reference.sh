cd /workspace/csvkit
cat > csvkit.py <<'X'
def parse_line(line: str) -> list[str]:
    """Parse one line of CSV (RFC 4180) into its fields."""
    fields, field, i, n = [], [], 0, len(line)
    while True:
        if i < n and line[i] == '"':
            i += 1
            while True:
                if i >= n:
                    raise ValueError("unterminated quote")
                if line[i] == '"':
                    if i + 1 < n and line[i + 1] == '"':
                        field.append('"'); i += 2; continue
                    i += 1; break
                field.append(line[i]); i += 1
            if i < n and line[i] != ",":
                raise ValueError("text after closing quote")
        else:
            while i < n and line[i] != ",":
                if line[i] == '"':
                    raise ValueError("quote inside unquoted field")
                field.append(line[i]); i += 1
        fields.append("".join(field)); field = []
        if i >= n:
            return fields
        i += 1
X
cat > test_csvkit.py <<'X'
import unittest
from csvkit import parse_line
class T(unittest.TestCase):
    def test_plain(self): self.assertEqual(parse_line("a,b"), ["a", "b"])
X
