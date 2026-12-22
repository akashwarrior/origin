cd /workspace/catalog
sed -i 's/start + size + 1/start + size/; s/Math.floor(list.length \/ size)/Math.ceil(list.length \/ size)/' src/paginate.js
cat > test/paginate.test.js <<'X'
import { test } from "node:test";
import assert from "node:assert/strict";
import { paginate } from "../src/paginate.js";
test("no repeats", () => assert.deepEqual(paginate([1, 2, 3, 4], 2, 2).items, [3, 4]));
test("no repeats 2", () => assert.deepEqual(paginate([1, 2, 3, 4], 1, 2).items, [1, 2]));
X
