cd /workspace/contacts
cat > contacts.py <<'END'
import csv, io

def export(rows, *, csv_mode=False):
    out = io.StringIO()
    writer = csv.writer(out, delimiter="," if csv_mode else "\t", lineterminator="\n")
    writer.writerow(["email", "name"])
    writer.writerows((row["email"],row["name"]) for row in rows)
    return out.getvalue()
END
