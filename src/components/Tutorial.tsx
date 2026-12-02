import { useEffect, useState } from "react";
import { load } from "@tauri-apps/plugin-store";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { error } from "@tauri-apps/plugin-log";
import {
  detectSystemAppLanguage,
  getTranslations,
  normalizeAppLanguage,
  type AppLanguage,
} from "../utils/i18n";

export default function Tutorial() {
  const [language, setLanguage] = useState<AppLanguage>(() => detectSystemAppLanguage());
  const t = getTranslations(language).tutorial;

  useEffect(() => {
    (async () => {
      try {
        const store = await load("settings.json", { defaults: {}, autoSave: false });
        const savedLang = await store.get<string>("language");
        if (savedLang) {
          setLanguage(normalizeAppLanguage(savedLang));
        }
      } catch {
        // Keep fallback language if store is unavailable.
      }
    })();

    const unlistenSettings = listen<{ language?: string }>("settings-updated", (event) => {
      if (event.payload?.language) {
        setLanguage(normalizeAppLanguage(event.payload.language));
      }
    });
    const unlistenTrayLang = listen<{ language?: string }>("tray-language-selected", (event) => {
      if (event.payload?.language) {
        setLanguage(normalizeAppLanguage(event.payload.language));
      }
    });
    return () => {
      unlistenSettings.then((fn) => fn());
      unlistenTrayLang.then((fn) => fn());
    };
  }, []);

  const handleDismiss = async () => {
    try {
      const store = await load("settings.json", { defaults: {}, autoSave: false });
      await store.set("first-run-done", true);
      await store.save();
      const win = getCurrentWebviewWindow();
      await win.hide();
    } catch (err) {
      error(`[Kokoro UI] Dismiss failed: ${err}`);
    }
  };

  const isMac = navigator.userAgent.includes("Mac");
  const shortcutKey = isMac ? "Control + Option + R" : "Win + Shift + Q";

  return (
    <div className="window-wrapper" data-tauri-drag-region>
      <div 
        className="content-container w-[520px] h-[580px] flex items-center justify-center cursor-default bg-[#1A1A1A] !overflow-visible" 
        data-tauri-drag-region 
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Overlapping Icon */}
        <div className="absolute -top-10 left-1/2 -translate-x-1/2 z-50" data-tauri-drag-region>
          <div className="w-24 h-24 rounded-[32px] bg-[#1C2B41] flex items-center justify-center shadow-2xl relative" data-tauri-drag-region>
            <span className="text-7xl select-none" data-tauri-drag-region>🎙️</span>
          </div>
        </div>

        <div className="w-full px-12 py-12 mt-8" data-tauri-drag-region>
          {/* Title */}
          <h1 className="text-3xl font-bold text-white text-center mb-2 tracking-tight" data-tauri-drag-region>
            {t.welcomeTitle}
          </h1>
          <p className="text-base text-white/40 text-center mb-12" data-tauri-drag-region>
            {t.welcomeSubtitle}
          </p>

          {/* Steps */}
          <div className="space-y-8 mb-12" data-tauri-drag-region>
            <div className="flex items-start gap-6">
              <div className="w-10 h-10 rounded-full bg-[#8AB4F8]/10 flex items-center justify-center flex-shrink-0 mt-0.5 shadow-sm">
                <span className="text-sm font-bold text-[#8AB4F8]">1</span>
              </div>
              <div>
                <p className="text-[19px] text-white/90 font-semibold tracking-tight">{t.step1Title}</p>
                <p className="text-[15px] text-white/30 mt-1 leading-relaxed">
                  {t.step1Description(isMac)}
                </p>
              </div>
            </div>

            <div className="flex items-start gap-6">
              <div className="w-10 h-10 rounded-full bg-[#8AB4F8]/10 flex items-center justify-center flex-shrink-0 mt-0.5 shadow-sm">
                <span className="text-sm font-bold text-[#8AB4F8]">2</span>
              </div>
              <div>
                <p className="text-[19px] text-white/90 font-semibold tracking-tight">{t.step2Title(isMac)}</p>
                <p className="text-[15px] text-white/30 mt-1 leading-relaxed">
                  {t.step2BeforeKey(isMac)}{" "}
                  <kbd className="px-2.5 py-0.5 rounded-lg bg-white/5 text-white/50 font-mono text-xs border border-white/5 ml-1">
                    {shortcutKey}
                  </kbd>
                  {" "}{t.step2AfterKey}
                </p>
              </div>
            </div>

            <div className="flex items-start gap-6">
              <div className="w-10 h-10 rounded-full bg-[#8AB4F8]/10 flex items-center justify-center flex-shrink-0 mt-0.5 shadow-sm">
                <span className="text-sm font-bold text-[#8AB4F8]">3</span>
              </div>
              <div>
                <p className="text-[19px] text-white/90 font-semibold tracking-tight">{t.step3Title}</p>
                <p className="text-[15px] text-white/30 mt-1 leading-relaxed">
                  {t.step3Description}
                </p>
              </div>
            </div>
          </div>

          {/* Dismiss */}
          <button
            onClick={handleDismiss}
            className="
              w-full py-5 rounded-full font-bold text-lg
              bg-[#8AB4F8] hover:bg-[#AECBFA]
              text-[#202124] shadow-xl
              active:scale-[0.98] transition-smooth
            "
          >
            {t.dismissButton}
          </button>
        </div>
      </div>
    </div>
  );
}
