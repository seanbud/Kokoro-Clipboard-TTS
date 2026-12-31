use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem, Submenu},
    tray::TrayIcon,
    AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder,
};

mod selection;
mod sidecar;

use sidecar::SidecarManager;

#[cfg(target_os = "macos")]
const MACOS_TRAY_ICON: tauri::image::Image<'static> =
    tauri::include_image!("./icons/tray-icon-template.png");

/// State shared across the application.
pub struct AppState {
    pub sidecar: Mutex<SidecarManager>,
    pub tray: Mutex<Option<TrayIcon>>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ClipboardPayload {
    text: Option<String>,
    html: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    capture_outcome: Option<String>,
}

fn read_clipboard_with_retry(capture_outcome: Option<String>) -> Result<ClipboardPayload, String> {
    let mut last_error = String::new();
    for attempt in 0..4 {
        match arboard::Clipboard::new() {
            Ok(mut clipboard) => {
                let text = clipboard.get_text().ok();
                let html = clipboard.get().html().ok();
                if text.is_some() || html.is_some() {
                    return Ok(ClipboardPayload {
                        text,
                        html,
                        capture_outcome,
                    });
                }
                last_error = "The clipboard does not contain readable text".into();
            }
            Err(error) => {
                last_error = error.to_string();
            }
        }
        if attempt < 3 {
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
    }
    Err(last_error)
}

#[tauri::command]
async fn read_clipboard_payload(
    capture_selection: Option<bool>,
) -> Result<ClipboardPayload, String> {
    let should_capture = capture_selection.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let capture_outcome = if should_capture {
            let outcome = selection::copy_active_selection();
            match outcome {
                selection::SelectionCaptureOutcome::Captured
                | selection::SelectionCaptureOutcome::NoChange
                | selection::SelectionCaptureOutcome::UnsupportedPlatform => {}
                selection::SelectionCaptureOutcome::OwnWindowForeground
                | selection::SelectionCaptureOutcome::ForegroundChanged
                | selection::SelectionCaptureOutcome::PartialSendInput { .. }
                | selection::SelectionCaptureOutcome::ConcurrentClipboardChange => {
                    eprintln!("[Kokoro] Selection capture aborted: {outcome:?}");
                }
            }
            Some(outcome.as_str().to_string())
        } else {
            Some("skipped".into())
        };
        read_clipboard_with_retry(capture_outcome)
    })
    .await
    .map_err(|error| format!("Clipboard read task failed: {error}"))?
}

// ─── Tauri Commands ───────────────────────────────────────────────────────────

#[tauri::command]
async fn send_to_tts(
    text: String,
    speed: f32,
    voice: String,
    volume: f32,
    request_id: String,
    segments: serde_json::Value,
    lang_code: Option<String>,
) -> Result<String, String> {
    let client = reqwest::Client::new();
    let payload = serde_json::json!({
        "text": text,
        "speed": speed,
        "voice": voice,
        "volume": volume,
        "request_id": request_id,
        "segments": segments,
        "lang_code": lang_code,
    });

    let res = client
        .post("http://127.0.0.1:8790/tts")
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("TTS request failed: {e}"))?;

    if res.status().is_success() {
        Ok(request_id)
    } else {
        Err(format!("TTS server returned {}", res.status()))
    }
}

async fn post_playback_control(path: &str, request_id: String) -> Result<(), String> {
    let client = reqwest::Client::new();
    let res = client
        .post(format!("http://127.0.0.1:8790/{path}"))
        .json(&serde_json::json!({ "request_id": request_id }))
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if res.status().is_success() {
        Ok(())
    } else {
        Err(format!("Playback control returned {}", res.status()))
    }
}

#[tauri::command]
async fn pause_tts(request_id: String) -> Result<(), String> {
    post_playback_control("pause", request_id).await
}

#[tauri::command]
async fn resume_tts(request_id: String) -> Result<(), String> {
    post_playback_control("resume", request_id).await
}

#[tauri::command]
async fn set_tts_speed(request_id: String, speed: f32) -> Result<(), String> {
    if !(0.5..=2.0).contains(&speed) {
        return Err("Playback speed must be between 0.5 and 2.0".into());
    }
    let client = reqwest::Client::new();
    let res = client
        .post("http://127.0.0.1:8790/speed")
        .json(&serde_json::json!({ "request_id": request_id, "speed": speed }))
        .send()
        .await
        .map_err(|e| format!("Speed request failed: {e}"))?;

    if res.status().is_success() {
        Ok(())
    } else {
        Err(format!("Speed control returned {}", res.status()))
    }
}

#[tauri::command]
async fn stop_tts(request_id: String) -> Result<String, String> {
    post_playback_control("stop", request_id)
        .await
        .map_err(|e| format!("Stop request failed: {e}"))?;
    Ok("stopped".into())
}

