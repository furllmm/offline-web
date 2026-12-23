/**
 * Authoritative Backend Service Container
 * Selects the appropriate adapter implementation once during initialization:
 * - Tauri 2 Rust IPC when running inside the packaged desktop application
 * - Local Express dev preview adapter when running in a browser
 */

import { tauriBridge, type TauriBridge } from '../tauri/bridge';
import { createTauriBackendServices } from './tauriAdapters';
import { createLocalServerBackendServices } from './localServerAdapters';
import type { BackendServices } from './types';

export * from './types';

let singletonServices: BackendServices | null = null;

export function createBackendServices(
  isDesktopOverride?: boolean,
  bridge: TauriBridge = tauriBridge
): BackendServices {
  const useDesktop = isDesktopOverride ?? bridge.isDesktop();
  return useDesktop ? createTauriBackendServices(bridge) : createLocalServerBackendServices();
}

export function getBackendServices(): BackendServices {
  if (!singletonServices) {
    singletonServices = createBackendServices();
  }
  return singletonServices;
}

export const backendServices: BackendServices = getBackendServices();
