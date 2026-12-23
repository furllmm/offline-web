/**
 * Official Tauri 2 IPC Bridge
 * Uses @tauri-apps/api/core (`invoke`, `isTauri`, `convertFileSrc`) exclusively.
 * Never accesses internal window globals directly and never silently returns null on missing commands.
 */

import {
  invoke as tauriInvoke,
  isTauri as tauriIsDesktop,
  type InvokeArgs,
} from '@tauri-apps/api/core';

export type TauriInvokeArgs = InvokeArgs;

export interface TauriInvokeTransport {
  isDesktop: () => boolean;
  invoke: <T>(command: string, args?: TauriInvokeArgs) => Promise<T>;
}

export class TauriBridgeError extends Error {
  public readonly command: string;
  public readonly cause?: unknown;

  constructor(command: string, message: string, cause?: unknown) {
    super(`Tauri IPC command "${command}" failed: ${message}`);
    this.name = 'TauriBridgeError';
    this.command = command;
    this.cause = cause;
  }
}

export class TauriBridge {
  private static instance: TauriBridge;
  private readonly desktopMode: boolean;
  private readonly transport: TauriInvokeTransport;

  public constructor(transport?: TauriInvokeTransport) {
    if (transport) {
      this.transport = transport;
      this.desktopMode = transport.isDesktop();
    } else {
      const detected = (() => {
        try {
          return typeof window !== 'undefined' && Boolean(tauriIsDesktop());
        } catch {
          return false;
        }
      })();
      this.desktopMode = detected;
      this.transport = {
        isDesktop: () => detected,
        invoke: <T>(command: string, args?: TauriInvokeArgs) => tauriInvoke<T>(command, args),
      };
    }
  }

  public static getInstance(): TauriBridge {
    if (!TauriBridge.instance) {
      TauriBridge.instance = new TauriBridge();
    }
    return TauriBridge.instance;
  }

  public isDesktop(): boolean {
    return this.desktopMode;
  }

  /**
   * Invokes a registered Tauri 2 Rust command with strict error propagation.
   * Throws TauriBridgeError when invoked outside desktop mode or when Rust returns an error.
   */
  public async invoke<T>(command: string, args?: TauriInvokeArgs): Promise<T> {
    if (!this.desktopMode) {
      throw new TauriBridgeError(
        command,
        'Desktop Tauri runtime is not available in this environment.'
      );
    }
    try {
      return await this.transport.invoke<T>(command, args);
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new TauriBridgeError(command, detail, err);
    }
  }

  public getSystemInfo() {
    return {
      isDesktop: this.desktopMode,
      platform: this.desktopMode ? 'tauri-desktop-rust' : 'local-server-sqlite-fs',
      storageAdapter: this.desktopMode
        ? 'Native Rust FS + rusqlite FTS5'
        : 'Local Filesystem (OfflineWeb/) + SQLite FTS5',
    };
  }
}

export const tauriBridge = TauriBridge.getInstance();
