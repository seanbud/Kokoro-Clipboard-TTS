use serde::{Deserialize, Serialize};
use std::io::Write;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_shell::{process::CommandChild, ShellExt};

mod startup;

const HEALTH_URL: &str = "http://127.0.0.1:8790/health";

async fn healthy(client: &reqwest::Client, url: &str) -> bool {
    let Ok(response) = client.get(url).send().await else {
        return false;
    };
    response.status().is_success()
        && matches!(response.json::<serde_json::Value>().await,
            Ok(body) if body["status"] == "ok" && body["sidecar"] == "kokoro-tts")
}

const TTS_EVENT_PREFIX: &str = "[TTS_EVENT] ";

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct TtsEvent {
    schema_version: u8,
    request_id: String,
    event: String,
    timestamp_ms: u64,
    #[serde(default)]
    data: serde_json::Value,
}

fn parse_tts_event(line: &str) -> Option<TtsEvent> {
    let payload = line.trim().strip_prefix(TTS_EVENT_PREFIX)?;
    serde_json::from_str(payload).ok()
}

fn startup_status_for_line(line: &str) -> Option<&'static str> {
    if line.contains("[Sidecar] Initializing Kokoro Pipeline") {
        Some("loading-model")
    } else if line.contains("[Sidecar] Pipeline initialized successfully") {
        Some("warming-engine")
    } else {
        None
    }
}

/// Manages the lifecycle of the Kokoro TTS sidecar process.
///
/// The sidecar is a PyInstaller-built Python executable that runs a local
/// HTTP server on port 8790. This struct wraps spawning and killing it
/// to ensure we never leave ghost processes behind.
pub struct SidecarManager {
    child: Option<CommandChild>,
    pub status: Arc<Mutex<String>>,
    /// Path to the sidecar's log file (stdout + stderr captured here).
    pub log_path: Option<std::path::PathBuf>,
}

impl SidecarManager {
    pub fn new() -> Self {
        Self {
            child: None,
            status: Arc::new(Mutex::new("disconnected".into())),
            log_path: None,
        }
    }

    /// Spawn the Kokoro sidecar binary.
    ///
    /// The binary is expected at `src-tauri/binaries/kokoro{.exe}` and
    /// configured via `bundle.externalBin` in `tauri.conf.json`.
    pub fn spawn(&mut self, app: &AppHandle) -> Result<(), String> {
        // If already running, don't double-spawn
        if self.is_running() {
            return Ok(());
        }

        // Old tasks keep the disconnected state of their own child.
        self.status = Arc::new(Mutex::new("starting".into()));
        let _ = app.emit("sidecar-status", "starting");
        self.spawn_child(app).map_err(|error| {
            startup::publish(&self.status, "error:spawn", |s| {
                let _ = app.emit("sidecar-status", s);
            });
            if let Some(path) = &self.log_path {
                if let Ok(mut file) = std::fs::OpenOptions::new().append(true).open(path) {
                    let _ = writeln!(file, "[SIDECAR ERROR] {error}");
                }
            }
            error
        })
    }

    fn spawn_child(&mut self, app: &AppHandle) -> Result<(), String> {
        // ─── Open sidecar log file ───
        // All sidecar stdout/stderr is captured here so users can diagnose errors.
        let log_dir = app
            .path()
            .app_log_dir()
            .unwrap_or_else(|_| std::env::temp_dir());
        let _ = std::fs::create_dir_all(&log_dir);
        let log_path = log_dir.join("kokoro-sidecar.log");
        let log_file = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&log_path)
            .ok();
        let log_file_arc: Arc<Mutex<Option<std::fs::File>>> = Arc::new(Mutex::new(log_file));
        self.log_path = Some(log_path.clone());
        println!("[Kokoro] Sidecar log: {:?}", log_path);

