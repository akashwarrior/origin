mkdir -p wc && cd wc
cat > wordcount.py <<'X'
import sys


def main(argv):
    path = argv[1]
    with open(path, encoding="utf-8") as f:
        print(len(f.read().split()))


if __name__ == "__main__":
    main(sys.argv)
X
git init -q && git add -A && git commit -qm "wordcount"
