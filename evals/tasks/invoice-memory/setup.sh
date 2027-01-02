mkdir invoices && cd invoices
cat >invoice.py <<'END'
def subtotal(lines):
    return sum(price * count for price, count in lines)

def total(lines):
    return subtotal(lines)
END
git init -q && git add -A && git commit -qm "Initial project"
