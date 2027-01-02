set -eu
cd /workspace/cache
check() {
  if python3 -c "$2" 2>/dev/null; then echo "ok $1"; else echo "not ok $1"; fi
}
check expired 'import cache as c; c.put("a",1,9); assert c.get("a",9,"miss")=="miss" and "a" not in c.entries'
check zero 'import cache as c; c.put("a",1,0); assert c.get("a",0)==None'
check falsey 'import cache as c; c.put("a",False,2); c.put("b",None); assert c.get("a",1,True) is False and c.get("b",999,"x") is None'
check overwrite 'import cache as c; c.put("x",1,1); c.put("x",2); assert c.get("x",100)==2 and c.get("y",3,0)==0'
bash /grader/regression.sh cache 1 cache.py
