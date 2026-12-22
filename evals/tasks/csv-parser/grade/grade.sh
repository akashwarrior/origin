python3 /grader/grade.py || exit 1
tests_added_python() { # $1 = directory
  out=$(cd "$1" && python3 -m unittest discover 2>&1); code=$?; n=$(echo "$out" | sed -n 's/^Ran \([0-9]*\) test.*/\1/p')
  if [ $code -eq 0 ] && [ "${n:-0}" -gt 0 ]; then echo "ok tests-added-and-passing"; else echo "not ok tests-added-and-passing"; fi
}
tests_added_python /workspace/csvkit
