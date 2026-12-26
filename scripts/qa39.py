"""Run only on the isolated GitHub-hosted QA runners. No application changes."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import urllib.request

import psutil

assert os.environ.get("GITHUB_ACTIONS") == "true"
target = sys.argv[1]
arm = target == "aarch64-apple-darwin"
config = json.loads(Path("src-tauri/tauri.conf.json").read_text())
sizes = {w["label"]: f"{w['width']}x{w['height']}" for w in config["app"]["windows"]}
release = Path("src-tauri/target") / target / "release"
if sys.platform == "darwin":
    bundle = release / "bundle/macos/kokoro-clipboard-tts.app"
    subprocess.run(["codesign", "--verify", "--deep", "--strict", str(bundle)], check=True)
    exe = bundle / "Contents/MacOS/kokoro-clipboard-tts"
    log_root = Path.home() / "Library/Logs"
else:
    installer = next((release / "bundle/nsis").glob("*.exe"))
    destination = Path(os.environ["RUNNER_TEMP"]) / "qa39"
    subprocess.run([str(installer), "/S", f"/D={destination}"], check=True, timeout=180)
    exe = destination / "kokoro-clipboard-tts.exe"
    log_root = Path(os.environ["LOCALAPPDATA"])
log_path = log_root / "com.kokoro.clipboard-tts"
if sys.platform == "win32":
    log_path /= "logs"
log_path /= "kokoro-sidecar.log"
address = ("127.0.0.1", 8790)
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def listening():
    with socket.socket() as sock:
        sock.settimeout(0.5)
        return sock.connect_ex(address) == 0


def request(path, payload=None):
    req = urllib.request.Request(
        "http://127.0.0.1:8790/" + path,
        data=json.dumps(payload).encode() if payload else None,
        headers={"Content-Type": "application/json"},
    )
    with opener.open(req, timeout=5) as reply:
        return json.load(reply)


def windows(pid):
    return subprocess.check_output(["./qa39-windows", str(pid)], text=True).splitlines()


def run_case(case):
    assert not listening(), "Port 8790 was already occupied"
    print("Launching", exe, case)
    start = time.monotonic()
    app = psutil.Popen([str(exe.resolve())])
    sidecar = None
    children = []
    try:
        while time.monotonic() - start < 45:
            assert app.poll() is None, "App exited before spawning"
            sidecar = next((c for c in app.children() if c.name().lower() in ("kokoro", "kokoro.exe")), None)
            if sidecar:
                break
            time.sleep(0.05)
        assert sidecar, "No packaged child"
        if case != "normal":
            sidecar.suspend()
            assert not sidecar.children(), "Did not pause before extraction completed"
        if sys.platform == "darwin":
            visible = windows(app.pid)
            print("Initial windows", visible)
            assert sizes["splash"] in visible
        if case == "exit":
            sidecar.kill()
            time.sleep(5)
            log = log_path.read_text(errors="replace")
            assert "Sidecar terminated:" in log and "Sidecar health:" not in log
            assert sizes["splash"] in windows(app.pid)
            return
        if case != "normal":
            time.sleep(max(0, case - (time.monotonic() - start)))
            assert not listening()
            assert sizes["splash"] in windows(app.pid)
            sidecar.resume()
        while not listening():
            assert app.poll() is None and sidecar.is_running()
            assert time.monotonic() - start < 470
            time.sleep(0.25)
        healthy_at = time.monotonic() - start
        print("Health available after", round(healthy_at, 1))
        status = request("health")
        assert status["status"] == "ok" and status["sidecar"] == "kokoro-tts"
        time.sleep(10)
        log = log_path.read_text(errors="replace")
        assert "Loading bundled model weights" in log and "Sonic speed DSP ready" in log
        print([line for line in log.splitlines() if "Sidecar health:" in line])
        assert log.count("Sidecar health: error:timeout") == int(case in (200, 330))
        assert log.count("Sidecar health: ready") == int(case != 330)
        if sys.platform == "darwin":
            visible = windows(app.pid)
            print("Final windows", visible)
            assert (sizes["splash"] in visible) == (case == 330)
            if case != 330:
                assert sizes["tutorial"] in visible, "First-run tutorial did not open"
        if case == 330:
            return
        if arm:
            print("Output devices", request("devices"))
            result = request("tts", {"text": "Kokoro startup check.", "request_id": "qa39"})
            assert result["status"] == "ok"
            for _ in range(90):
                log = log_path.read_text(errors="replace")
                if '"event":"error"' in log or '"event":"playback_finished"' in log:
                    break
                time.sleep(0.5)
            assert '"event":"playback_started"' in log and '"event":"playback_finished"' in log, "Audio playback did not complete"
            print("Received playback start and finish events")
    finally:
        if log_path.exists():
            print(log_path.read_text(errors="replace")[-1800:])
        if app.is_running():
            children = app.children(recursive=True)
            app.terminate()
        for child in reversed(children):
            try:
                child.kill()
            except psutil.NoSuchProcess:
                pass
        psutil.wait_procs([app, *children], timeout=8)
        assert not listening(), "Listener remained after cleanup"


failures = []
for case in (["normal", 98, 200, 330, "exit", "normal", "normal", "normal"] if arm else ["normal"]):
    try:
        run_case(case)
    except Exception as exc:
        import traceback
        traceback.print_exc()
        failures.append(case)
    else:
        print("Completed", case)
assert not failures, failures
