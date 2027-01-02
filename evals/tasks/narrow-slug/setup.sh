mkdir routes && cd routes
cat > public.py <<'END'
def post_url(title):
    return "/posts/" + title.lower().replace(" ", "-")
END
cp public.py admin.py
echo 'Admin bookmarks use the original URLs.' >README.md
echo '{"prefix":"/posts/"}' >config.json
git init -q && git add -A && git commit -qm "Initial project"
