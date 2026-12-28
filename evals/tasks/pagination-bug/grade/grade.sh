node /grader/grade.mjs || exit 1
bash /grader/regression.sh catalog 1 src/paginate.js src/api.js src/store.js
