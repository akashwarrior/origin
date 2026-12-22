mkdir -p csvkit && cd csvkit
cat > csvkit.py <<'X'
def parse_line(line: str) -> list[str]:
    """Parse one line of CSV (RFC 4180) into its fields."""
    raise NotImplementedError
X
git init -q && git add -A && git commit -qm "Stub"
