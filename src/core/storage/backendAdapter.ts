/**
 * Storage Backend Adapter Compatibility Facade
 * Delegates directly to the unified backend service adapters (src/core/services/).
 */

import {
  createBackendServices,
  type SearchSnippetResult,
  type StorageService,
} from '../services';
import { TauriStorageService } from '../services/tauriAdapters';

export type { SearchSnippetResult };
export type StorageBackendAdapter = StorageService;
export { TauriStorageService as TauriDesktopAdapter };

export function createAuthoritativeStorageAdapter(): StorageBackendAdapter {
  return createBackendServices().storage;
}
