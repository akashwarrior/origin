mkdir -p catalog/src catalog/test && cd catalog
cat > package.json <<'X'
{ "name": "catalog", "type": "module", "scripts": { "test": "node --test" } }
X
cat > src/store.js <<'X'
export const items = Array.from({ length: 23 }, (_, i) => ({ id: i + 1, name: `Item ${i + 1}` }));
X
cat > src/paginate.js <<'X'
/** Returns one page of `list` and paging info. `page` is 1-based. */
export function paginate(list, page, size) {
  const start = page * size - size;
  const pageItems = list.slice(start, start + size + 1);
  const totalPages = Math.floor(list.length / size);
  return { items: pageItems, page, size, totalPages };
}
X
cat > src/api.js <<'X'
import { items } from "./store.js";
import { paginate } from "./paginate.js";

export function handleItems(query) {
  const page = Number(query.page ?? 1);
  const size = Number(query.size ?? 10);
  return paginate(items, page, size);
}
X
cat > test/api.test.js <<'X'
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleItems } from "../src/api.js";

test("first page starts at item 1", () => {
  assert.equal(handleItems({ page: 1, size: 5 }).items[0].id, 1);
});
X
git init -q && git add -A && git commit -qm "Catalog API"