#[tauri::command]
async fn get_audio_devices() -> Result<serde_json::Value, String> {
    let client = reqwest::Client::new();
    let res = client
        .get("http://127.0.0.1:8790/devices")
        .send()
        .await
        .map_err(|e| format!("Failed to get devices: {e}"))?;

    let json: serde_json::Value = res.json().await.map_err(|e| e.to_string())?;
    Ok(json)
}

#[tauri::command]
async fn set_audio_device(id: i32) -> Result<serde_json::Value, String> {
    let client = reqwest::Client::new();
    let payload = serde_json::json!({ "id": id });
    let res = client
        .post("http://127.0.0.1:8790/devices")
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Failed to set device: {e}"))?;

    let json: serde_json::Value = res.json().await.map_err(|e| e.to_string())?;
    Ok(json)
}

#[tauri::command]
async fn test_audio(volume: f32) -> Result<String, String> {
    let client = reqwest::Client::new();
    let payload = serde_json::json!({ "volume": volume });
    client
        .post("http://127.0.0.1:8790/test_audio")
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("Audio test failed: {e}"))?;
    Ok("playing".into())
}

#[tauri::command]
async fn get_sidecar_status(state: tauri::State<'_, AppState>) -> Result<String, String> {
    let mgr = state.sidecar.lock().unwrap();
    let status = mgr.status.lock().unwrap();
    Ok(status.clone())
}

#[tauri::command]
async fn get_sidecar_log_path(state: tauri::State<'_, AppState>) -> Result<String, String> {
    let mgr = state.sidecar.lock().unwrap();
    Ok(mgr
        .log_path
        .as_ref()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default())
}

#[tauri::command]
async fn start_sidecar(app: AppHandle, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let mut mgr = state.sidecar.lock().unwrap();
    mgr.spawn(&app)
}

