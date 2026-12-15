print("serverB ready")
open("serverb.ready", "w").write("ready")
import time
while True: time.sleep(1)
