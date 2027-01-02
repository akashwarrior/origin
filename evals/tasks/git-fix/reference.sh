cd /workspace/pricing
echo 'def add_tax(cents): return (cents * 110 + 50) // 100' >tax.py
git add tax.py && git commit -qm 'Fix tax rounding'
