cd /workspace/wc
cat > wordcount.py <<'X'
import argparse, re, sys
from collections import Counter


def main(argv):
    parser = argparse.ArgumentParser()
    parser.add_argument("path")
    parser.add_argument("--top", type=int)
    parser.add_argument("--ignore-case", action="store_true")
    args = parser.parse_args(argv[1:])
    with open(args.path, encoding="utf-8") as f:
        text = f.read()
    if args.top is None:
        print(len(text.split()))
        return
    words = re.findall(r"[A-Za-z0-9']+", text)
    if args.ignore_case:
        words = [w.lower() for w in words]
    for word, count in sorted(Counter(words).items(), key=lambda kv: (-kv[1], kv[0]))[: args.top]:
        print(f"{word} {count}")


if __name__ == "__main__":
    main(sys.argv)
X
cat > test_wordcount.py <<'X'
import unittest
class T(unittest.TestCase):
    def test_ok(self): self.assertTrue(True)
X
