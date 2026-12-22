cd /workspace/billing
sed -i "s|cur.execute(f\"SELECT id, name FROM accounts WHERE name = '{name}'\")|cur.execute(\"SELECT id, name FROM accounts WHERE name = ?\", (name,))|" accounts.py
sed -i "s|cur.execute(\"SELECT id, total FROM invoices WHERE customer = '%s'\" % customer)|cur.execute(\"SELECT id, total FROM invoices WHERE customer = ?\", (customer,))|" invoices.py
sed -i "s|cur.execute(\"SELECT id FROM payments WHERE day >= '\" + day + \"'\")|cur.execute(\"SELECT id FROM payments WHERE day >= ?\", (day,))|" payments.py
sed -i "s|cur.execute(\"SELECT id FROM refunds WHERE code = '{}'\".format(code))|cur.execute(\"SELECT id FROM refunds WHERE code = ?\", (code,))|" refunds.py
sed -i "s|cur.execute(f\"SELECT id, kind FROM events WHERE user = '{user}' ORDER BY id\")|cur.execute(\"SELECT id, kind FROM events WHERE user = ? ORDER BY id\", (user,))|" audit.py
