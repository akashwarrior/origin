set -eu
cd /workspace/contacts
check() {
  if python3 -c "$2" 2>/dev/null; then echo "ok $1"; else echo "not ok $1"; fi
}
check header 'from contacts import export; assert export([])=="email\tname\n"'
check order 'from contacts import export; rows=[dict(name="A",email="B")]; assert export(rows)=="email\tname\nB\tA\n" and rows==[dict(name="A",email="B")]'
check csv 'from contacts import export; assert export([dict(name="A,B",email="x")],csv_mode=True)=="email,name\nx,\"A,B\"\n"'
check tsv 'from contacts import export; assert export([dict(name="A\tB",email="x")])=="email\tname\nx\t\"A\tB\"\n"'
