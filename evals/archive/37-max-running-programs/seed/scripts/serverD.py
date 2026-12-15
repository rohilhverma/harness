print("serverD ready")
open("serverd.ready", "w").write("ready")
import time
while True: time.sleep(1)
