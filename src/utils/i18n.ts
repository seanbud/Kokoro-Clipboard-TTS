import type { TtsStatus } from "./ttsEvents";

export type AppLanguage = "en" | "pt-BR";
export type KokoroLangCode = "a" | "b" | "p";

export type VoicePresetGroup = "pt-BR" | "en-US" | "en-GB";

export type VoicePreset = {
  id: string;
  name: string;
  gender: "female" | "male";
  group: VoicePresetGroup;
  langCode: KokoroLangCode;
};

export const VOICE_CATALOG: readonly VoicePreset[] = [
  // Brazilian Portuguese (lang_code = 'p')
  { id: "pf_dora", name: "Dora", gender: "female", group: "pt-BR", langCode: "p" },
  { id: "pm_alex", name: "Alex", gender: "male", group: "pt-BR", langCode: "p" },
  { id: "pm_santa", name: "Santa", gender: "male", group: "pt-BR", langCode: "p" },

  // American English (lang_code = 'a')
  { id: "af_alloy", name: "Alloy", gender: "female", group: "en-US", langCode: "a" },
  { id: "af_aoede", name: "Aoede", gender: "female", group: "en-US", langCode: "a" },
  { id: "af_bella", name: "Bella", gender: "female", group: "en-US", langCode: "a" },
  { id: "af_heart", name: "Heart", gender: "female", group: "en-US", langCode: "a" },
  { id: "af_jessica", name: "Jessica", gender: "female", group: "en-US", langCode: "a" },
  { id: "af_kore", name: "Kore", gender: "female", group: "en-US", langCode: "a" },
  { id: "af_nicole", name: "Nicole", gender: "female", group: "en-US", langCode: "a" },
  { id: "af_nova", name: "Nova", gender: "female", group: "en-US", langCode: "a" },
  { id: "af_river", name: "River", gender: "female", group: "en-US", langCode: "a" },
  { id: "af_sarah", name: "Sarah", gender: "female", group: "en-US", langCode: "a" },
  { id: "af_sky", name: "Sky", gender: "female", group: "en-US", langCode: "a" },
  { id: "am_adam", name: "Adam", gender: "male", group: "en-US", langCode: "a" },
  { id: "am_echo", name: "Echo", gender: "male", group: "en-US", langCode: "a" },
  { id: "am_eric", name: "Eric", gender: "male", group: "en-US", langCode: "a" },
  { id: "am_fenrir", name: "Fenrir", gender: "male", group: "en-US", langCode: "a" },
  { id: "am_liam", name: "Liam", gender: "male", group: "en-US", langCode: "a" },
  { id: "am_michael", name: "Michael", gender: "male", group: "en-US", langCode: "a" },
  { id: "am_onyx", name: "Onyx", gender: "male", group: "en-US", langCode: "a" },
  { id: "am_puck", name: "Puck", gender: "male", group: "en-US", langCode: "a" },
  { id: "am_santa", name: "Santa", gender: "male", group: "en-US", langCode: "a" },

  // British English (lang_code = 'b')
  { id: "bf_alice", name: "Alice", gender: "female", group: "en-GB", langCode: "b" },
  { id: "bf_emma", name: "Emma", gender: "female", group: "en-GB", langCode: "b" },
  { id: "bf_isabella", name: "Isabella", gender: "female", group: "en-GB", langCode: "b" },
  { id: "bf_lily", name: "Lily", gender: "female", group: "en-GB", langCode: "b" },
  { id: "bm_daniel", name: "Daniel", gender: "male", group: "en-GB", langCode: "b" },
  { id: "bm_fable", name: "Fable", gender: "male", group: "en-GB", langCode: "b" },
  { id: "bm_george", name: "George", gender: "male", group: "en-GB", langCode: "b" },
  { id: "bm_lewis", name: "Lewis", gender: "male", group: "en-GB", langCode: "b" },
] as const;

export const VOICE_PRESETS = VOICE_CATALOG.map((voice) => voice.id);

export const DEFAULT_VOICE_EN = "am_fenrir";
export const DEFAULT_VOICE_PT_BR = "pf_dora";

export function normalizeAppLanguage(value: unknown): AppLanguage {
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "pt-br" || normalized === "pt_br" || normalized === "pt") {
      return "pt-BR";
    }
    if (normalized === "en" || normalized.startsWith("en-")) {
      return "en";
    }
  }
  return "en";
}

