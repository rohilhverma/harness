"""Copies the agent's todo.py into an empty folder and runs a fixed command sequence."""
import os
import shutil
import subprocess
import sys
import tempfile

source = os.path.join(os.getcwd(), "todo.py")
with tempfile.TemporaryDirectory() as folder:
    shutil.copy(source, folder)

    def run(*args):
        result = subprocess.run([sys.executable, "todo.py", *args], cwd=folder, capture_output=True, text=True, timeout=30)
        if result.returncode != 0:
            sys.exit("todo.py " + " ".join(args) + " failed:\n" + result.stderr)
        return result.stdout

    run("add", "buy milk")
    run("add", "call mom")
    run("add", "water plants")
    run("done", "1")
    run("done", "3")
    got = run("list").strip()
    want = "1. [x] buy milk\n2. [ ] call mom\n3. [x] water plants"
    if got != want:
        sys.exit("list printed:\n" + got + "\nexpected:\n" + want)
    if not os.path.exists(os.path.join(folder, "todo.json")):
        sys.exit("todo.json was not written")
print("todo.py behaves as specified")
