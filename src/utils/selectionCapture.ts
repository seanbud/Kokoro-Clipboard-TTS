export type ShortcutTriggerSource = "global-shortcut" | "tray";

export type ShortcutTriggerPayload = {
  source?: ShortcutTriggerSource;
  captureSelection?: boolean;
};

export const DEFAULT_AUTO_CAPTURE_SELECTION = false;

export function normalizeAutoCaptureSelection(value: unknown): boolean {
  return value === true;
}

export function shouldCaptureSelection(params: {
  payload?: ShortcutTriggerPayload | null;
  autoCaptureEnabled: boolean;
  isWindows: boolean;
}): boolean {
  if (!params.isWindows) return false;
  if (!params.autoCaptureEnabled) return false;
  if (params.payload?.source === "tray") return false;

  if (params.payload?.source === "global-shortcut") {
    return true;
  }

  return (
    params.payload?.source === undefined
    && params.payload?.captureSelection === true
  );
}
