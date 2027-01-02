set -eu
ln -s "$NODE_PATH" /grader/node_modules
node /grader/grade.mjs
