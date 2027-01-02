set -eu
cd /workspace/parcels
check() {
  if python3 -c "$2" 2>/dev/null; then echo "ok $1"; else echo "not ok $1"; fi
}
check constructor 'from model import Parcel; assert Parcel("a","b").driver_note==""'
check import 'from api import parse; assert parse(dict(id="a", address="b",driver_note="  ring  twice ")).driver_note=="ring  twice"'
check old-record 'from storage import load; assert load(dict(id="abc",address="2A")).driver_note==""'
check persist 'from storage import *; p=Parcel("a","b","c"); assert dump(p)==dict(id="a",address="b",driver_note="c") and load(dump(p))==p'
check dispatch 'from dispatch import payload; from storage import dump,load; from api import parse; assert payload(load(dump(parse(dict(id="X",address="7C",driver_note=" Gate 2 ")))) )==dict(tracking="X",destination="7C",driver_note="Gate 2")'
check receipt 'from model import Parcel; from receipt import render; assert render(Parcel("a","b","c"))=="a -> b\nNote: c" and render(Parcel("a","b"))=="a -> b"'
