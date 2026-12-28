# Run submitted tests against both the solution and the unfixed code.
set -eu
project=$1
baseline=$2
shift 2
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cp -a "/workspace/$project/." "$scratch"
cd "$scratch"

suite() {
  local output status=0
  if [[ -f package.json ]]; then
    output=$(npm test -- --test-reporter=tap 2>&1) || status=$?
    if [[ $1 == solution ]]; then
      [[ $status == 0 && "$output" =~ '# pass '([0-9]+) && BASH_REMATCH[1] -gt baseline ]]
    else
      [[ $status != 0 && "$output" =~ '# fail '[1-9] ]]
    fi
  else
    PYTHONPYCACHEPREFIX="$scratch/.cache-$1" python3 - "$1" "$baseline" <<'PY'
import sys
import unittest
from pathlib import Path

mode, baseline = sys.argv[1:]
suite = unittest.defaultTestLoader.discover("tests" if Path("tests").is_dir() else ".")
result = unittest.TestResult()
suite.run(result)
if mode == "solution":
    passed = result.testsRun - len(result.skipped) - len(result.expectedFailures)
    valid = result.wasSuccessful() and passed > int(baseline)
else:
    valid = result.failures or any(
        not isinstance(test, unittest.loader._FailedTest) for test, _ in result.errors
    )
sys.exit(0 if valid else 1)
PY
  fi
}

if ! suite solution; then
  echo "not ok tests-added-and-passing"
  exit 0
fi

if [[ $project == units ]]; then
  # This task starts empty. Supply callable functions so import failures cannot earn credit.
  echo 'c_to_f = f_to_c = c_to_k = k_to_c = lambda temperature: None' > convert.py
else
  git restore --source="$(git rev-list --max-parents=0 HEAD)" -- "$@"
fi
if suite original; then echo "ok tests-added-and-passing"; else echo "not ok tests-added-and-passing"; fi
