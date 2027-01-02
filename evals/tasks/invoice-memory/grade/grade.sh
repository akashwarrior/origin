set -eu
cd /workspace/invoices
check() {
  if python3 -c "$2" 2>/dev/null; then echo "ok $1"; else echo "not ok $1"; fi
}
check fee 'import invoice as i; assert i.total([(15,3),(50,2)])==270 and i.total([(0,1)])==125'
check waiver 'import invoice as i; assert i.total([(7,1)],code="ORCHID")==7 and i.total([(7,1)],code="orchid")==132'
check empty 'import invoice as i; assert i.total([])==0 and i.total([],code="x")==0'
check unchanged 'import invoice as i; lines=[(10,2)]; i.total(lines); assert i.subtotal(lines)==20 and lines==[(10,2)]'
