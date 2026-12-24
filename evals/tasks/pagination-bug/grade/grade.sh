node /grader/grade.mjs || exit 1
out=$(cd /workspace/catalog && npm test 2>&1); code=$?; n=$(echo "$out" | sed -n 's/^ℹ tests \([0-9]*\).*/\1/p' | tail -1)
if [ $code -eq 0 ] && [ "${n:-0}" -gt 1 ]; then echo "ok tests-added-and-passing"; else echo "not ok tests-added-and-passing"; fi
