// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

describe("crashReporter initialization", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.doUnmock("../../src/shared/build-constants");
    delete process.env.VITEST;
  });

  afterEach(() => {
    delete process.env.VITEST;
  });

  it("should call crashReporter.start() before any Electron API calls", async () => {
    const mockCrashReporterStart = vi.fn();
    const mockRequestSingleInstanceLock = vi.fn().mockReturnValue(true);
    const mockWhenReady = vi.fn().mockResolvedValue(undefined);
    const mockAppOn = vi.fn();
    const mockAppQuit = vi.fn();
    const mockAppExit = vi.fn();

    vi.doMock("electron", () => ({
      app: {
        on: mockAppOn,
        quit: mockAppQuit,
        exit: mockAppExit,
        dock: { hide: vi.fn() },
        whenReady: mockWhenReady,
        requestSingleInstanceLock: mockRequestSingleInstanceLock,
        getAppPath: () => "/tmp/app",
        getName: () => "mcpx",
        setActivationPolicy: vi.fn(),
        setAppUserModelId: vi.fn(),
      },
      crashReporter: {
        start: mockCrashReporterStart,
      },
      dialog: {
        showErrorBox: vi.fn(),
      },
      shell: {
        openExternal: vi.fn(),
      },
      Menu: {
        setApplicationMenu: vi.fn(),
        buildFromTemplate: vi.fn().mockReturnValue({}),
      },
      Notification: { isSupported: () => false },
    }));

    vi.doMock("@mcpx/core", () => ({
      loadConfig: vi.fn(),
      startDaemon: vi.fn(),
      stopDaemon: vi.fn(),
      getDaemonStatus: vi.fn().mockReturnValue({ running: false }),
      SecretsManager: vi.fn(),
      startMarketplaceAutoUpdater: vi.fn(),
    }));

    vi.doMock("../../src/main/tray", () => ({
      createTray: vi.fn(),
      setStartDaemonHandler: vi.fn(),
      setStopDaemonHandler: vi.fn(),
      updateTrayForDaemonStatus: vi.fn(),
    }));

    vi.doMock("../../src/main/dashboard", () => ({
      openDashboard: vi.fn(),
      isDashboardOpening: vi.fn(() => false),
    }));

    vi.doMock("../../src/main/app-control", () => ({
      hideDashboard: vi.fn(),
      quitApp: vi.fn(),
      isTrayAvailable: vi.fn().mockReturnValue(true),
      markQuitting: vi.fn(),
      setTrayAvailable: vi.fn(),
    }));

    vi.doMock("../../src/main/ipc-handlers", () => ({
      registerIpcHandlers: vi.fn(),
    }));

    vi.doMock("../../src/main/security", () => ({
      installAppSecurity: vi.fn(),
    }));

    vi.doMock("../../src/main/gateway-control", () => ({
      consumeGatewayResumeMarker: vi.fn().mockReturnValue(false),
      refreshGatewayStatus: vi.fn().mockReturnValue(false),
      startGateway: vi.fn(),
      stopGateway: vi.fn(),
      stopGatewayForUpdate: vi.fn(),
    }));

    vi.doMock("../../src/main/platform/linux-tray", () => ({
      probeLinuxTrayHost: vi.fn().mockResolvedValue(true),
    }));

    vi.doMock("../../src/main/settings-store", () => ({
      loadDesktopSettings: vi.fn().mockReturnValue({
        startOnLoginEnabled: false,
        autoUpdateEnabled: true,
      }),
    }));

    vi.doMock("../../src/main/login-item", () => ({
      applyStartOnLoginSetting: vi.fn(),
      wasOpenedAtLogin: vi.fn().mockReturnValue(false),
    }));

    vi.doMock("../../src/main/update-manager", () => ({
      setAutoUpdateEnabled: vi.fn(),
      setBeforeQuitAndInstall: vi.fn(),
    }));

    const { startMainProcess } = await import("../../src/main/index");
    await startMainProcess();

    // crashReporter.start() should be called FIRST, before any other Electron API
    expect(mockCrashReporterStart).toHaveBeenCalledBefore(mockRequestSingleInstanceLock);
    expect(mockCrashReporterStart).toHaveBeenCalledWith({
      productName: "mcpx",
      uploadToServer: false,
    });
  });

  it("should show error dialog and exit on startup failure", async () => {
    const mockShowErrorBox = vi.fn();
    const mockAppExit = vi.fn();
    const startupError = new Error("Test startup error");

    vi.doMock("electron", () => ({
      app: {
        on: vi.fn(),
        quit: vi.fn(),
        exit: mockAppExit,
        dock: { hide: vi.fn() },
        whenReady: vi.fn().mockRejectedValue(startupError),
        requestSingleInstanceLock: vi.fn().mockReturnValue(true),
        getAppPath: () => "/tmp/app",
        getName: () => "mcpx-dev",
        setActivationPolicy: vi.fn(),
        setAppUserModelId: vi.fn(),
      },
      crashReporter: {
        start: vi.fn(),
      },
      dialog: {
        showErrorBox: mockShowErrorBox,
      },
      shell: {
        openExternal: vi.fn(),
      },
      Menu: {
        setApplicationMenu: vi.fn(),
        buildFromTemplate: vi.fn().mockReturnValue({}),
      },
      Notification: { isSupported: () => false },
    }));

    vi.doMock("@mcpx/core", () => ({
      loadConfig: vi.fn(),
      startDaemon: vi.fn(),
      stopDaemon: vi.fn(),
      getDaemonStatus: vi.fn(),
      SecretsManager: vi.fn(),
      startMarketplaceAutoUpdater: vi.fn(),
    }));

    vi.doMock("../../src/main/tray", () => ({
      createTray: vi.fn(),
      setStartDaemonHandler: vi.fn(),
      setStopDaemonHandler: vi.fn(),
      updateTrayForDaemonStatus: vi.fn(),
    }));

    vi.doMock("../../src/main/dashboard", () => ({
      openDashboard: vi.fn(),
    }));

    vi.doMock("../../src/main/app-control", () => ({
      hideDashboard: vi.fn(),
      quitApp: vi.fn(),
      isTrayAvailable: vi.fn().mockReturnValue(true),
      markQuitting: vi.fn(),
      setTrayAvailable: vi.fn(),
    }));

    vi.doMock("../../src/main/ipc-handlers", () => ({
      registerIpcHandlers: vi.fn(),
    }));

    vi.doMock("../../src/main/security", () => ({
      installAppSecurity: vi.fn(),
    }));

    vi.doMock("../../src/main/gateway-control", () => ({
      consumeGatewayResumeMarker: vi.fn().mockReturnValue(false),
      refreshGatewayStatus: vi.fn().mockReturnValue(false),
      startGateway: vi.fn(),
      stopGateway: vi.fn(),
      stopGatewayForUpdate: vi.fn(),
    }));

    vi.doMock("../../src/main/platform/linux-tray", () => ({
      probeLinuxTrayHost: vi.fn().mockResolvedValue(true),
    }));

    vi.doMock("../../src/main/settings-store", () => ({
      loadDesktopSettings: vi.fn(),
    }));

    vi.doMock("../../src/main/login-item", () => ({
      applyStartOnLoginSetting: vi.fn(),
      wasOpenedAtLogin: vi.fn(),
    }));

    vi.doMock("../../src/main/update-manager", () => ({
      setAutoUpdateEnabled: vi.fn(),
      setBeforeQuitAndInstall: vi.fn(),
    }));

    vi.doMock("../../src/shared/build-constants", () => ({
      DESKTOP_BUILD_FLAVOR: "dev",
      DESKTOP_PRODUCT_NAME: "mcpx-dev",
      DESKTOP_DEBUG: true,
      DESKTOP_MANAGER_NAME: "mcpx-dev Manager"
    }));

    const { startMainProcess } = await import("../../src/main/index");
    
    // The error should be caught by the global error handler in index.ts
    // We need to await the promise and catch the error
    await expect(startMainProcess()).rejects.toThrow("Test startup error");

    // Should show error dialog
    expect(mockShowErrorBox).toHaveBeenCalledWith(
      "Startup Error",
      "mcpx-dev failed to start: Test startup error"
    );

    // Should exit with code 1
    expect(mockAppExit).toHaveBeenCalledWith(1);
  });
});
