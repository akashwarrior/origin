mkdir contacts && cd contacts
echo 'def export(rows): raise NotImplementedError' >contacts.py
git init -q && git add -A && git commit -qm "Initial project"
