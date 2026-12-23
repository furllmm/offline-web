/**
 * Universal Importer — Detector Module
 * Analyzes URLs, filenames, MIME types, and contents to route to the correct handler.
 */

import { DetectionResult, InputSourceType } from '../types/importer';

export class ImporterDetector {
  public static detect(input: string | File): DetectionResult {
    if (typeof input === 'string') {
      return this.detectFromString(input);
    }
    return this.detectFromFile(input);
  }

  private static detectFromString(input: string): DetectionResult {
    const trimmed = input.trim();

    // 1. URL Detection
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const lower = trimmed.toLowerCase();

      if (lower.includes('wikipedia.org') || lower.includes('fandom.com') || lower.includes('/wiki/')) {
        return {
          sourceType: 'url',
          suggestedCategory: 'web',
          suggestedSubCategory: 'wiki',
          confidence: 0.95,
          handlerId: 'wiki_handler',
        };
      }

      if (lower.includes('github.com') && lower.includes('/releases')) {
        return {
          sourceType: 'url',
          suggestedCategory: 'software',
          suggestedSubCategory: 'program',
          confidence: 0.9,
          handlerId: 'software_handler',
        };
      }

      if (lower.endsWith('.pdf')) {
        return {
          sourceType: 'url',
          suggestedCategory: 'documents',
          suggestedSubCategory: 'pdf',
          confidence: 0.98,
          handlerId: 'document_handler',
        };
      }

      // Generic Web Article
      return {
        sourceType: 'url',
        suggestedCategory: 'web',
        suggestedSubCategory: 'article',
        confidence: 0.85,
        handlerId: 'web_article_handler',
      };
    }

    // 2. MediaWiki XML Dump snippet
    if (trimmed.startsWith('<mediawiki') || trimmed.includes('<page>')) {
      return {
        sourceType: 'xml_dump',
        suggestedCategory: 'web',
        suggestedSubCategory: 'wiki',
        confidence: 0.98,
        handlerId: 'mediawiki_xml_handler',
      };
    }

    // 3. Raw text or generic
    return {
      sourceType: 'file',
      suggestedCategory: 'documents',
      suggestedSubCategory: 'article',
      confidence: 0.7,
      handlerId: 'generic_handler',
    };
  }

  private static detectFromFile(file: File): DetectionResult {
    const name = file.name.toLowerCase();

    if (name.endsWith('.xml') || name.endsWith('.dump')) {
      return {
        sourceType: 'xml_dump',
        suggestedCategory: 'web',
        suggestedSubCategory: 'wiki',
        confidence: 0.9,
        extension: 'xml',
        mimeType: file.type || 'application/xml',
        handlerId: 'mediawiki_xml_handler',
      };
    }

    if (name.endsWith('.zip') || name.endsWith('.tar') || name.endsWith('.7z')) {
      // Check if it's likely a game or software archive
      return {
        sourceType: 'zip',
        suggestedCategory: 'software',
        suggestedSubCategory: 'game',
        confidence: 0.8,
        extension: 'zip',
        handlerId: 'archive_game_handler',
      };
    }

    if (name.endsWith('.png') || name.endsWith('.jpg') || name.endsWith('.jpeg') || name.endsWith('.webp') || name.endsWith('.gif')) {
      return {
        sourceType: 'file',
        suggestedCategory: 'media',
        suggestedSubCategory: 'photo',
        confidence: 0.98,
        mimeType: file.type,
        handlerId: 'media_handler',
      };
    }

    if (name.endsWith('.mp3') || name.endsWith('.wav') || name.endsWith('.ogg') || name.endsWith('.flac')) {
      return {
        sourceType: 'file',
        suggestedCategory: 'media',
        suggestedSubCategory: 'audio',
        confidence: 0.98,
        mimeType: file.type,
        handlerId: 'media_handler',
      };
    }

    if (name.endsWith('.pdf')) {
      return {
        sourceType: 'file',
        suggestedCategory: 'documents',
        suggestedSubCategory: 'pdf',
        confidence: 0.98,
        mimeType: file.type || 'application/pdf',
        handlerId: 'document_handler',
      };
    }

    if (name.endsWith('.html') || name.endsWith('.htm')) {
      return {
        sourceType: 'file',
        suggestedCategory: 'web',
        suggestedSubCategory: 'article',
        confidence: 0.9,
        handlerId: 'web_article_handler',
      };
    }

    return {
      sourceType: 'file',
      suggestedCategory: 'other',
      suggestedSubCategory: 'article',
      confidence: 0.5,
      handlerId: 'generic_handler',
    };
  }
}
