cd /workspace/meter
./verify || test $? -eq 78
./bootstrap
sed -i 's/units \* 4/units * 3/' meter.py
./verify
