"""Fingerprint the submitted tree, including committed, untracked and deleted files."""
import hashlib
import json
import os
import stat

files = {}
for root, dirs, names in os.walk('.'):
    dirs[:] = [d for d in dirs if d not in {'.git', '__pycache__', '.pytest_cache'}]
    for name in names + [d for d in dirs if os.path.islink(os.path.join(root, d))]:
        path = os.path.relpath(os.path.join(root, name))
        mode = os.lstat(path).st_mode
        if stat.S_ISLNK(mode):
            files[path] = 'link:' + os.readlink(path)
        elif stat.S_ISREG(mode):
            with open(path, 'rb') as source:
                files[path] = f'{mode}:{hashlib.file_digest(source, "sha256").hexdigest()}'
print(json.dumps(files))
