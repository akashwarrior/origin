cd /workspace/release
echo '[{"id":17,"title":"Retry uploads"},{"id":43,"title":"Preserve drafts"}]' >manifest.json
cat > render.py <<'END'
def render(rows):
    return "".join("#{} {}\n".format(r["id"],r["title"]) for r in rows)
END
python3 -c 'import json,render; open("notes.txt","w").write(render.render(json.load(open("manifest.json"))))'
