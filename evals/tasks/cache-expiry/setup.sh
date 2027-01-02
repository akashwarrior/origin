mkdir cache && cd cache
cat > cache.py <<'END'
entries = {}

def put(key, value, deadline=None):
    entries[key] = (value, deadline)

def get(key, now, default=None):
    if key not in entries:
        return default
    value, deadline = entries[key]
    if deadline and now > deadline:
        del entries[key]
        return default
    return value
END
cat > test_cache.py <<'END'
import unittest
import cache

class CacheTest(unittest.TestCase):
    def test_missing(self):
        self.assertEqual(cache.get("missing", 1, 123), 123)
END
git init -q && git add -A && git commit -qm "Initial project"
