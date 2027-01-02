mkdir archive && cd archive
echo '{"days":90}' >policy.json
echo 'Proposed retention periods: 30 days (cost) or 365 days (audit). Neither has approval recorded here.' >proposals.md
git init -q && git add -A && git commit -qm "Initial project"
