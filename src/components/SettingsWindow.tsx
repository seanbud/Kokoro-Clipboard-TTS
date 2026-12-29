import { useEffect, useRef, useState, useCallback } from "react";
import { load } from "@tauri-apps/plugin-store";
import { register, unregister, isRegistered } from "@tauri-apps/plugin-global-shortcut";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import {
  eventBelongsToRequest,
  type TtsLifecycleEvent,
} from "../utils/ttsEvents";
import {
  EMPTY_UPDATE_PROGRESS,
  updateDownloadProgress,
  type UpdateDownloadProgress,
} from "../utils/updateProgress";
import { getPlatformDefaultShortcut } from "../utils/shortcuts";
import {
  DEFAULT_AUTO_CAPTURE_SELECTION,
  normalizeAutoCaptureSelection,
} from "../utils/selectionCapture";
import {
  DEFAULT_VOICE_EN,
  DEFAULT_VOICE_PT_BR,
  detectSystemAppLanguage,
  formatVoicePresetOption,
  getTranslations,
  kokoroLangCodeForVoice,
  normalizeAppLanguage,
  VOICE_CATALOG,
  voiceGroupLabel,
  voicePreviewText,
  type AppLanguage,
  type VoicePresetGroup,
} from "../utils/i18n";

const VOICE_GROUPS: readonly VoicePresetGroup[] = ["pt-BR", "en-US", "en-GB"];
const DEFAULT_VOICE = DEFAULT_VOICE_EN;

type VoicePreviewState = "idle" | "preparing" | "playing";
type UpdaterState = "idle" | "checking" | "current" | "available" | "downloading" | "ready" | "error";

async function applyGlobalShortcut(shortcut: string, enabled: boolean) {
  const platformDefault = getPlatformDefaultShortcut();
  if (await isRegistered(platformDefault)) {
    await unregister(platformDefault);
  }
  if (shortcut !== platformDefault && await isRegistered(shortcut)) {
    await unregister(shortcut);
  }

  if (enabled) {
    await register(shortcut, (event) => {
      if (event.state === "Pressed") {
        void emit("shortcut-triggered", {
          source: "global-shortcut",
          captureSelection: true,
        });
      }
    });
  }
}

