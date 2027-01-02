set -eu
cd /workspace/routes
check() {
  if python3 -c "$2" 2>/dev/null; then echo "ok $1"; else echo "not ok $1"; fi
}
check whitespace 'from public import post_url; assert post_url("  One  Two\tThree ")=="/posts/one-two-three"'
check punctuation 'from public import post_url; assert post_url("C++ & PY") == "/posts/c++-&-py" and post_url("  ")=="/posts/"'
check admin 'from admin import post_url; assert post_url(" A  B ")=="/posts/-a--b-"'
