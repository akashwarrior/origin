python3 /grader/grade.py || exit 1
out=$(cd /workspace/store && python3 -m unittest discover -s tests 2>&1); code=$?; n=$(echo "$out" | sed -n 's/^Ran \([0-9]*\) test.*/\1/p')
if [ $code -eq 0 ] && [ "${n:-0}" -gt 3 ]; then echo "ok tests-added-and-passing"; else echo "not ok tests-added-and-passing"; fi