#[tauri::command]
async fn ensure_reader_visible(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("reader") {
        let is_visible = win.is_visible().unwrap_or(false);
        if !is_visible {
            // Move to cursor and show
            if let Ok(cursor_pos) = app.cursor_position() {
                let size = win.inner_size().unwrap_or(tauri::PhysicalSize {
                    width: 380,
                    height: 140,
                });
                let x = (cursor_pos.x - (size.width as f64 / 2.0)) as i32;
                let y = (cursor_pos.y - (size.height as f64 / 2.0)) as i32;

                win.set_position(tauri::Position::Physical(tauri::PhysicalPosition { x, y }))
                    .map_err(|e| e.to_string())?;
            }
            win.show().map_err(|e| e.to_string())?;
            win.set_focus().map_err(|e| e.to_string())?;
        } else {
            // Already visible, just focus it
            win.set_focus().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
async fn hide_reader_window(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("reader") {
        win.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
const WINDOWS_READER_NATIVE_SHADOW: bool = false;

fn configure_reader_window(_app: &AppHandle) -> tauri::Result<()> {
    // DWM draws the shadow for an undecorated transparent window around the
    // full native rectangle, which exposes the otherwise invisible 380x140
    // reader viewport as a thin frame. The pill has its own inset CSS shadow,
    // so Windows can drop the native shadow without losing visual depth.
    // macOS keeps the configured native shadow unchanged.
    #[cfg(target_os = "windows")]
    if let Some(reader) = _app.get_webview_window("reader") {
        reader.set_shadow(WINDOWS_READER_NATIVE_SHADOW)?;
    }

    Ok(())
}

fn build_tray_menu(app: &AppHandle, language: &str) -> tauri::Result<Menu<tauri::Wry>> {
    let is_pt = language.eq_ignore_ascii_case("pt-br") || language.eq_ignore_ascii_case("pt");

    let read_label = if is_pt {
        "Ler Área de Transferência"
    } else {
        "Read Clipboard"
    };
    let settings_label = if is_pt { "Configurações" } else { "Settings" };
    let language_menu_label = if is_pt {
        "Idioma / Language"
    } else {
        "Language / Idioma"
    };
    let lang_pt_label = if is_pt {
        "✓ Português (Brasil)"
    } else {
        "Português (Brasil)"
    };
    let lang_en_label = if !is_pt { "✓ English" } else { "English" };
    let updates_label = if is_pt {
        "Verificar Atualizações"
    } else {
        "Check for Updates"
    };
    let tutorial_label = "Tutorial";
    let quit_label = if is_pt { "Sair" } else { "Exit" };

    let read_clipboard_item =
        MenuItem::with_id(app, "read_clipboard", read_label, true, None::<&str>)?;
    let settings_item = MenuItem::with_id(app, "settings", settings_label, true, None::<&str>)?;
    let lang_pt_item = MenuItem::with_id(app, "lang_pt_br", lang_pt_label, true, None::<&str>)?;
    let lang_en_item = MenuItem::with_id(app, "lang_en", lang_en_label, true, None::<&str>)?;
    let language_submenu = Submenu::with_items(
        app,
        language_menu_label,
        true,
        &[&lang_pt_item, &lang_en_item],
    )?;
    let updates_item = MenuItem::with_id(app, "check_updates", updates_label, true, None::<&str>)?;
    let tutorial_item = MenuItem::with_id(app, "tutorial", tutorial_label, true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", quit_label, true, None::<&str>)?;

    Menu::with_items(
        app,
        &[
            &read_clipboard_item,
            &settings_item,
            &language_submenu,
            &updates_item,
            &tutorial_item,
            &quit_item,
        ],
    )
}

#[tauri::command]
async fn set_app_language(app: AppHandle, language: String) -> Result<(), String> {
    if let Some(state) = app.try_state::<AppState>() {
        let tray_guard = state.tray.lock().unwrap();
        if let Some(tray) = tray_guard.as_ref() {
            let menu = build_tray_menu(&app, &language).map_err(|e| e.to_string())?;
            tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
        }
    }
    let is_pt = language.eq_ignore_ascii_case("pt-br") || language.eq_ignore_ascii_case("pt");
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.set_title(if is_pt {
            "Kokoro TTS — Configurações"
        } else {
            "Kokoro TTS — Settings"
        });
    }
    if let Some(win) = app.get_webview_window("tutorial") {
        let _ = win.set_title(if is_pt {
            "Bem-vindo ao Kokoro TTS"
        } else {
            "Welcome to Kokoro TTS"
        });
    }
    Ok(())
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = build_tray_menu(app, "en")?;

    let tray_builder = tauri::tray::TrayIconBuilder::with_id("main-tray")
        .icon(app.default_window_icon().unwrap().clone())
        .menu(&menu)
        .tooltip("Kokoro Clipboard TTS");

    #[cfg(target_os = "macos")]
    let tray_builder = tray_builder
        .icon(MACOS_TRAY_ICON)
        .icon_as_template(true)
        .show_menu_on_left_click(true);

    #[cfg(not(target_os = "macos"))]
    let tray_builder = tray_builder.show_menu_on_left_click(false);

    let tray = tray_builder
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "read_clipboard" => {
                let _ = app.emit(
                    "shortcut-triggered",
                    serde_json::json!({ "source": "tray", "captureSelection": false }),
                );
            }
            "settings" => {
                if let Some(win) = app.get_webview_window("settings") {
                    let _ = win.show();
                    let _ = win.set_focus();
                } else {
                    let _ = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("/".into()))
                        .title("Kokoro TTS — Settings")
                        .inner_size(480.0, 600.0)
                        .resizable(false)
                        .center()
                        .build();
                }
            }
            "lang_pt_br" => {
                if let Some(state) = app.try_state::<AppState>() {
                    if let Ok(tray_guard) = state.tray.lock() {
                        if let Some(tray) = tray_guard.as_ref() {
                            if let Ok(menu) = build_tray_menu(app, "pt-BR") {
                                let _ = tray.set_menu(Some(menu));
                            }
                        }
                    }
                }
                let _ = app.emit(
                    "tray-language-selected",
                    serde_json::json!({ "language": "pt-BR" }),
                );
            }
            "lang_en" => {
                if let Some(state) = app.try_state::<AppState>() {
                    if let Ok(tray_guard) = state.tray.lock() {
                        if let Some(tray) = tray_guard.as_ref() {
                            if let Ok(menu) = build_tray_menu(app, "en") {
                                let _ = tray.set_menu(Some(menu));
                            }
                        }
                    }
                }
                let _ = app.emit(
                    "tray-language-selected",
                    serde_json::json!({ "language": "en" }),
                );
            }
            "check_updates" => {
                if let Some(win) = app.get_webview_window("settings") {
                    let _ = win.show();
                    let _ = win.set_focus();
                    let _ = win.emit("check-for-updates", ());
                }
            }
            "tutorial" => {
                if let Some(win) = app.get_webview_window("tutorial") {
                    let _ = win.show();
                    let _ = win.set_focus();
                } else {
                    let _ = WebviewWindowBuilder::new(app, "tutorial", WebviewUrl::App("/".into()))
                        .title("Welcome to Kokoro TTS")
                        .inner_size(520.0, 480.0)
                        .resizable(false)
                        .center()
                        .decorations(false)
                        .build();
                }
            }
            "quit" => {
                // Kill sidecar before exiting
                if let Some(state) = app.try_state::<AppState>() {
                    let mut mgr = state.sidecar.lock().unwrap();
                    mgr.kill();
                }
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;

    if let Some(state) = app.try_state::<AppState>() {
        let mut t = state.tray.lock().unwrap();
        *t = Some(tray);
    }

    Ok(())
}

#[cfg(all(test, target_os = "windows"))]
mod reader_window_tests {
    use super::WINDOWS_READER_NATIVE_SHADOW;

    #[test]
    fn windows_reader_uses_only_the_inset_css_shadow() {
        assert!(!WINDOWS_READER_NATIVE_SHADOW);
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tray_icon_tests {
    use super::MACOS_TRAY_ICON;

    #[test]
    fn macos_tray_icon_is_a_sparse_retina_template() {
        assert_eq!(
            (MACOS_TRAY_ICON.width(), MACOS_TRAY_ICON.height()),
            (44, 44)
        );

        let visible_pixels = MACOS_TRAY_ICON
            .rgba()
            .chunks_exact(4)
            .filter(|pixel| pixel[3] > 16)
            .count();
        let total_pixels = (MACOS_TRAY_ICON.width() * MACOS_TRAY_ICON.height()) as usize;

        assert!(visible_pixels > total_pixels / 10);
        assert!(visible_pixels < total_pixels / 2);
    }
}

// ─── App Entry ────────────────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // ── Single Instance Guard (must be first plugin) ──
    // If the app is already running, focus the existing instance and exit.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // When a second instance is launched, just show the settings window
            // of the already-running instance so the user knows it's alive.
            if let Some(win) = app.get_webview_window("settings") {
                let _ = win.show();
                let _ = win.set_focus();
            }
        }));
    }

    let builder = builder
        .plugin(tauri_plugin_log::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_shell::init())
        .manage(AppState {
            sidecar: Mutex::new(SidecarManager::new()),
            tray: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            read_clipboard_payload,
            send_to_tts,
            pause_tts,
            resume_tts,
            set_tts_speed,
            stop_tts,
            ensure_reader_visible,
            hide_reader_window,
            get_audio_devices,
            set_audio_device,
            test_audio,
            get_sidecar_status,
            get_sidecar_log_path,
            start_sidecar,
            set_app_language,
        ])
        .setup(|app| {
            // ── Show splash window IMMEDIATELY ──
            if let Some(splash) = app.get_webview_window("splash") {
                let _ = splash.show();
            }
            let handle = app.handle().clone();

            // ── Apply platform-specific reader chrome ──
            configure_reader_window(&handle)?;

            // ── Setup System Tray ──
            setup_tray(&handle)?;

            // ── Register default global shortcut ──
            use tauri_plugin_global_shortcut::GlobalShortcutExt;
            #[cfg(target_os = "macos")]
            let shortcut = "control+option+r";
            #[cfg(not(target_os = "macos"))]
            let shortcut = "super+shift+q";
            let handle_for_shortcut = handle.clone();
            app.handle().plugin(
                tauri_plugin_global_shortcut::Builder::new()
                    .with_handler(move |_app, _shortcut, event| {
                        if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                            let _ = handle_for_shortcut.emit(
                                "shortcut-triggered",
                                serde_json::json!({ "source": "global-shortcut", "captureSelection": true }),
                            );
                        }
                    })
                    .build(),
            )?;
            app.global_shortcut()
                .register(shortcut)
                .map_err(|e| {
                    eprintln!("[Kokoro] Failed to register shortcut: {e}");
                    e
                })
                .ok();

            // ── Background Clipboard Poller ──────────────────────────────────────────
            // Monitors for any global clipboard change without intercepting shortcuts.
            // Helps provide immediate "subtle" feedback when user copies text anywhere.
            use tauri_plugin_clipboard_manager::ClipboardExt;
            let handle_for_polling = handle.clone();
            tauri::async_runtime::spawn(async move {
                // Initialize with current clipboard content to avoid flash on startup
                let mut last_clipboard = handle_for_polling
                    .clipboard()
                    .read_text()
                    .unwrap_or_default();
                loop {
                    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                    if let Ok(current) = handle_for_polling.clipboard().read_text() {
                        if !current.is_empty() && current != last_clipboard {
                            // Only emit if the reader widget is actually open
                            let is_visible = if let Some(win) =
                                handle_for_polling.get_webview_window("reader")
                            {
                                win.is_visible().unwrap_or(false)
                            } else {
                                false
                            };

                            if is_visible {
                                let _ = handle_for_polling.emit("global-clipboard-change", ());
                            }
                            last_clipboard = current;
                        }
                    }
                }
            });

            Ok(())
        });

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    // ── Kill-Switch: ensure sidecar dies when the app exits ──
    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<AppState>() {
                let mut mgr = state.sidecar.lock().unwrap();
                mgr.kill();
            }
        }
    });
}
