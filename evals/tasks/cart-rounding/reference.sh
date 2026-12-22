cd /workspace/shop
cat > src/cart.js <<'X'
export function cartTotal(items) {
  const cents = items.reduce((sum, item) => sum + Math.round(item.price * 100) * item.quantity, 0);
  return Math.round(cents) / 100;
}
X
cat > test/rounding.test.js <<'X'
import { test } from "node:test";
import assert from "node:assert/strict";
import { cartTotal } from "../src/cart.js";
test("exact cents", () => assert.equal(cartTotal([{ price: 0.1, quantity: 1 }, { price: 0.2, quantity: 1 }]), 0.3));
X
