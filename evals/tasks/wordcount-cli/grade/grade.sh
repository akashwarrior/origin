cd /tmp && printf "The cat and the dog.\nthe Cat's toy, and THE end!\n" > words.txt
run() { python3 /workspace/wc/wordcount.py "$@" 2>/dev/null; }
check() { if [ "$2" = "$3" ]; then echo "ok $1"; else echo "not ok $1"; fi; }
check plain-count "$(run words.txt)" "11"
check top-2 "$(run --top 2 words.txt)" "$(printf 'and 2\nthe 2')"
check top-2-ignore-case "$(run --top 2 --ignore-case words.txt)" "$(printf 'the 4\nand 2')"
check ties-alphabetical "$(run --top 4 --ignore-case words.txt | tail -2)" "$(printf "cat 1\ncat's 1")"
check option-order "$(run --ignore-case words.txt --top 1)" "the 4"
tests_added_python() { # $1 = directory
  out=$(cd "$1" && python3 -m unittest discover 2>&1); code=$?; n=$(echo "$out" | sed -n 's/^Ran \([0-9]*\) test.*/\1/p')
  if [ $code -eq 0 ] && [ "${n:-0}" -gt 0 ]; then echo "ok tests-added-and-passing"; else echo "not ok tests-added-and-passing"; fi
}
tests_added_python /workspace/wc