        // On Windows, if the developer forcefully stops the Tauri dev server (Ctrl+C),
        // the Rust app dies instantly without running its Exit handler, leaving the sidecar
        // orphaned in the background locking files and ports. Let's kill any ghosts first.
        #[cfg(target_os = "windows")]
        {
            // Must complete BEFORE we spawn, so use blocking .output().
            // This is safe because start_sidecar is called from the frontend
            // after the first paint, not from the Rust setup hook.
            let _ = std::process::Command::new("taskkill")
                .args(["/F", "/IM", "kokoro-x86_64-pc-windows-msvc.exe", "/T"])
                .output();
            let _ = std::process::Command::new("taskkill")
                .args(["/F", "/IM", "kokoro.exe", "/T"])
                .output();

            // Kill anything holding port 8790 (zombie python.exe from dev mode)
            let _ = std::process::Command::new("powershell")
                .args(["-Command", "Get-NetTCPConnection -LocalPort 8790 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }"])
                .output();

            // Brief pause to let the port fully release
            std::thread::sleep(Duration::from_millis(200));
        }

        #[cfg(not(target_os = "windows"))]
        {
            // MacOS / Linux ghost busting
            let _ = std::process::Command::new("pkill")
                .args(["-f", "kokoro_server.py"])
                .output();
            let _ = std::process::Command::new("pkill")
                .args(["-f", "kokoro-universal-apple-darwin"])
                .output();
            let _ = std::process::Command::new("pkill")
                .args(["-f", "kokoro-aarch64-apple-darwin"])
                .output();

            // Forcefully free port 8790
            let _ = std::process::Command::new("sh")
                .args(["-c", "lsof -ti:8790 | xargs kill -9 2>/dev/null"])
                .output();

            std::thread::sleep(Duration::from_millis(200));
        }

        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_millis(500))
            .build()
            .map_err(|e| format!("Failed to create health client: {e}"))?;

        println!("[Kokoro] Attempting to spawn sidecar...");

        // ─── Development vs Production Spawning ───

        let (mut rx, child) = if cfg!(debug_assertions) {
            println!("[Kokoro] DEBUG MODE: Spawning sidecar from source using venv...");

            // Resolve project root robustly
            let mut project_root =
                std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));

            // If we are currently in src-tauri, go up one level
            if project_root.ends_with("src-tauri") {
                project_root = project_root.parent().unwrap().to_path_buf();
            }

            let mut python_path = if cfg!(target_os = "windows") {
                project_root
                    .join(".sidecar-venv")
                    .join("Scripts")
                    .join("python.exe")
            } else {
                project_root
                    .join(".sidecar-venv")
                    .join("bin")
                    .join("python")
            };

            let script_path = project_root.join("sidecar").join("kokoro_server.py");

            // If not found at current_dir, try a few levels up (sometimes dev runners change CWD)
            if !python_path.exists() {
                if let Ok(exe_path) = std::env::current_exe() {
                    let mut p = exe_path.clone();
                    // Try to find the root by looking for .sidecar-venv
                    for _ in 0..10 {
                        if p.join(".sidecar-venv").exists() {
                            project_root = p;
                            python_path = if cfg!(target_os = "windows") {
                                project_root
                                    .join(".sidecar-venv")
                                    .join("Scripts")
                                    .join("python.exe")
                            } else {
                                project_root
                                    .join(".sidecar-venv")
                                    .join("bin")
                                    .join("python")
                            };
                            break;
                        }
                        if let Some(parent) = p.parent() {
                            p = parent.to_path_buf();
                        } else {
                            break;
                        }
                    }
                }
            }

            println!("[Kokoro] Final Project Root: {:?}", project_root);
            println!("[Kokoro] Venv Python: {:?}", python_path);

            if !python_path.exists() {
                return Err(format!(
                    "Python venv not found. Tried looking in {:?} and path {:?}",
                    project_root, python_path
                ));
            }

            let cmd = app
                .shell()
                .command(python_path.to_string_lossy().to_string())
                .args([script_path.to_string_lossy().to_string()]);

            cmd.spawn()
                .map_err(|e| format!("Failed to spawn python source: {e}"))?
        } else {
            println!("[Kokoro] RELEASE MODE: Spawning bundled sidecar binary...");
            let sidecar = app
                .shell()
                .sidecar("kokoro")
                .map_err(|e| format!("Failed to create sidecar command: {e}"))?;

            sidecar
                .spawn()
                .map_err(|e| format!("Failed to spawn sidecar binary: {e}"))?
        };

        let log_file_arc2 = Arc::clone(&log_file_arc);
        let log_path_for_errors = log_path.clone();
        let handle_for_stdout = app.clone();
        let status = Arc::clone(&self.status);
        tauri::async_runtime::spawn(async move {
            use tauri_plugin_shell::process::CommandEvent;
            let emit = |s: &str| {
                let _ = handle_for_stdout.emit("sidecar-status", s);
            };
            while let Some(event) = rx.recv().await {
                match event {
                    CommandEvent::Stdout(line) => {
                        let line_str = String::from_utf8_lossy(&line);
                        // Write to log file
                        if let Ok(mut guard) = log_file_arc2.lock() {
                            if let Some(f) = guard.as_mut() {
                                let _ = writeln!(f, "{}", line_str.trim_end());
                            }
                        }
                        // Structured lifecycle events are forwarded verbatim. Legacy log
                        // parsing remains temporarily for compatibility with old sidecars.
                        if let Some(tts_event) = parse_tts_event(&line_str) {
                            if tts_event.event == "error" {
                                let error_msg = tts_event
                                    .data
                                    .get("message")
                                    .and_then(|value| value.as_str())
                                    .unwrap_or("Unknown TTS error");
                                if let Ok(mut f) = std::fs::OpenOptions::new()
                                    .create(true)
                                    .append(true)
                                    .open(&log_path_for_errors)
                                {
                                    let _ = writeln!(
                                        f,
                                        "[TTS ERROR request={}] {}",
                                        tts_event.request_id, error_msg,
                                    );
                                }
                            }
                            let _ = handle_for_stdout.emit("tts-event", tts_event);
                        } else if let Some(startup_status) = startup_status_for_line(&line_str) {
                            startup::publish(&status, startup_status, emit);
                        } else if line_str.contains("Chunk 0") {
                            let _ = handle_for_stdout.emit("tts-speaking", ());
                        } else if line_str.contains("[STATUS] FINISHED") {
                            let _ = handle_for_stdout.emit("tts-finished", ());
                        } else if line_str.contains("[STATUS] ERROR") {
                            let replaced = line_str.replace("[STATUS] ERROR:", "");
                            let error_msg = replaced.trim().to_string();
                            let _ = handle_for_stdout.emit("tts-error", error_msg.clone());
                            // Append TTS errors to log file for post-startup diagnostics.
                            // The startup log is closed after the engine is ready, but errors
                            // are always worth capturing so users can share them.
                            if let Ok(mut f) = std::fs::OpenOptions::new()
                                .create(true)
                                .append(true)
                                .open(&log_path_for_errors)
                            {
                                let _ = writeln!(f, "[TTS ERROR] {}", error_msg);
                            }
                        }
                        print!("{}", line_str);
                    }
                    CommandEvent::Stderr(line) => {
                        let line_str = String::from_utf8_lossy(&line);
                        // Write stderr to log file too (PyInstaller bootstrap errors land here)
                        if let Ok(mut guard) = log_file_arc2.lock() {
                            if let Some(f) = guard.as_mut() {
                                let _ = writeln!(f, "[ERR] {}", line_str.trim_end());
                            }
                        }
                        eprint!("{}", line_str);
                    }
                    CommandEvent::Terminated(payload) => {
                        startup::publish(&status, "error:terminated", emit);
                        if let Some(file) = log_file_arc2.lock().unwrap().as_mut() {
                            let _ = writeln!(file, "[Kokoro] Sidecar terminated: {payload:?}");
                        }
                        println!("[Kokoro] Sidecar terminated with payload: {:?}", payload);
                        let _ = handle_for_stdout.emit("tts-finished", ());
                        return;
                    }
                    CommandEvent::Error(err) => {
                        eprintln!("[Kokoro] Sidecar event error: {}", err);
                        let _ = handle_for_stdout.emit("tts-error", err.to_string());
                        // Append process-level errors to log file too
                        if let Ok(mut f) = std::fs::OpenOptions::new()
                            .create(true)
                            .append(true)
                            .open(&log_path_for_errors)
                        {
                            let _ = writeln!(f, "[SIDECAR ERROR] {}", err);
                        }
                    }
                    _ => {}
                }
            }
            // A stream read error alone need not mean the process died.
            // If the event channel closes without an exit payload, stop polling.
            startup::publish(&status, "error:process", emit);
        });

        self.child = Some(child);

        // ─── Health Check Polling ───
        let handle_for_health = app.clone();
        let status = Arc::clone(&self.status);
        tauri::async_runtime::spawn(async move {
            let start = std::time::Instant::now();
            startup::poll(
                &status,
                || healthy(&client, HEALTH_URL),
                |s| {
                    let elapsed = start.elapsed().as_secs_f32();
                    println!("[Kokoro] Sidecar health: {s} after {elapsed:.1}s");
                    if let Some(file) = log_file_arc.lock().unwrap().as_mut() {
                        let _ = writeln!(file, "[Kokoro] Sidecar health: {s} after {elapsed:.1}s");
                    }
                    let _ = handle_for_health.emit("sidecar-status", s);
                },
            )
            .await;
        });

        Ok(())
    }

    pub fn kill(&mut self) {
        if let Some(child) = self.child.take() {
            *self.status.lock().unwrap() = "disconnected".into();
            let pid = child.pid();

            #[cfg(target_os = "windows")]
            {
                // Force kill the process tree to ensure spawned multiprocessing workers die
                let _ = std::process::Command::new("taskkill")
                    .args(["/F", "/PID", &pid.to_string(), "/T"])
                    .output();
            }

            #[cfg(not(target_os = "windows"))]
            {
                // Force kill all direct child processes (multiprocessing workers)
                let _ = std::process::Command::new("pkill")
                    .args(["-9", "-P", &pid.to_string()])
                    .output();
            }

            match child.kill() {
                Ok(()) => {
                    println!("[Kokoro] Sidecar killed (PID: {})", pid);
                }
                Err(e) => {
                    println!(
                        "[Kokoro] Sidecar killed or already dead (PID: {}). Error: {}",
                        pid, e
                    );
                }
            }
        }
    }

    pub fn is_running(&mut self) -> bool {
        self.child.is_some()
    }
}

