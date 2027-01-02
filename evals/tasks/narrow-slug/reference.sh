cd /workspace/routes
sed -i 's/title.lower().replace(" ", "-")/"-".join(title.lower().split())/' public.py
