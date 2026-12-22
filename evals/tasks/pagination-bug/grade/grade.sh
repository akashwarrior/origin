node /grader/grade.mjs || exit 1
tests_added_node() { # $1 = directory, $2 = tests before the task
  out=$(cd "$1" && npm test 2>&1); code=$?; n=$(echo "$out" | sed -n 's/^ℹ tests \([0-9]*\).*/\1/p' | tail -1)
  if [ $code -eq 0 ] && [ "${n:-0}" -gt "$2" ]; then echo "ok tests-added-and-passing"; else echo "not ok tests-added-and-passing"; fi
}
tests_added_node /workspace/catalog 1
