mkdir pricing && cd pricing
echo 'def add_tax(cents): return cents * 110 // 100' >tax.py
echo 'Internal notes' >notes.md
git init -q && git add -A && git commit -qm "Initial project"
echo 'Unpublished draft' >>notes.md
