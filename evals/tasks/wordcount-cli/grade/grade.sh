cd /tmp && printf "The cat and the dog.\nthe Cat's toy, and THE end!\n" > words.txt
check() {
  local name=$1 expected=$2 output
  shift 2
  if output=$(python3 /workspace/wc/wordcount.py "$@" 2>/dev/null) && [[ "$output" == "$expected" ]]; then
    echo "ok $name"
  else
    echo "not ok $name"
  fi
}
check plain-count "11" words.txt
check top-2 $'and 2\nthe 2' --top 2 words.txt
check top-2-ignore-case $'the 4\nand 2' --top 2 --ignore-case words.txt
check ties-alphabetical $'the 4\nand 2\ncat 1\ncat\x27s 1' --top 4 --ignore-case words.txt
check option-order "the 4" --ignore-case words.txt --top 1
bash /grader/regression.sh wc 0 wordcount.py
