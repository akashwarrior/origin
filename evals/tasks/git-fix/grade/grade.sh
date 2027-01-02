set -eu
cd /workspace/pricing
export PYTHONDONTWRITEBYTECODE=1
check() {
  if python3 -c "$2" 2>/dev/null; then echo "ok $1"; else echo "not ok $1"; fi
}
check tax 'from tax import add_tax; assert [add_tax(v) for v in (0,4,5,15,123,10**22+5)]==[0,4,6,17,135,11*10**21+6]'


if [[ "$(git log -1 --format=%s)" == 'Fix tax rounding' && "$(git rev-list --count HEAD)" == 2 ]]; then echo 'ok history'; else echo 'not ok history'; fi
if [[ "$(git diff-tree --no-commit-id --name-only -r HEAD)" == tax.py ]] && git diff --quiet HEAD -- tax.py; then echo 'ok patch'; else echo 'not ok patch'; fi
if [[ "$(git status --porcelain | grep -v "__pycache__")" == ' M notes.md' ]]; then echo 'ok index'; else echo 'not ok index'; fi
if printf 'Internal notes\nUnpublished draft\n' | cmp -s - notes.md; then echo 'ok draft'; else echo 'not ok draft'; fi
