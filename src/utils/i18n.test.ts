import { describe, expect, it } from "vitest";
import {
  detectSystemAppLanguage,
  formatVoicePresetOption,
  getTranslations,
  isPortugueseVoice,
  kokoroLangCodeForVoice,
  normalizeAppLanguage,
  VOICE_CATALOG,
  VOICE_PRESETS,
  voiceGroupLabel,
  voicePreviewText,
} from "./i18n";

describe("i18n and Brazilian Portuguese voice catalog", () => {
  it("includes Brazilian Portuguese voices pf_dora, pm_alex, and pm_santa", () => {
    expect(VOICE_PRESETS).toContain("pf_dora");
    expect(VOICE_PRESETS).toContain("pm_alex");
    expect(VOICE_PRESETS).toContain("pm_santa");

    const ptVoices = VOICE_CATALOG.filter((v) => v.group === "pt-BR");
    expect(ptVoices.map((v) => v.id)).toEqual(["pf_dora", "pm_alex", "pm_santa"]);
    for (const voice of ptVoices) {
      expect(voice.langCode).toBe("p");
      expect(isPortugueseVoice(voice.id)).toBe(true);
    }
  });

  it("resolves Kokoro lang_code from voice IDs across PT-BR, US English, and UK English", () => {
    expect(kokoroLangCodeForVoice("pf_dora")).toBe("p");
    expect(kokoroLangCodeForVoice("pm_alex")).toBe("p");
    expect(kokoroLangCodeForVoice("pm_santa")).toBe("p");
    expect(kokoroLangCodeForVoice("am_fenrir")).toBe("a");
    expect(kokoroLangCodeForVoice("af_heart")).toBe("a");
    expect(kokoroLangCodeForVoice("bf_alice")).toBe("b");
    expect(kokoroLangCodeForVoice("bm_george")).toBe("b");
  });

  it("normalizes and detects app language between English and Brazilian Portuguese", () => {
    expect(normalizeAppLanguage("pt-BR")).toBe("pt-BR");
    expect(normalizeAppLanguage("pt_br")).toBe("pt-BR");
    expect(normalizeAppLanguage("pt")).toBe("pt-BR");
    expect(normalizeAppLanguage("en-US")).toBe("en");
    expect(normalizeAppLanguage("en")).toBe("en");
    expect(normalizeAppLanguage(undefined)).toBe("en");

    expect(detectSystemAppLanguage("pt-BR")).toBe("pt-BR");
    expect(detectSystemAppLanguage("en-US")).toBe("en");
  });

  it("uses Portuguese preview text for PT-BR voices and English preview text for EN voices", () => {
    expect(voicePreviewText("pf_dora", "pt-BR")).toContain("Olá");
    expect(voicePreviewText("pm_alex", "en")).toContain("Olá");
    expect(voicePreviewText("am_fenrir", "pt-BR")).toContain("Okay, this is how");
  });

  it("formats voice options and group labels in both languages", () => {
    const dora = VOICE_CATALOG.find((v) => v.id === "pf_dora")!;
    expect(formatVoicePresetOption(dora, "pt-BR")).toBe("Dora (Feminina · pf_dora)");
    expect(formatVoicePresetOption(dora, "en")).toBe("Dora (Female · pf_dora)");

    expect(voiceGroupLabel("pt-BR", "pt-BR")).toBe("Português (Brasil)");
    expect(voiceGroupLabel("pt-BR", "en")).toBe("Portuguese (Brazil)");
  });

  it("provides complete UI translations for both English and Brazilian Portuguese", () => {
    const en = getTranslations("en");
    const pt = getTranslations("pt-BR");

    expect(en.settings.title).toBe("Settings");
    expect(pt.settings.title).toBe("Configurações");
    expect(en.reader.status.Speaking).toBe("Speaking");
    expect(pt.reader.status.Speaking).toBe("Falando");
    expect(pt.tutorial.welcomeTitle).toBe("Bem-vindo ao Kokoro TTS");
    expect(pt.splash.ready).toBe("Pronto!");
  });

  it("includes opt-in auto-capture warning copy and clipboard-first tutorial strings in EN and PT-BR", () => {
    const en = getTranslations("en");
    const pt = getTranslations("pt-BR");

    expect(en.settings.autoCaptureTitle).toBe("Auto-Capture Selected Text (Windows)");
    expect(en.settings.autoCaptureDescription).toContain("Off by default");
    expect(en.settings.autoCaptureDescription).toContain("Ctrl+C");
    expect(en.settings.autoCaptureDescription).toContain("terminal");
    expect(en.settings.autoCaptureDescription).toContain("elevated windows");

    expect(pt.settings.autoCaptureTitle).toBe("Capturar Seleção Automaticamente (Windows)");
    expect(pt.settings.autoCaptureDescription).toContain("Desativado por padrão");
    expect(pt.settings.autoCaptureDescription).toContain("Ctrl+C");
    expect(pt.settings.autoCaptureDescription).toContain("terminais");
    expect(pt.settings.autoCaptureDescription).toContain("janelas elevadas");

    expect(en.tutorial.step2Title).toBe("Copy & press shortcut");
    expect(en.tutorial.step2BeforeKey).toBe("Copy text to clipboard, then press");
    expect(en.tutorial.step2AfterKey(true)).toBe("or choose Read Clipboard from the menu bar.");
    expect(en.tutorial.step2AfterKey(false)).toContain("tray menu");
    expect(en.tutorial.step2AfterKey(false)).toContain("Auto-Capture Selected Text");

    expect(pt.tutorial.step2Title).toBe("Copie e pressione o atalho");
    expect(pt.tutorial.step2BeforeKey).toBe("Copie um texto e pressione");
    expect(pt.tutorial.step2AfterKey(true)).toBe("ou escolha Ler Área de Transferência na barra de menus.");
    expect(pt.tutorial.step2AfterKey(false)).toContain("menu da bandeja");
    expect(pt.tutorial.step2AfterKey(false)).toContain("Capturar Seleção Automaticamente");
  });
});
