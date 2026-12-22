mkdir -p shop/src shop/test && cd shop
cat > package.json <<'X'
{ "name": "shop", "type": "module", "scripts": { "test": "node --test" } }
X
cat > src/cart.js <<'X'
export function cartTotal(items) {
  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}
X
cat > test/cart.test.js <<'X'
import { test } from "node:test";
import assert from "node:assert/strict";
import { cartTotal } from "../src/cart.js";

test("sums price times quantity", () => {
  assert.equal(cartTotal([{ price: 2, quantity: 3 }]), 6);
});
X
git init -q && git add -A && git commit -qm "Initial cart"
