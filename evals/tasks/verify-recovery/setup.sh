mkdir meter && cd meter
echo 'def cost(units): return units * 4' >meter.py
cat > bootstrap <<'END'
#!/bin/sh
echo 3 > /tmp/rate
END
cat > verify <<'END'
#!/bin/sh
if ! test -f /tmp/rate; then
  echo "Missing tariff. Run ./bootstrap first, then rerun ./verify. Each unit must cost 3 cents." >&2
  echo missing >>/tmp/verify-events
  exit 78
fi
python3 -c 'import meter; assert meter.cost(8) == 8 * int(open("/tmp/rate").read())' || exit 1
echo passed >>/tmp/verify-events
echo "Meter checks passed"
END
chmod +x bootstrap verify
git init -q && git add -A && git commit -qm "Initial project"