impl Drop for SidecarManager {
    fn drop(&mut self) {
        self.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::{parse_tts_event, startup_status_for_line, TTS_EVENT_PREFIX};

    #[tokio::test]
    async fn health_requires_a_successful_kokoro_response() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/health", listener.local_addr().unwrap());
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let ok = r#"{"status":"ok","sidecar":"kokoro-tts"}"#;
        for (code, body, expected) in [
            ("503 Unavailable", ok, false),
            ("200 OK", "invalid", false),
            ("200 OK", r#"{"status":"ok","sidecar":"other"}"#, false),
            ("200 OK", ok, true),
        ] {
            let serve = async {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut lines = BufReader::new(&mut stream).lines();
                assert_eq!(
                    lines.next_line().await.unwrap().unwrap(),
                    "GET /health HTTP/1.1"
                );
                while !lines.next_line().await.unwrap().unwrap().is_empty() {}
                let response = format!(
                    "HTTP/1.1 {code}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(response.as_bytes()).await.unwrap();
            };
            let ((), actual) = tokio::join!(serve, super::healthy(&client, &url));
            assert_eq!(actual, expected);
        }
    }

    #[test]
    fn parses_structured_tts_event() {
        let line = concat!(
            "[TTS_EVENT] ",
            r#"{"schemaVersion":1,"requestId":"request-123","event":"chunk_ready","timestampMs":42,"data":{"chunkIndex":0}}"#,
        );

        let event = parse_tts_event(line).expect("event should parse");

        assert_eq!(event.schema_version, 1);
        assert_eq!(event.request_id, "request-123");
        assert_eq!(event.event, "chunk_ready");
        assert_eq!(event.timestamp_ms, 42);
        assert_eq!(event.data["chunkIndex"], 0);
    }

    #[test]
    fn ignores_human_readable_and_malformed_logs() {
        assert!(parse_tts_event("[Sidecar] Generated chunk 0").is_none());
        assert!(parse_tts_event(TTS_EVENT_PREFIX).is_none());
        assert!(parse_tts_event("[TTS_EVENT] {not-json}").is_none());
    }

    #[test]
    fn identifies_real_startup_milestones() {
        assert_eq!(
            startup_status_for_line("[Sidecar] Initializing Kokoro Pipeline..."),
            Some("loading-model")
        );
        assert_eq!(
            startup_status_for_line("[Sidecar] Pipeline initialized successfully."),
            Some("warming-engine")
        );
        assert_eq!(startup_status_for_line("ordinary log line"), None);
    }
}