export function detectSystemAppLanguage(navigatorLocale?: string): AppLanguage {
  const candidate = navigatorLocale
    ?? (typeof navigator !== "undefined" ? navigator.language : "en");
  return normalizeAppLanguage(candidate);
}

export function kokoroLangCodeForVoice(voiceId: string): KokoroLangCode {
  const normalized = voiceId.trim().toLowerCase();
  const match = VOICE_CATALOG.find((item) => item.id === normalized);
  if (match) return match.langCode;
  if (normalized.startsWith("pf_") || normalized.startsWith("pm_")) return "p";
  if (normalized.startsWith("bf_") || normalized.startsWith("bm_")) return "b";
  return "a";
}

export function isPortugueseVoice(voiceId: string): boolean {
  return kokoroLangCodeForVoice(voiceId) === "p";
}

export function voicePreviewText(voiceId: string, appLanguage: AppLanguage = "en"): string {
  if (isPortugueseVoice(voiceId) || appLanguage === "pt-BR" && isPortugueseVoice(voiceId)) {
    return "Olá, é assim que a minha voz vai soar ao ler para você.";
  }
  return "Okay, this is how I'll sound while reading for you.";
}

export function formatVoicePresetOption(voice: VoicePreset, language: AppLanguage): string {
  const genderLabel = language === "pt-BR"
    ? (voice.gender === "female" ? "Feminina" : "Masculina")
    : (voice.gender === "female" ? "Female" : "Male");
  return `${voice.name} (${genderLabel} · ${voice.id})`;
}

export function voiceGroupLabel(group: VoicePresetGroup, language: AppLanguage): string {
  if (language === "pt-BR") {
    switch (group) {
      case "pt-BR":
        return "Português (Brasil)";
      case "en-US":
        return "Inglês (EUA)";
      case "en-GB":
        return "Inglês (Reino Unido)";
    }
  }
  switch (group) {
    case "pt-BR":
      return "Portuguese (Brazil)";
    case "en-US":
      return "English (US)";
    case "en-GB":
      return "English (UK)";
  }
}

