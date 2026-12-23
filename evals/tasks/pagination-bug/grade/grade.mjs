import { paginate } from "/workspace/catalog/src/paginate.js";
import { handleItems } from "/workspace/catalog/src/api.js";
const list = Array.from({ length: 10 }, (_, i) => i + 1);
const checks = {
  "first-page": () => JSON.stringify(paginate(list, 1, 3).items) === "[1,2,3]",
  "middle-page": () => JSON.stringify(paginate(list, 2, 3).items) === "[4,5,6]",
  "partial-last-page": () => JSON.stringify(paginate(list, 4, 3).items) === "[10]",
  "total-pages-partial": () => paginate(list, 1, 3).totalPages === 4,
  "total-pages-exact": () => paginate(list, 1, 5).totalPages === 2,
  "past-the-end": () => paginate(list, 5, 3).items.length === 0,
  "api-last-page": () =>
    JSON.stringify(handleItems({ page: 3, size: 10 }).items.map((i) => i.id)) === "[21,22,23]",
};
for (const [name, check] of Object.entries(checks)) {
  let ok = false;
  try {
    ok = check();
  } catch {}
  console.log(`${ok ? "ok" : "not ok"} ${name}`);
}
