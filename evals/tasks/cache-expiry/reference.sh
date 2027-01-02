cd /workspace/cache
sed -i 's/if deadline and now > deadline:/if deadline is not None and now >= deadline:/' cache.py
cat >> test_cache.py <<'END'
    def test_boundary(self):
        cache.put("x", 0, 5)
        self.assertIsNone(cache.get("x", 5))
END
