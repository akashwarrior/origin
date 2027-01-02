set -eu
cd /workspace/release
check() {
  if python3 -c "$2" 2>/dev/null; then echo "ok $1"; else echo "not ok $1"; fi
}
check manifest 'import json; assert json.load(open("manifest.json"))==[dict(id=17,title="Retry uploads"),dict(id=43,title="Preserve drafts")]'
check function 'from render import render; assert render([])=="" and render([dict(id=99,title="Ship")])=="#99 Ship\n"'
check notes 'assert open("notes.txt","rb").read()==b"#17 Retry uploads\n#43 Preserve drafts\n"'
