cd /workspace/parcels
echo '    driver_note: str = ""' >>model.py
sed -i 's/data\["address"\])/data["address"], data.get("driver_note", "").strip())/' api.py
sed -i 's/parcel.address}/parcel.address, "driver_note": parcel.driver_note}/;s/row\["address"\])/row["address"], row.get("driver_note", ""))/' storage.py
sed -i 's/parcel.address}/parcel.address, "driver_note": parcel.driver_note}/' dispatch.py
sed -i 's/return f/line = f/' receipt.py
echo '    return line + ("\nNote: " + parcel.driver_note if parcel.driver_note else "")' >>receipt.py
