import { describe, expect, it } from "vitest";
import {
  DEFAULT_AUTO_CAPTURE_SELECTION,
  normalizeAutoCaptureSelection,
  shouldCaptureSelection,
} from "./selectionCapture";

describe("selectionCapture", () => {
  it("defaults auto-capture to false to preserve clipboard-only workflow", () => {
    expect(DEFAULT_AUTO_CAPTURE_SELECTION).toBe(false);
  });

  it("normalizes unknown values safely and only accepts boolean true", () => {
    expect(normalizeAutoCaptureSelection(true)).toBe(true);
    expect(normalizeAutoCaptureSelection(false)).toBe(false);
    expect(normalizeAutoCaptureSelection(undefined)).toBe(false);
    expect(normalizeAutoCaptureSelection(null)).toBe(false);
    expect(normalizeAutoCaptureSelection("true")).toBe(false);
    expect(normalizeAutoCaptureSelection(1)).toBe(false);
    expect(normalizeAutoCaptureSelection({})).toBe(false);
  });

  it("never triggers capture on Windows when autoCaptureEnabled is false", () => {
    expect(
      shouldCaptureSelection({
        payload: { source: "global-shortcut", captureSelection: true },
        autoCaptureEnabled: false,
        isWindows: true,
      }),
    ).toBe(false);

    expect(
      shouldCaptureSelection({
        payload: { captureSelection: true },
        autoCaptureEnabled: false,
        isWindows: true,
      }),
    ).toBe(false);
  });

  it("captures only for global shortcuts on Windows when opted in", () => {
    expect(
      shouldCaptureSelection({
        payload: { source: "global-shortcut" },
        autoCaptureEnabled: true,
        isWindows: true,
      }),
    ).toBe(true);

    expect(
      shouldCaptureSelection({
        payload: { source: "global-shortcut", captureSelection: true },
        autoCaptureEnabled: true,
        isWindows: true,
      }),
    ).toBe(true);

    expect(
      shouldCaptureSelection({
        payload: { captureSelection: true },
        autoCaptureEnabled: true,
        isWindows: true,
      }),
    ).toBe(true);

    expect(
      shouldCaptureSelection({
        payload: { source: "tray" },
        autoCaptureEnabled: true,
        isWindows: true,
      }),
    ).toBe(false);

    expect(
      shouldCaptureSelection({
        payload: { source: "tray", captureSelection: true },
        autoCaptureEnabled: true,
        isWindows: true,
      }),
    ).toBe(false);

    expect(
      shouldCaptureSelection({
        payload: undefined,
        autoCaptureEnabled: true,
        isWindows: true,
      }),
    ).toBe(false);

    expect(
      shouldCaptureSelection({
        payload: null,
        autoCaptureEnabled: true,
        isWindows: true,
      }),
    ).toBe(false);

    expect(
      shouldCaptureSelection({
        payload: {},
        autoCaptureEnabled: true,
        isWindows: true,
      }),
    ).toBe(false);

    expect(
      shouldCaptureSelection({
        payload: { captureSelection: false },
        autoCaptureEnabled: true,
        isWindows: true,
      }),
    ).toBe(false);
  });

  it("never triggers capture on macOS regardless of setting or payload", () => {
    expect(
      shouldCaptureSelection({
        payload: { source: "global-shortcut", captureSelection: true },
        autoCaptureEnabled: true,
        isWindows: false,
      }),
    ).toBe(false);

    expect(
      shouldCaptureSelection({
        payload: { captureSelection: true },
        autoCaptureEnabled: true,
        isWindows: false,
      }),
    ).toBe(false);

    expect(
      shouldCaptureSelection({
        payload: { source: "tray" },
        autoCaptureEnabled: false,
        isWindows: false,
      }),
    ).toBe(false);
  });
});
