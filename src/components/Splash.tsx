import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow, getAllWebviewWindows } from "@tauri-apps/api/webviewWindow";
import { load } from "@tauri-apps/plugin-store";
import { error } from "@tauri-apps/plugin-log";
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import icon from "../assets/icon.png";
import {
  estimatedStartupProgress,
  type StartupStage,
} from "../utils/startupProgress";

export default function Splash() {
  const [status, setStatus] = useState("Initializing...");
  const [dots, setDots] = useState("");
  const [logPath, setLogPath] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [startupStage, setStartupStage] = useState<StartupStage>("starting");
  const [startupElapsedMs, setStartupElapsedMs] = useState(0);

  // Read the version from the packaged app metadata so this always reflects
  // the build the user actually launched.
  useEffect(() => {
    let active = true;
    getVersion()
      .then((version) => {
        if (active) setAppVersion(version);
      })
      .catch(() => {
        // Version text is helpful but must never block engine startup.
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (startupStage === "ready" || startupStage === "error") return;
    const startedAt = Date.now() - startupElapsedMs;
    const timer = window.setInterval(() => {
      setStartupElapsedMs(Date.now() - startedAt);
    }, 250);
    return () => window.clearInterval(timer);
  }, [startupStage]);

  // Animated dots for loading states
  useEffect(() => {
    const timer = setInterval(() => {
      setDots((d) => (d.length >= 3 ? "" : d + "."));
    }, 500);
    return () => clearInterval(timer);
  }, []);

  // Fetch the log path on a startup failure.
  const handleEngineError = async () => {
    if (logPath) return; // already fetched
    try {
      const path = await invoke<string>("get_sidecar_log_path");
      if (path) setLogPath(path);
    } catch {
      // non-fatal – just won't show log path
    }
  };

  // ── Main startup orchestration ──
  // Events and stored snapshots follow the same transitions.
  useEffect(() => {
    let active = true;
    let readyHandled = false; // Prevent double-fire from event + poller

    const onReady = () => {
      if (readyHandled || !active) return;
      readyHandled = true;
      setStartupStage("ready");
      setStatus("Ready!");
      setTimeout(() => { if (active) handleReady(); }, 1800);
    };

    let lastStatus = "";
    const failed = () => lastStatus.startsWith("error") && lastStatus !== "error:timeout";
    const applyStatus = (s: string) => {
      if (!active || readyHandled || failed() || s === lastStatus) return;
      // A timeout can recover, but progress alone cannot clear the error.
      if (lastStatus === "error:timeout" && s !== "ready" && !s.startsWith("error")) return;

      lastStatus = s;
      if (s === "ready") {
        onReady();
      } else if (s === "starting") {
        setStartupStage("starting");
        setStatus("Starting TTS Engine");
      } else if (s === "loading-model") {
        setStartupStage("loading-model");
        setStatus("Loading Speech Model");
      } else if (s === "warming-engine") {
        setStartupStage("warming-engine");
        setStatus("Warming Up Voice");
      } else if (s.startsWith("error")) {
        setStartupStage("error");
        if (s === "error:timeout") setStatus("Engine Startup Timed Out");
        else if (s === "error:terminated") setStatus("Engine Process Exited");
        else setStatus("Engine Error");
        handleEngineError();
      }
    };

    const unlisten = listen<string>("sidecar-status", (event) => applyStatus(event.payload));
    invoke("start_sidecar").catch((e) => {
      console.error("[Splash] Failed to start sidecar:", e);
      applyStatus("error:spawn");
    });

    // A snapshot requested before an event must not roll the splash back.
    const pollInterval = setInterval(async () => {
      if (!active || readyHandled || failed()) return;
      const before = lastStatus;
      try {
        const snapshot = await invoke<string>("get_sidecar_status");
        if (before === lastStatus) applyStatus(snapshot);
      } catch (e) {
        console.warn("[Splash] Could not read sidecar status:", e);
      }
    }, 1000);

    return () => {
      active = false;
      clearInterval(pollInterval);
      unlisten.then((fn) => fn());
    };
  }, []);

  // ── Handle the "Ready" transition ──
  const handleReady = async () => {
    try {
      const store = await load("settings.json", { defaults: {}, autoSave: false });
      const done = await store.get<boolean>("first-run-done");

      if (!done) {
        const windows = await getAllWebviewWindows();
        const tutWin = windows.find(w => w.label === "tutorial");
        if (tutWin) {
          await tutWin.show();
          await tutWin.setFocus();
        }
      }

      const win = getCurrentWebviewWindow();
      await win.close().catch(() => win.destroy());
    } catch (err) {
      error(`[Splash] Ready handler failed: ${err}`);
      getCurrentWebviewWindow().destroy().catch(() => {});
    }
  };

  // ── Log path helpers ──
  const handleCopyPath = () => {
    if (!logPath) return;
    navigator.clipboard.writeText(logPath).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  const handleOpenFolder = async () => {
    if (!logPath) return;
    try {
      // revealItemInDir opens the folder and selects/highlights the log file
      await revealItemInDir(logPath);
    } catch {
      // Fallback: open the parent directory
      const sepIdx = Math.max(logPath.lastIndexOf("/"), logPath.lastIndexOf("\\"));
      if (sepIdx > 0) {
        const logDir = logPath.substring(0, sepIdx);
        try {
          await openPath(logDir);
        } catch {
          handleCopyPath();
        }
      } else {
        handleCopyPath();
      }
    }
  };

  const isError = startupStage === "error";
  const startupProgress = estimatedStartupProgress(startupStage, startupElapsedMs);

  return (
    <div className="window-wrapper" data-tauri-drag-region>
      <div 
        className="content-container w-[420px] h-[320px] flex items-center justify-center select-none cursor-move group" 
        data-tauri-drag-region
      >
        {/* Close Button */}
        <button
          onClick={() => {
            console.log("[Splash] Manual close clicked");
            getCurrentWebviewWindow().destroy();
          }}
          onMouseDown={(e) => {
            e.stopPropagation();
          }}
          className="
            absolute top-4 right-4 w-7 h-7 rounded-full 
            flex items-center justify-center 
            bg-white/10 hover:bg-red-500/40 
            text-white/60 hover:text-white
            opacity-0 group-hover:opacity-100 
            transition-smooth z-50
            cursor-pointer pointer-events-auto
          "
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" className="w-3.5 h-3.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>

        <div className="text-center animate-fade-in w-full px-6" data-tauri-drag-region>
          <div className="w-24 h-24 mx-auto mb-6 relative" data-tauri-drag-region>
            <div className="absolute inset-0 bg-[#8AB4F8] rounded-[32px] rotate-12 opacity-5 animate-pulse"></div>
            <img 
              src={icon} 
              alt="App Icon" 
              className="w-full h-full object-contain relative z-10"
              data-tauri-drag-region
            />
          </div>
          <h1 className="text-2xl font-bold text-white mb-2 tracking-tight" data-tauri-drag-region>
            Kokoro TTS
          </h1>
          <p
            className="min-h-[0.875rem] mb-2 text-[10px] font-semibold tracking-[0.16em] text-white/25"
            data-tauri-drag-region
          >
            {appVersion ? `v${appVersion}` : ""}
          </p>
          <div 
            key={status}
            className={`
              text-[11px] uppercase tracking-widest font-bold min-h-[1.5rem] animate-text-update
              ${status.includes("Ready") ? "text-emerald-400" : isError ? "text-red-400" : "text-white/40"}
            `}
            data-tauri-drag-region
          >
            {status}{status.includes("Ready") || isError ? "" : dots}
          </div>

          {!isError && (
            <div className="mx-auto mt-1.5 w-44" aria-label="TTS engine startup progress">
              <div className="h-1 overflow-hidden rounded-full bg-white/[0.06]" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={startupProgress}>
                <div
                  className={`h-full rounded-full transition-[width] duration-500 ${startupStage === "ready" ? "bg-emerald-400" : "bg-[#8AB4F8]"}`}
                  style={{ width: `${startupProgress}%` }}
                />
              </div>
              <p className="mt-1.5 min-h-3 text-[9px] leading-3 text-white/25" data-tauri-drag-region>
                {startupStage === "starting" && startupElapsedMs >= 10_000
                  ? `Preparing the offline engine · ${Math.floor(startupElapsedMs / 1_000)}s`
                  : startupStage === "loading-model"
                    ? "The engine is unpacked; loading its local model."
                    : startupStage === "warming-engine"
                      ? "Almost ready."
                      : ""}
              </p>
            </div>
          )}

          {/* Engine Error log info */}
          {isError && logPath && (
            <div className="mt-4 space-y-2 pointer-events-auto">
              <p className="text-[10px] text-white/40 leading-relaxed">
                A log file was saved. Share it to help diagnose the issue:
              </p>
              <div className="flex items-center gap-1.5 bg-white/5 rounded-lg px-2 py-1.5 border border-white/10">
                <span className="flex-1 text-[9px] text-white/50 font-mono truncate text-left" title={logPath}>
                  {logPath}
                </span>
                <button
                  onClick={handleCopyPath}
                  className="shrink-0 text-[9px] font-bold px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-white/60 hover:text-white transition-smooth cursor-pointer"
                >
                  {copied ? "✓" : "Copy"}
                </button>
              </div>
              <button
                onClick={handleOpenFolder}
                className="w-full text-[10px] font-semibold py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-white/50 hover:text-white/80 transition-smooth cursor-pointer"
              >
                Open Log Folder
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
