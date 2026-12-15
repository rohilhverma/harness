print("serverA ready")
open("servera.ready", "w").write("ready")
import time
while True: time.sleep(1)