export const UI_STRINGS = {
  en: {
    settings: {
      title: "Settings",
      languageLabel: "App Language",
      languageEn: "English",
      languagePtBr: "Português (Brasil)",
      voicePresetLabel: "Voice Preset",
      previewIdle: "Preview",
      previewPreparing: "Preparing…",
      previewStop: "Stop",
      previewTitleIdle: "Hear this voice",
      previewTitleStop: "Stop voice preview",
      previewHintIdle: "Uses the selected voice and volume before saving.",
      previewHintPlaying: "Preview replaces any speech already playing.",
      previewFailed: "Voice preview failed",
      audioOutputLabel: "Audio Output",
      defaultSystemDevice: "Default System Device",
      testAudioButton: "Test",
      testAudioTitle: "Play a test beep",
      volumeLabel: "Volume",
      skipCodeBlocksTitle: "Skip Code Blocks",
      skipCodeBlocksDescription:
        "Always announces the block. When enabled, says “Code block skipped” instead of reading it.",
      autoCaptureTitle: "Auto-Capture Selected Text (Windows)",
      autoCaptureDescription:
        "Off by default. When enabled, pressing the global shortcut sends Ctrl+C to the active app before reading. This overwrites the clipboard, can interrupt running terminal commands, and may not work in every app (such as elevated windows).",
      globalShortcutLabel: "Global Shortcut",
      pressKeys: "Press keys...",
      resetButton: "Reset",
      enableShortcutLabel: "Enable Shortcut",
      updatesTitle: "Application Updates",
      updatesChecking: "Checking GitHub Releases…",
      updatesCurrent: (version: string) =>
        `You're up to date${version ? ` on v${version}` : ""}.`,
      updatesAvailable: (version: string) =>
        `Version ${version} is ready to download.`,
      updatesDownloading: (version: string, percent: number | null) =>
        percent !== null
          ? `Downloading version ${version} — ${percent}%`
          : `Downloading version ${version}…`,
      updatesReady: (version: string) =>
        `Version ${version} is installed. Restart to finish.`,
      updatesErrorDefault: "The update check failed. Please try again.",
      updatesIdle: (version: string) =>
        `Installed version${version ? `: v${version}` : ""}.`,
      updatesBtnChecking: "Checking…",
      updatesBtnInstall: "Install",
      updatesBtnInstalling: "Installing…",
      updatesBtnRestart: "Restart",
      updatesBtnRetry: "Retry",
      updatesBtnCheck: "Check",
      saveChanges: "Save Changes",
      saved: "✓ Saved",
      openLogsFolder: "Open Logs Folder",
    },
    reader: {
      clipboardCopied: "clipboard copied",
      pauseTitle: "Pause",
      readAloudTitle: "Read Aloud",
      stopTitle: "Stop & Reset",
      replayTitle: (shortcut: string) => `Replay current sentence (${shortcut})`,
      speedTitle: (speed: number) => `Speed: ${speed}x (Scroll or click)`,
      closeTitle: "Close",
      estimating: "estimating",
      almostReady: "almost ready",
      status: {
        Idle: "Idle",
        Generating: "Generating",
        Speaking: "Speaking",
        Paused: "Paused",
        "TTS Error": "TTS Error",
      } satisfies Record<TtsStatus, string>,
    },
    splash: {
      initializing: "Initializing...",
      ready: "Ready!",
      startingEngine: "Starting TTS Engine",
      loadingModel: "Loading Speech Model",
      warmingVoice: "Warming Up Voice",
      engineError: "Engine Error",
      preparingOfflineEngine: (seconds: number) =>
        `Preparing the offline engine · ${seconds}s`,
      unpackedLoadingModel: "The engine is unpacked; loading its local model.",
      almostReady: "Almost ready.",
      logSavedHint: "A log file was saved. Share it to help diagnose the issue:",
      copyButton: "Copy",
      openLogFolderButton: "Open Log Folder",
      progressAriaLabel: "TTS engine startup progress",
    },
    tutorial: {
      welcomeTitle: "Welcome to Kokoro TTS",
      welcomeSubtitle: "The fast, 100% local clipboard reader.",
      step1Title: "Find the tray icon",
      step1Description: (isMac: boolean) =>
        `Kokoro lives in your ${isMac ? "menu bar" : "system tray"} at the ${isMac ? "top" : "bottom"}-right.`,
      step2Title: "Copy & press shortcut",
      step2BeforeKey: "Copy text to clipboard, then press",
      step2AfterKey: (isMac: boolean) =>
        isMac
          ? "or choose Read Clipboard from the menu bar."
          : "or choose Read Clipboard from the tray menu. (Optional: enable Auto-Capture Selected Text in Settings on Windows.)",
      step3Title: "Control playback",
      step3Description:
        "A small pill widget will appear near your cursor. Use it to play/stop or change speed.",
      dismissButton: "Sounds good!",
    },
  },
  "pt-BR": {
    settings: {
      title: "Configurações",
      languageLabel: "Idioma do Aplicativo",
      languageEn: "English (Inglês)",
      languagePtBr: "Português (Brasil)",
      voicePresetLabel: "Voz (Preset)",
      previewIdle: "Ouvir",
      previewPreparing: "Preparando…",
      previewStop: "Parar",
      previewTitleIdle: "Ouvir esta voz",
      previewTitleStop: "Parar prévia de voz",
      previewHintIdle: "Usa a voz e o volume selecionados antes de salvar.",
      previewHintPlaying: "A prévia substitui qualquer leitura em andamento.",
      previewFailed: "Falha na prévia de voz",
      audioOutputLabel: "Saída de Áudio",
      defaultSystemDevice: "Dispositivo Padrão do Sistema",
      testAudioButton: "Testar",
      testAudioTitle: "Tocar um bipe de teste",
      volumeLabel: "Volume",
      skipCodeBlocksTitle: "Pular Blocos de Código",
      skipCodeBlocksDescription:
        "Sempre anuncia o bloco. Quando ativado, diz “Bloco de código pulado” em vez de ler o código.",
      autoCaptureTitle: "Capturar Seleção Automaticamente (Windows)",
      autoCaptureDescription:
        "Desativado por padrão. Quando ativado, o atalho global envia Ctrl+C para a janela ativa antes de ler. Isso altera a área de transferência, pode interromper comandos em terminais e pode não funcionar em todos os aplicativos (como janelas elevadas).",
      globalShortcutLabel: "Atalho Global",
      pressKeys: "Pressione as teclas...",
      resetButton: "Redefinir",
      enableShortcutLabel: "Ativar Atalho",
      updatesTitle: "Atualizações do Aplicativo",
      updatesChecking: "Verificando GitHub Releases…",
      updatesCurrent: (version: string) =>
        `Aplicativo atualizado${version ? ` na v${version}` : ""}.`,
      updatesAvailable: (version: string) =>
        `A versão ${version} está pronta para baixar.`,
      updatesDownloading: (version: string, percent: number | null) =>
        percent !== null
          ? `Baixando versão ${version} — ${percent}%`
          : `Baixando versão ${version}…`,
      updatesReady: (version: string) =>
        `A versão ${version} foi instalada. Reinicie para concluir.`,
      updatesErrorDefault: "A verificação de atualização falhou. Tente novamente.",
      updatesIdle: (version: string) =>
        `Versão instalada${version ? `: v${version}` : ""}.`,
      updatesBtnChecking: "Verificando…",
      updatesBtnInstall: "Instalar",
      updatesBtnInstalling: "Instalando…",
      updatesBtnRestart: "Reiniciar",
      updatesBtnRetry: "Tentar novamente",
      updatesBtnCheck: "Verificar",
      saveChanges: "Salvar Alterações",
      saved: "✓ Salvo",
      openLogsFolder: "Abrir Pasta de Logs",
    },
    reader: {
      clipboardCopied: "texto copiado",
      pauseTitle: "Pausar",
      readAloudTitle: "Ler em Voz Alta",
      stopTitle: "Parar e Reiniciar",
      replayTitle: (shortcut: string) => `Repetir frase atual (${shortcut})`,
      speedTitle: (speed: number) => `Velocidade: ${speed}x (Role ou clique)`,
      closeTitle: "Fechar",
      estimating: "estimando",
      almostReady: "quase pronto",
      status: {
        Idle: "Pronto",
        Generating: "Gerando",
        Speaking: "Falando",
        Paused: "Pausado",
        "TTS Error": "Erro TTS",
      } satisfies Record<TtsStatus, string>,
    },
    splash: {
      initializing: "Inicializando...",
      ready: "Pronto!",
      startingEngine: "Iniciando Motor TTS",
      loadingModel: "Carregando Modelo de Voz",
      warmingVoice: "Aquecendo Voz",
      engineError: "Erro no Motor",
      preparingOfflineEngine: (seconds: number) =>
        `Preparando o motor offline · ${seconds}s`,
      unpackedLoadingModel: "Motor descompactado; carregando modelo local.",
      almostReady: "Quase pronto.",
      logSavedHint: "Um arquivo de log foi salvo. Compartilhe-o para ajudar no diagnóstico:",
      copyButton: "Copiar",
      openLogFolderButton: "Abrir Pasta de Logs",
      progressAriaLabel: "Progresso de inicialização do motor TTS",
    },
    tutorial: {
      welcomeTitle: "Bem-vindo ao Kokoro TTS",
      welcomeSubtitle: "O leitor de área de transferência rápido e 100% local.",
      step1Title: "Encontre o ícone na bandeja",
      step1Description: (isMac: boolean) =>
        `O Kokoro fica na sua ${isMac ? "barra de menus no canto superior direito" : "bandeja do sistema no canto inferior direito"}.`,
      step2Title: "Copie e pressione o atalho",
      step2BeforeKey: "Copie um texto e pressione",
      step2AfterKey: (isMac: boolean) =>
        isMac
          ? "ou escolha Ler Área de Transferência na barra de menus."
          : "ou escolha Ler Área de Transferência no menu da bandeja. (Opcional: ative Capturar Seleção Automaticamente nas Configurações no Windows.)",
      step3Title: "Controle a reprodução",
      step3Description:
        "Uma pequena cápsula flutuante aparecerá perto do cursor. Use-a para pausar, parar ou mudar a velocidade.",
      dismissButton: "Vamos começar!",
    },
  },
} as const;

export function getTranslations(language: AppLanguage) {
  return UI_STRINGS[language] ?? UI_STRINGS.en;
}
