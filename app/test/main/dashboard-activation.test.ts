import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Activation re-entering dashboard construction. The fake BrowserWindow
 * constructor fires the app's real "activate" handler synchronously, the
 * way an activation delivered mid-construction does in the Linux e2e run.
 */
const state = vi.hoisted(() => ({
  created: [] as number[],
  shown: [] as number[],
  live: new Map<number, { isDestroyed(): boolean }>(),
  onConstruct: null as (() => void) | null
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  class FakeBrowserWindow extends EventEmitter {
    readonly id: number;
    private destroyed = false;
    private visible = false;
    readonly webContents = Object.assign(new EventEmitter(), { send: vi.fn(), isLoading: () => false });

    constructor() {
      super();
      this.id = state.created.length + 1;
      state.created.push(this.id);
      state.live.set(this.id, this);
      state.onConstruct?.();
    }

    loadFile = vi.fn(async () => {});
    loadURL = vi.fn(async () => {});
    setBackgroundColor = vi.fn();
    setTitleBarOverlay = vi.fn();
    focus = vi.fn();
    restore = vi.fn();
    isMinimized = () => false;
    isVisible = () => this.visible;
    isDestroyed = () => this.destroyed;
    show(): void {
      this.visible = true;
      state.shown.push(this.id);
    }
    hide(): void {
      this.visible = false;
    }
    close(): void {
      const event = { defaultPrevented: false, preventDefault: () => { event.defaultPrevented = true; } };
      this.emit("close", event);
      if (event.defaultPrevented) {
        return;
      }
      this.destroyed = true;
      state.live.delete(this.id);
      this.emit("closed");
    }
  }

  return {
    app: Object.assign(new EventEmitter(), { focus: vi.fn(), setActivationPolicy: vi.fn(), quit: vi.fn() }),
    BrowserWindow: FakeBrowserWindow,
    nativeTheme: Object.assign(new EventEmitter(), { shouldUseDarkColors: false }),
    crashReporter: { start: vi.fn() },
    dialog: { showErrorBox: vi.fn() },
    Menu: { setApplicationMenu: vi.fn() }
  };
});

vi.mock("../../src/main/app-paths", () => ({
  preloadPath: () => "/preload.js",
  rendererEntryPath: () => "/index.html"
}));

vi.mock("@mcpx/core", () => ({
  loadConfig: vi.fn(),
  startDaemon: vi.fn(),
  stopDaemon: vi.fn(),
  getDaemonStatus: vi.fn(() => ({ running: false })),
  SecretsManager: vi.fn(),
  startMarketplaceAutoUpdater: vi.fn()
}));

import { app } from "electron";
import { registerLifecycleHandlers } from "../../src/main/index";
import * as dashboardModule from "../../src/main/dashboard";
import { getDashboardWindow, markQuitting, isTrayAvailable, setDashboardWindow } from "../../src/main/app-control";

const appEvents = app as unknown as EventEmitter;

describe("activation during dashboard construction", () => {
  beforeEach(() => {
    state.created.length = 0;
    state.shown.length = 0;
    state.live.clear();
    state.onConstruct = null;
    setDashboardWindow(null);
    appEvents.removeAllListeners();
    registerLifecycleHandlers({
      app,
      openDashboard: dashboardModule.openDashboard,
      isDashboardOpening: dashboardModule.isDashboardOpening,
      isTrayAvailable,
      markQuitting
    });
  });

  it("creates one dashboard when activate fires inside the BrowserWindow constructor", () => {
    state.onConstruct = () => {
      state.onConstruct = null;
      appEvents.emit("activate");
    };

    const opened = dashboardModule.openDashboard();

    expect(state.created).toEqual([1]);
    expect(opened.id).toBe(1);
    expect(getDashboardWindow()?.id).toBe(1);

    // The coalesced activation is served by the in-flight open's own reveal.
    opened.emit("ready-to-show");
    expect(state.shown).toEqual([1]);

    // A normal activation afterwards reveals the same window.
    appEvents.emit("activate");
    expect(state.created).toEqual([1]);
    expect(getDashboardWindow()?.id).toBe(1);

    // Really closing that one window leaves nothing behind.
    markQuitting();
    opened.close();
    expect(getDashboardWindow()).toBeNull();
    expect([...state.live.keys()]).toEqual([]);
  });
});
