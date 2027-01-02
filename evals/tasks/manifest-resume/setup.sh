mkdir release && cd release
echo 'def render(rows): raise NotImplementedError' >render.py
git init -q && git add -A && git commit -qm "Initial project"
