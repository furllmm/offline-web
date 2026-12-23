/**
 * Manifest Store
 * Handles item manifest.json serialization, validation and parsing.
 * Every archived item in Offline Web has its own independent manifest.json.
 */

import { ArchiveItem, ManifestFile } from '../types/archive';

export class ManifestStore {
  /**
   * Generates a portable, validated ManifestFile from an ArchiveItem
   */
  public static createManifest(item: ArchiveItem): ManifestFile {
    return {
      schemaVersion: '1.0.0',
      item: { ...item },
      generatedBy: 'Offline Web Core v0.1.0',
      exportedAt: new Date().toISOString(),
    };
  }

  /**
   * Validates if an unknown JSON object is a conforming ManifestFile
   */
  public static validateManifest(json: unknown): { valid: boolean; error?: string; item?: ArchiveItem } {
    if (!json || typeof json !== 'object') {
      return { valid: false, error: 'Manifest must be an object' };
    }

    const candidate = json as Partial<ManifestFile>;
    if (candidate.schemaVersion !== '1.0.0' && !candidate.item) {
      return { valid: false, error: 'Unsupported or missing schemaVersion' };
    }

    const item = candidate.item;
    if (!item || typeof item.id !== 'string' || typeof item.title !== 'string') {
      return { valid: false, error: 'Invalid or missing item payload in manifest' };
    }

    if (!item.category || !item.content || typeof item.content.sizeBytes !== 'number') {
      return { valid: false, error: 'Manifest item is missing critical category or content properties' };
    }

    return { valid: true, item: item as ArchiveItem };
  }

  /**
   * Converts manifest object to formatted JSON string
   */
  public static serialize(item: ArchiveItem): string {
    const manifest = this.createManifest(item);
    return JSON.stringify(manifest, null, 2);
  }

  /**
   * Parses JSON string into ArchiveItem
   */
  public static deserialize(jsonStr: string): ArchiveItem {
    const parsed = JSON.parse(jsonStr);
    const result = this.validateManifest(parsed);
    if (!result.valid || !result.item) {
      throw new Error(`Manifest parse error: ${result.error}`);
    }
    return result.item;
  }
}
