print("serverC ready")
open("serverc.ready", "w").write("ready")
import time
while True: time.sleep(1)