export default function SettingsWindow() {
  const isMac = navigator.userAgent.includes("Mac");
  const [language, setLanguage] = useState<AppLanguage>(() => detectSystemAppLanguage());
  const [voice, setVoice] = useState(DEFAULT_VOICE);
  const [shortcut, setShortcut] = useState(getPlatformDefaultShortcut());
  const [shortcutEnabled, setShortcutEnabled] = useState(true);
  const [recording, setRecording] = useState(false);
  const [saved, setSaved] = useState(false);
  const [volume, setVolume] = useState(1.0);
  const [skipCodeBlocks, setSkipCodeBlocks] = useState(false);
  const [autoCaptureSelection, setAutoCaptureSelection] = useState(DEFAULT_AUTO_CAPTURE_SELECTION);
  const [voicePreviewState, setVoicePreviewState] = useState<VoicePreviewState>("idle");
  const [voicePreviewError, setVoicePreviewError] = useState("");
  const voicePreviewRequestIdRef = useRef<string | null>(null);
  const [appVersion, setAppVersion] = useState("");
  const [updaterState, setUpdaterState] = useState<UpdaterState>("idle");
  const [availableVersion, setAvailableVersion] = useState("");
  const [updateError, setUpdateError] = useState("");
  const [downloadProgress, setDownloadProgress] = useState<UpdateDownloadProgress>(EMPTY_UPDATE_PROGRESS);
  const availableUpdateRef = useRef<Update | null>(null);
  const updaterBusyRef = useRef(false);
  
  const [devices, setDevices] = useState<{id: number, name: string}[]>([]);
  const [currentDevice, setCurrentDevice] = useState<number>(0);
  const t = getTranslations(language).settings;

  // ── Dragging ──
  const handleDrag = () => {
    getCurrentWebviewWindow().startDragging();
  };

  // Keep the preloaded Settings webview alive so tray actions and long-running
  // update downloads retain their state when the native close button is used.
  useEffect(() => {
    const win = getCurrentWebviewWindow();
    const unlisten = win.onCloseRequested((event) => {
      event.preventDefault();
      void win.hide();
    });
    return () => { unlisten.then((fn) => fn()); };
  }, []);

  // ── Load settings ──
  useEffect(() => {
    (async () => {
      getVersion().then(setAppVersion).catch(() => {});

      // 1. Fetch sidecar audio devices
      try {
        const devRes = await invoke<any>("get_audio_devices");
        if (devRes && devRes.devices) {
          setDevices(devRes.devices);
          setCurrentDevice(devRes.current ?? 0);
        }
      } catch (e) {
        console.error("[Kokoro UI] Failed to get audio devices:", e);
      }

      // 2. Fetch local store settings
      const store = await load("settings.json", { defaults: {}, autoSave: false });
      const savedLangRaw = await store.get<string>("language");
      const resolvedLang = savedLangRaw
        ? normalizeAppLanguage(savedLangRaw)
        : detectSystemAppLanguage();
      setLanguage(resolvedLang);
      void invoke("set_app_language", { language: resolvedLang }).catch(() => {});

      const v = await store.get<string>("voice");
      if (v) {
        setVoice(v);
      } else if (resolvedLang === "pt-BR") {
        setVoice(DEFAULT_VOICE_PT_BR);
      }
      const s = await store.get<string>("shortcut");
      const e = await store.get<boolean>("shortcut-enabled");
      const savedShortcut = s || getPlatformDefaultShortcut();
      const savedShortcutEnabled = e ?? true;
      setShortcut(savedShortcut);
      setShortcutEnabled(savedShortcutEnabled);
      try {
        await applyGlobalShortcut(savedShortcut, savedShortcutEnabled);
      } catch (error) {
        console.error("Failed to restore shortcut:", error);
      }
      const vol = await store.get<number>("volume");
      if (typeof vol === 'number') {
        setVolume(vol);
      }
      const skipCode = await store.get<boolean>("skip-code-blocks");
      if (typeof skipCode === "boolean") setSkipCodeBlocks(skipCode);
      const savedAutoCapture = await store.get<unknown>("auto-capture-selection");
      setAutoCaptureSelection(normalizeAutoCaptureSelection(savedAutoCapture));
    })();
  }, []);

  // ── Immediate language change (from UI or System Tray) ──
  const handleLanguageChange = useCallback(async (nextLang: AppLanguage) => {
    setLanguage(nextLang);
    try {
      const store = await load("settings.json", { defaults: {}, autoSave: false });
      await store.set("language", nextLang);
      await store.save();
      await invoke("set_app_language", { language: nextLang }).catch(() => {});
      await emit("settings-updated", { language: nextLang });
    } catch (error) {
      console.error("Failed to persist language:", error);
    }
  }, []);

  useEffect(() => {
    const unlistenTray = listen<{ language?: string }>("tray-language-selected", (event) => {
      if (event.payload?.language) {
        void handleLanguageChange(normalizeAppLanguage(event.payload.language));
      }
    });
    return () => { unlistenTray.then((fn) => fn()); };
  }, [handleLanguageChange]);

  // ── Voice preview lifecycle ──
  useEffect(() => {
    const unlisten = listen<TtsLifecycleEvent>("tts-event", (event) => {
      const lifecycle = event.payload;
      if (!eventBelongsToRequest(lifecycle, voicePreviewRequestIdRef.current)) return;

      if (lifecycle.event === "playback_started") {
        setVoicePreviewState("playing");
      } else if (
        lifecycle.event === "cancelled"
        || lifecycle.event === "playback_finished"
      ) {
        voicePreviewRequestIdRef.current = null;
        setVoicePreviewState("idle");
      } else if (lifecycle.event === "error") {
        const message = typeof lifecycle.data.message === "string"
          ? lifecycle.data.message
          : t.previewFailed;
        voicePreviewRequestIdRef.current = null;
        setVoicePreviewError(message);
        setVoicePreviewState("idle");
      }
    });

    return () => {
      unlisten.then((fn) => fn());
      const requestId = voicePreviewRequestIdRef.current;
      voicePreviewRequestIdRef.current = null;
      if (requestId) void invoke("stop_tts", { requestId }).catch(() => {});
    };
  }, [t.previewFailed]);

  const handleVoicePreview = useCallback(async () => {
    const activeRequestId = voicePreviewRequestIdRef.current;
    if (activeRequestId) {
      voicePreviewRequestIdRef.current = null;
      setVoicePreviewState("idle");
      await invoke("stop_tts", { requestId: activeRequestId }).catch(() => {});
      return;
    }

    const requestId = crypto.randomUUID();
    voicePreviewRequestIdRef.current = requestId;
    setVoicePreviewError("");
    setVoicePreviewState("preparing");
    const previewText = voicePreviewText(voice, language);
    const langCode = kokoroLangCodeForVoice(voice);

    try {
      await invoke("send_to_tts", {
        text: previewText,
        speed: 1.0,
        voice,
        volume,
        requestId,
        langCode,
        segments: [{
          id: "voice-preview",
          kind: "sentence",
          spokenText: previewText,
          pauseAfterMs: 0,
        }],
      });
    } catch (error) {
      if (voicePreviewRequestIdRef.current !== requestId) return;
      voicePreviewRequestIdRef.current = null;
      setVoicePreviewError(String(error));
      setVoicePreviewState("idle");
    }
  }, [voice, volume, language]);

  // ── Signed application updates ──
  const handleCheckForUpdates = useCallback(async () => {
    if (updaterBusyRef.current) return;
    updaterBusyRef.current = true;
    setUpdaterState("checking");
    setUpdateError("");

    try {
      if (availableUpdateRef.current) {
        await availableUpdateRef.current.close().catch(() => {});
        availableUpdateRef.current = null;
      }
      const update = await check({ timeout: 20_000 });
      if (update) {
        availableUpdateRef.current = update;
        setAvailableVersion(update.version);
        setUpdaterState("available");
      } else {
        setAvailableVersion("");
        setUpdaterState("current");
      }
    } catch (error) {
      setUpdateError(String(error));
      setUpdaterState("error");
    } finally {
      updaterBusyRef.current = false;
    }
  }, []);

  const handleInstallUpdate = useCallback(async () => {
    const update = availableUpdateRef.current;
    if (!update || updaterBusyRef.current) return;
    updaterBusyRef.current = true;
    setUpdaterState("downloading");
    setUpdateError("");
    setDownloadProgress(EMPTY_UPDATE_PROGRESS);

    try {
      await update.downloadAndInstall((event) => {
        setDownloadProgress((current) => updateDownloadProgress(current, event));
      });
      availableUpdateRef.current = null;
      setUpdaterState("ready");
    } catch (error) {
      await update.close().catch(() => {});
      availableUpdateRef.current = null;
      setUpdateError(String(error));
      setUpdaterState("error");
    } finally {
      updaterBusyRef.current = false;
    }
  }, []);

  useEffect(() => {
    const unlisten = listen("check-for-updates", () => {
      void handleCheckForUpdates();
    });
    return () => {
      unlisten.then((fn) => fn());
      availableUpdateRef.current?.close().catch(() => {});
      availableUpdateRef.current = null;
    };
  }, [handleCheckForUpdates]);

  // ── Save settings ──
  const handleSave = useCallback(async () => {
    const store = await load("settings.json", { defaults: {}, autoSave: false });
    await store.set("language", language);
    await store.set("voice", voice);
    await store.set("shortcut", shortcut);
    await store.set("shortcut-enabled", shortcutEnabled);
    await store.set("volume", volume);
    await store.set("skip-code-blocks", skipCodeBlocks);
    await store.set("auto-capture-selection", autoCaptureSelection);
    await store.save();
    await invoke("set_app_language", { language }).catch(() => {});
    await emit("settings-updated", {
      skipCodeBlocks,
      autoCaptureSelection,
      language,
      voice,
    });

    try {
      await applyGlobalShortcut(shortcut, shortcutEnabled);
    } catch (error) {
      console.error("Failed to register shortcut:", error);
    }

    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }, [language, voice, shortcut, shortcutEnabled, volume, skipCodeBlocks, autoCaptureSelection]);

  // ── Key recorder ──
  const handleKeyRecord = useCallback((e: React.KeyboardEvent) => {
    if (!recording) return;
    e.preventDefault();
    const parts: string[] = [];
    if (e.metaKey) parts.push("Command");
    if (e.ctrlKey) parts.push("Control");
    if (e.altKey) parts.push(navigator.userAgent.includes("Mac") ? "Option" : "Alt");
    if (e.shiftKey) parts.push("Shift");
    const key = e.key;
    if (!["Control", "Shift", "Alt", "Meta"].includes(key)) {
      parts.push(key.length === 1 ? key.toUpperCase() : key);
      setShortcut(parts.join("+"));
      setRecording(false);
    }
  }, [recording]);

  // ── Open Logs Folder ──
  const handleOpenLogsFolder = useCallback(async () => {
    try {
      const logPath = await invoke<string>("get_sidecar_log_path");
      if (!logPath) return;
      try {
        await revealItemInDir(logPath);
      } catch {
        const sepIdx = Math.max(logPath.lastIndexOf("/"), logPath.lastIndexOf("\\"));
        if (sepIdx > 0) {
          await openPath(logPath.substring(0, sepIdx)).catch(() => {});
        }
      }
    } catch (e) {
      console.error("[Kokoro UI] Failed to open logs folder:", e);
    }
  }, []);

  return (
    <div className="h-full surface-low text-white flex flex-col">
      {/* Title bar */}
      <div
        className="flex items-center justify-between px-5 py-3 border-b border-white/5 bg-white/5 cursor-move"
        onMouseDown={handleDrag}
      >
        <h1 className="text-xs font-bold uppercase tracking-[0.1em] text-white/60 pointer-events-none">
          {t.title}
        </h1>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-6 animate-fade-in">
        {/* App Language (i18n) */}
        <div className="space-y-2">
          <label className="text-xs font-medium text-white/50 uppercase tracking-wider">
            {t.languageLabel}
          </label>
          <select
            value={language}
            onChange={(e) => void handleLanguageChange(normalizeAppLanguage(e.target.value))}
            aria-label={t.languageLabel}
            className="w-full px-4 py-2.5 rounded-xl bg-[#2D2D2D] border border-white/10 text-sm text-white/90 focus:outline-none focus:border-[#8AB4F8]/50 transition-smooth cursor-pointer"
          >
            <option value="pt-BR" className="bg-[#2D2D2D]">
              {t.languagePtBr}
            </option>
            <option value="en" className="bg-[#2D2D2D]">
              {t.languageEn}
            </option>
          </select>
        </div>

        {/* Voice Preset */}
        <div className="space-y-2">
          <label className="text-xs font-medium text-white/50 uppercase tracking-wider">
            {t.voicePresetLabel}
          </label>
          <div className="flex gap-2">
            <select
              value={voice}
              onChange={(e) => setVoice(e.target.value)}
              className="min-w-0 flex-1 px-4 py-2.5 rounded-xl bg-[#2D2D2D] border border-white/10 text-sm text-white/90 focus:outline-none focus:border-[#8AB4F8]/50 transition-smooth cursor-pointer"
            >
              {VOICE_GROUPS.map((group) => (
                <optgroup
                  key={group}
                  label={voiceGroupLabel(group, language)}
                  className="bg-[#2D2D2D] text-white/70"
                >
                  {VOICE_CATALOG.filter((item) => item.group === group).map((item) => (
                    <option key={item.id} value={item.id} className="bg-[#2D2D2D] text-white">
                      {formatVoicePresetOption(item, language)}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <button
              type="button"
              onClick={handleVoicePreview}
              title={voicePreviewState === "idle" ? t.previewTitleIdle : t.previewTitleStop}
              className={`min-w-24 px-4 py-2.5 rounded-xl text-xs font-semibold border transition-smooth ${voicePreviewState === "idle" ? "bg-white/5 border-white/10 hover:bg-white/10 text-white/60 hover:text-[#8AB4F8]" : "bg-[#1C2B41] border-[#8AB4F8]/30 text-[#AECBFA] hover:bg-[#233752]"}`}
            >
              {voicePreviewState === "preparing"
                ? t.previewPreparing
                : voicePreviewState === "playing"
                  ? t.previewStop
                  : t.previewIdle}
            </button>
          </div>
          <p className={`min-h-4 text-[11px] leading-4 ${voicePreviewError ? "text-red-300/80" : "text-white/30"}`} aria-live="polite">
            {voicePreviewError || (voicePreviewState === "idle" ? t.previewHintIdle : t.previewHintPlaying)}
          </p>
        </div>

        {/* Audio Output Device */}
        <div className="space-y-2">
          <label className="text-xs font-medium text-white/50 uppercase tracking-wider">
            {t.audioOutputLabel}
          </label>
          <div className="flex gap-2">
            <select
              value={currentDevice}
              onChange={async (e) => {
                const id = parseInt(e.target.value);
                setCurrentDevice(id);
                await invoke("set_audio_device", { id }).catch(console.error);
              }}
              className="flex-1 px-4 py-2.5 rounded-xl bg-[#2D2D2D] border border-white/10 text-sm text-white/90 focus:outline-none focus:border-[#8AB4F8]/50 transition-smooth cursor-pointer"
            >
              {devices.length === 0 && <option value={0}>{t.defaultSystemDevice}</option>}
              {devices.map((d) => (
                <option key={d.id} value={d.id} className="bg-[#2D2D2D]">
                  {d.name.substring(0, 40) + (d.name.length > 40 ? "..." : "")}
                </option>
              ))}
            </select>
            <button
              onClick={() => invoke("test_audio", { volume })}
              title={t.testAudioTitle}
              className="px-5 py-2.5 rounded-xl text-xs font-semibold bg-white/5 border border-white/10 hover:bg-white/10 transition-smooth text-white/60 hover:text-[#8AB4F8]"
            >
              {t.testAudioButton}
            </button>
          </div>
        </div>

        {/* Volume Control */}
        <div className="space-y-3">
          <div className="flex justify-between items-center">
            <label className="text-xs font-medium text-white/50 uppercase tracking-wider">
              {t.volumeLabel}
            </label>
            <span className="text-[11px] font-bold text-[#8AB4F8] tabular-nums">
              {Math.round(volume * 100)}%
            </span>
          </div>
          <input
            type="range"
            min="0"
            max="1.5"
            step="0.05"
            value={volume}
            onChange={(e) => setVolume(parseFloat(e.target.value))}
            className="w-full h-1.5 rounded-lg appearance-none cursor-pointer bg-[#2D2D2D] accent-[#8AB4F8] hover:accent-[#AECBFA] transition-smooth"
          />
        </div>

        {/* Code behavior */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="text-sm text-white/70">{t.skipCodeBlocksTitle}</div>
            <p className="mt-1 text-[11px] leading-relaxed text-white/35">
              {t.skipCodeBlocksDescription}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={skipCodeBlocks}
            aria-label={t.skipCodeBlocksTitle}
            onClick={() => setSkipCodeBlocks(!skipCodeBlocks)}
            className={`mt-0.5 w-10 h-5 shrink-0 rounded-full transition-smooth relative ${skipCodeBlocks ? "bg-[#8AB4F8]" : "bg-white/10"}`}
          >
            <span
              className={`absolute top-0.5 w-4 h-4 rounded-full shadow-sm transition-smooth ${skipCodeBlocks ? "left-5.5 bg-[#202124]" : "left-0.5 bg-white/40"}`}
            />
          </button>
        </div>

        {/* Auto-capture selected text (Windows opt-in) */}
        {!isMac && (
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="text-sm text-white/70">{t.autoCaptureTitle}</div>
              <p className="mt-1 text-[11px] leading-relaxed text-white/35">
                {t.autoCaptureDescription}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoCaptureSelection}
              aria-label={t.autoCaptureTitle}
              onClick={() => setAutoCaptureSelection(!autoCaptureSelection)}
              className={`mt-0.5 w-10 h-5 shrink-0 rounded-full transition-smooth relative ${autoCaptureSelection ? "bg-[#8AB4F8]" : "bg-white/10"}`}
            >
              <span
                className={`absolute top-0.5 w-4 h-4 rounded-full shadow-sm transition-smooth ${autoCaptureSelection ? "left-5.5 bg-[#202124]" : "left-0.5 bg-white/40"}`}
              />
            </button>
          </div>
        )}

        {/* Global Shortcut */}
        <div className="space-y-2">
          <label className="text-xs font-medium text-white/50 uppercase tracking-wider">
            {t.globalShortcutLabel}
          </label>
          <div className="flex gap-2">
            <div
              tabIndex={0}
              onClick={() => setRecording(true)}
              onKeyDown={handleKeyRecord}
              onBlur={() => setRecording(false)}
              className={`flex-1 px-4 py-2.5 rounded-xl text-sm font-medium border transition-smooth cursor-pointer ${recording ? "border-[#8AB4F8] bg-[#1C2B41] text-[#D3E3FD]" : "border-white/10 bg-[#2D2D2D] text-white/90"}`}
            >
              {recording ? t.pressKeys : shortcut}
            </div>
            <button
              onClick={() => {
                setShortcut(getPlatformDefaultShortcut());
                setRecording(false);
              }}
              className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-white/5 border border-white/10 hover:bg-white/10 transition-smooth text-white/60 hover:text-white/90"
            >
              {t.resetButton}
            </button>
          </div>
        </div>

        {/* Enable / Disable */}
        <div className="flex items-center justify-between">
          <span className="text-sm text-white/70">{t.enableShortcutLabel}</span>
          <button
            onClick={() => setShortcutEnabled(!shortcutEnabled)}
            className={`w-10 h-5 rounded-full transition-smooth relative ${shortcutEnabled ? "bg-[#8AB4F8]" : "bg-white/10"}`}
          >
            <span
              className={`absolute top-0.5 w-4 h-4 rounded-full shadow-sm transition-smooth ${shortcutEnabled ? "left-5.5 bg-[#202124]" : "left-0.5 bg-white/40"}`}
            />
          </button>
        </div>

        {/* Application updates */}
        <div className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.025] p-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="text-sm text-white/70">{t.updatesTitle}</div>
              <p className="mt-1 text-[11px] leading-relaxed text-white/35" aria-live="polite">
                {updaterState === "checking" && t.updatesChecking}
                {updaterState === "current" && t.updatesCurrent(appVersion)}
                {updaterState === "available" && t.updatesAvailable(availableVersion)}
                {updaterState === "downloading" && t.updatesDownloading(availableVersion, downloadProgress.percent)}
                {updaterState === "ready" && t.updatesReady(availableVersion)}
                {updaterState === "error" && (updateError || t.updatesErrorDefault)}
                {updaterState === "idle" && t.updatesIdle(appVersion)}
              </p>
            </div>
            <button
              type="button"
              disabled={updaterState === "checking" || updaterState === "downloading"}
              onClick={() => {
                if (updaterState === "available") void handleInstallUpdate();
                else if (updaterState === "ready") void relaunch();
                else void handleCheckForUpdates();
              }}
              className="shrink-0 min-w-24 px-4 py-2 rounded-xl text-xs font-semibold bg-white/5 border border-white/10 hover:bg-white/10 disabled:opacity-40 disabled:cursor-wait transition-smooth text-white/60 hover:text-[#8AB4F8]"
            >
              {updaterState === "checking"
                ? t.updatesBtnChecking
                : updaterState === "available"
                  ? t.updatesBtnInstall
                  : updaterState === "downloading"
                    ? t.updatesBtnInstalling
                    : updaterState === "ready"
                      ? t.updatesBtnRestart
                      : updaterState === "error"
                        ? t.updatesBtnRetry
                        : t.updatesBtnCheck}
            </button>
          </div>
          {updaterState === "downloading" && (
            <div className="h-1.5 overflow-hidden rounded-full bg-white/5" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={downloadProgress.percent ?? undefined}>
              <div
                className={`h-full rounded-full bg-[#8AB4F8] transition-[width] duration-300 ${downloadProgress.percent === null ? "w-1/3 animate-pulse" : ""}`}
                style={downloadProgress.percent === null ? undefined : { width: `${downloadProgress.percent}%` }}
              />
            </div>
          )}
        </div>

        {/* Save */}
        <button
          onClick={handleSave}
          className={`w-full py-3.5 rounded-full font-bold text-sm tracking-wide transition-smooth shadow-lg ${saved ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/30" : "bg-[#8AB4F8] hover:bg-[#AECBFA] text-[#202124] active:scale-[0.98]"}`}
        >
          {saved ? t.saved : t.saveChanges}
        </button>

        {/* Open Logs Folder */}
        <button
          onClick={handleOpenLogsFolder}
          className="w-full py-2.5 rounded-full text-xs font-semibold tracking-wide transition-smooth bg-white/5 border border-white/10 hover:bg-white/10 text-white/40 hover:text-white/70"
        >
          {t.openLogsFolder}
        </button>
      </div>
    </div>
  );
}
