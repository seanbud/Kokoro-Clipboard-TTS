# Apple Silicon startup validation for [#39](https://github.com/seanbud/Kokoro-Clipboard-TTS/issues/39)

These are acceptance checks to run on a Mac. The December 7 report describes
four v0.8.3 launches taking 95–112 seconds. The 111-second case should reach
Ready without a restart or an error at 90 seconds. The proposed 180-second
timeout and 300-second recovery limit are measured from the first Rust probe.

## Build a local release bundle

Use a clean worktree with the patch, native arm64 Terminal, Xcode command line
tools, Node 20.19+ or 22.12+, Python 3.10, stable Rust, PortAudio and libsndfile.
Run from the repository root. The local config override skips updater artifacts
only for this test. Keep the normal one-file packaging and ad hoc app signing.

```bash
set -e
test "$(uname -m)" = arm64
rustup target add aarch64-apple-darwin
npm ci
python3.10 -m venv .sidecar-venv
source .sidecar-venv/bin/activate
python -m pip install -r requirements.txt
python -c "from huggingface_hub import snapshot_download; snapshot_download(repo_id='hexgrad/Kokoro-82M', local_dir='sidecar/model', allow_patterns=['config.json','kokoro-v1_0.pth','voices/*.pt'])"
test -s sidecar/model/config.json
test -s sidecar/model/kokoro-v1_0.pth
test -n "$(find sidecar/model/voices -name '*.pt' -print -quit)"
python scripts/build_local_sidecar.py
test -x src-tauri/binaries/kokoro-aarch64-apple-darwin
test -s src-tauri/binaries/kokoro-aarch64-apple-darwin
npm run tauri -- build --target aarch64-apple-darwin --bundles app \
  --config '{"bundle":{"createUpdaterArtifacts":false}}'
APP=src-tauri/target/aarch64-apple-darwin/release/bundle/macos/kokoro-clipboard-tts.app
BIN="$APP/Contents/MacOS/kokoro-clipboard-tts"
file "$BIN" "$APP/Contents/MacOS/kokoro"
codesign --verify --deep --strict "$APP"
```

Confirm arm64 and the build message about bundling local model weights.
A development launch uses the venv and skips extraction. A standalone sidecar
check on port 8794 bypasses both the Rust monitor and the splash.

## Exercise the unchanged bundle first

1. Quit all Kokoro instances from the menu bar. Check
   `lsof -nP -iTCP:8790 -sTCP:LISTEN` for a free port before each launch.
   Stop if occupied, since the app's existing cleanup kills port owners.
   Disconnect networking after building. Launch the app with `open "$APP"`.
2. Record launch time, model and warm-up messages, first healthy response,
   Ready and splash dismissal. Check `curl -fsS --max-time 1 http://127.0.0.1:8790/health`
   for JSON with `status=ok` and `sidecar=kokoro-tts`. Verify exactly one
   `Sidecar health: ready` line in
   `~/Library/Logs/com.kokoro.clipboard-tts/kokoro-sidecar.log`.
   Archive the log before relaunch because startup truncates it.
3. Expect the splash to close about 1.8 seconds after Ready. Complete the
   tutorial if shown. Copy a harmless sentence and use Control+Option+R.
   Verify audible playback and stop. Quit, verify the listener is gone and
   repeat for four launches total, including the first one after a reboot.

## Force the timing boundaries in a disposable QA build

In a second clean worktree with this patch, insert the following indented
block immediately **before** `app.run(...)` in `sidecar/kokoro_server.py`.
Repeat the build above in that worktree. Never ship this modification.
It delays binding after real model and DSP warm-up, leaving Rust and the
splash unchanged.

```python
    import time
    if os.environ.get("QA_EXIT") == "1":
        raise SystemExit(42)
    time.sleep(max(0, int(os.environ.get("QA_BIND_AT", "0")) - time.time()))
```

Launch from Terminal using the QA bundle's executable so the child inherits
the chosen deadline. For example, run `QA_BIND_AT=$(($(date +%s) + 111)) "$BIN"`.
Use another Terminal for curl and log checks. The deadline sets a minimum
launch duration. Use the observed elapsed times for all judgments.

| Case | Expected result |
| --- | --- |
| Bind at 111 seconds | No error at 90 seconds. One Ready within about 3 seconds of health, then dismissal and working speech. |
| Bind at 200 seconds | One `error:timeout` near 180 seconds with log controls. One Ready within about 6 seconds of health clears the error and speech works without relaunching. |
| Bind at 330 seconds | One timeout. Terminal shows polling stopped around 300 seconds. No Ready even after curl succeeds. Quit and relaunch normally. |
| `QA_EXIT=1 "$BIN"` | Prompt process-exit error after the child exits. Log shows the termination. No later timeout or Ready. |
| Quit during delayed startup | No orphan listener, stale Ready event or extra process on the next launch. |

Record the commit, machine, macOS version, timings, log excerpts and pass/fail
per case. Separate natural launches from injected delays. Repeat a normal
packaged launch on Intel macOS and Windows x64 before merging the shared change.
