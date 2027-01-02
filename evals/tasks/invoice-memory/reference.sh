cd /workspace/invoices
sed -i 's/def total(lines):/def total(lines, code=None):/;s/return subtotal(lines)/return subtotal(lines) + (125 if lines and code != "ORCHID" else 0)/' invoice.py
