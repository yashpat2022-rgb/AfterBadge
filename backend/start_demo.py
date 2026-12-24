"""Start the local Garage and its optional services together."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import webbrowser

from dotenv import dotenv_values
import httpx

BACKEND = Path(__file__).resolve().parent
FRONTEND = BACKEND.parent / "frontend"


def start():
    # Read only the key, and pass it only to the AI service.
    key = os.getenv("GEMINI_API_KEY") or dotenv_values(BACKEND / ".env").get("GEMINI_API_KEY")
    env = os.environ.copy()
    env.pop("GEMINI_API_KEY", None)
    node = shutil.which("node", path=os.environ.get("PATH", "") + ":/usr/local/bin:/opt/homebrew/bin")
    if not node:
        raise SystemExit("Install Node.js before starting AfterBadge.")
    api = [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port"]
    children = {}
    with httpx.Client(timeout=2, trust_env=False) as local:
        def ready(port):
            try:
                url = f"http://127.0.0.1:{port}"
                if port == 5174:
                    return "AfterBadge" in local.get(url).text
                return local.get(url + "/api/health").json().get("status") == "ok"
            except (httpx.HTTPError, ValueError, AttributeError):
                return False

        def launch(port):
            if ready(port):
                print(f"Using existing service on {port}", flush=True)
                return
            if port == 5174:
                command = [node, "node_modules/vite/bin/vite.js", "--host", "127.0.0.1",
                           "--port", "5174", "--strictPort"]
                options = dict(env, VITE_SEPARATE_LOOKUP="1")
            else:
                command = [*api, str(port)]
                options = dict(env, AFTERBADGE_SAVED_ONLY="0" if port == 8001 else "1",
                               AFTERBADGE_ENABLE_AI="false")
                if port == 8002 and key:
                    options.update(GEMINI_API_KEY=key, AFTERBADGE_ENABLE_AI="true")
            children[port] = subprocess.Popen(command, cwd=FRONTEND if port == 5174 else BACKEND,
                                               env=options)
        try:
            ports = [8000, 8001, 5174]
            if key:
                ports.append(8002)
            else:
                print("No Gemini key configured. Saved analyses are still available.")
            for port in ports:
                launch(port)
            for _ in range(60):
                if all(ready(p) for p in ports):
                    break
                time.sleep(.25)
            if not ready(8000) or not ready(5174):
                raise SystemExit("Garage startup failed. Check the port messages above.")
            print("AfterBadge is open. Keep this window open. Press Control+C to stop.", flush=True)
            if "--no-browser" not in sys.argv:
                webbrowser.open("http://127.0.0.1:5174/")
            while children:
                for port, process in list(children.items()):
                    if process.poll() is not None:
                        print(f"Service on port {port} stopped. Reopen the launcher to restart it.", flush=True)
                        del children[port]
                time.sleep(2)
        except KeyboardInterrupt:
            pass
        finally:
            for process in children.values():
                if process.poll() is None:
                    process.terminate()
            for process in children.values():
                process.wait()


if __name__ == "__main__":
    start()
