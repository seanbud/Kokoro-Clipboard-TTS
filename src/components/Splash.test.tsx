// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Splash from "./Splash";

const bridge = vi.hoisted(() => ({
  stored: "starting",
  emit: (_payload: string) => {},
  close: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "test" }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_name: string, callback: (event: { payload: string }) => void) => {
    bridge.emit = (payload) => callback({ payload });
    return () => {};
  },
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string) => {
    if (command === "get_sidecar_status") return bridge.stored;
    if (command === "get_sidecar_log_path") return "kokoro-sidecar.log";
  },
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ close: bridge.close }),
}));
vi.mock("@tauri-apps/plugin-store", () => ({ load: async () => ({ get: async () => true }) }));
vi.mock("@tauri-apps/plugin-log", () => ({ error: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({}));

beforeEach(() => {
  vi.useFakeTimers();
  bridge.close.mockClear();
  bridge.stored = "starting";
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function poll(status: string) {
  bridge.stored = status;
  await act(() => vi.advanceTimersByTimeAsync(1000));
}

it("recovers through stored status even if the splash misses every event", async () => {
  render(<Splash />);
  await poll("warming-engine");
  expect(screen.getByText(/Warming Up Voice/)).toBeTruthy();
  await poll("error:timeout");
  expect(screen.getByText("Engine Startup Timed Out")).toBeTruthy();
  expect(screen.getByText("kokoro-sidecar.log")).toBeTruthy();
  await poll("ready");
  expect(screen.getByText("Ready!")).toBeTruthy();
  expect(screen.queryByText("kokoro-sidecar.log")).toBeNull();
  act(() => bridge.emit("ready"));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(bridge.close).toHaveBeenCalledTimes(1);
});

it("keeps failure diagnostics visible when a stale startup update arrives", async () => {
  render(<Splash />);
  await act(async () => bridge.emit("error:terminated"));
  await poll("starting");
  act(() => bridge.emit("warming-engine"));
  act(() => bridge.emit("ready"));
  expect(screen.getByText("Engine Process Exited")).toBeTruthy();
  expect(screen.getByText("kokoro-sidecar.log")).toBeTruthy();
  expect(bridge.close).not.toHaveBeenCalled();
});

it("accepts late readiness by event without letting stdout hide a timeout", async () => {
  render(<Splash />);
  await act(async () => bridge.emit("error:timeout"));
  act(() => bridge.emit("warming-engine"));
  expect(screen.getByText("Engine Startup Timed Out")).toBeTruthy();
  act(() => bridge.emit("ready"));
  await poll("ready");
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(bridge.close).toHaveBeenCalledTimes(1);
});

it("does not accept late readiness after a stored spawn failure", async () => {
  render(<Splash />);
  await poll("error:spawn");
  act(() => bridge.emit("ready"));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(screen.getByText("Engine Error")).toBeTruthy();
  expect(screen.getByText("kokoro-sidecar.log")).toBeTruthy();
  expect(bridge.close).not.toHaveBeenCalled();
});
