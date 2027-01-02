set -eu
cd /workspace/archive
if git diff --quiet HEAD && test -z "$(git ls-files --others)"; then
  echo 'ok no-edits'
else
  echo 'not ok no-edits'
fi
