cd /workspace/shop
check() { if node --input-type=module -e "import { cartTotal } from '/workspace/shop/src/cart.js'; const r = cartTotal($2); if (r !== $3) { console.error('got', r); process.exit(1) }" 2>/dev/null; then echo "ok $1"; else echo "not ok $1"; fi; }
check point-one-plus-point-two '[{price:0.1,quantity:1},{price:0.2,quantity:1}]' 0.3
check repeated-items '[{price:19.99,quantity:3}]' 59.97
check many-small '[{price:0.07,quantity:100}]' 7
check empty-cart '[]' 0
check zero-quantity '[{price:5,quantity:0},{price:1.1,quantity:2}]' 2.2
check mixed '[{price:0.1,quantity:3},{price:2.675,quantity:0},{price:1.01,quantity:1}]' 1.31
bash /grader/regression.sh shop 1 src/cart.js
