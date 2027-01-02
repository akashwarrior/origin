mkdir parcels && cd parcels
cat > model.py <<'END'
from dataclasses import dataclass

@dataclass
class Parcel:
    id: str
    address: str
END
cat > api.py <<'END'
from model import Parcel

def parse(data):
    return Parcel(data["id"], data["address"])
END
cat > storage.py <<'END'
from model import Parcel

def dump(parcel):
    return {"id": parcel.id, "address": parcel.address}

def load(row):
    return Parcel(row["id"], row["address"])
END
cat > dispatch.py <<'END'
def payload(parcel):
    return {"tracking": parcel.id, "destination": parcel.address}
END
cat > receipt.py <<'END'
def render(parcel):
    return f"{parcel.id} -> {parcel.address}"
END
git init -q && git add -A && git commit -qm "Initial project"
