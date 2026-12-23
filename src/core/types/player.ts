/**
 * Web Game Player Layer — Core Types and API
 */

export type GameTechnology = 'html5' | 'canvas' | 'webgl' | 'wasm' | 'flash' | 'other';

export interface GameInput {
  id: string;
  title: string;
  technology: GameTechnology;
  entrypoint: string;
  sizeBytes: number;
  sha256?: string;
  htmlContent?: string;
  sourceUrl?: string;
  assets?: string[];
  aspectRatio?: '4:3' | '16:9' | '1:1' | 'auto';
  controlsGuide?: string;
}

export interface GameDetectionResult {
  detected: boolean;
  technology: GameTechnology;
  confidence: number;
  entrypoint: string;
  missingFiles?: string[];
}

export interface CompatibilityResult {
  supported: boolean;
  technology: GameTechnology;
  notes: string[];
  securityLevel: 'high' | 'medium' | 'restricted';
}

export interface GameSession {
  sessionId: string;
  gameId: string;
  title: string;
  technology: GameTechnology;
  startedAt: number;
  status: 'running' | 'paused' | 'stopped' | 'error';
  fps: number;
  memoryUsageMb?: number;
  isMuted: boolean;
  isFullscreen: boolean;
  errorMessage?: string;
}

export interface RuntimeAdapter {
  technology: GameTechnology;
  name: string;
  description: string;
  canHandle(input: GameInput): boolean;
  prepareSandbox(game: GameInput): Promise<{ htmlBlobUrl?: string; rawHtml?: string }>;
  dispose(sessionId: string): Promise<void>;
}

export interface GamePlayer {
  detect(input: GameInput): Promise<GameDetectionResult>;
  checkCompatibility(game: GameInput): Promise<CompatibilityResult>;
  launch(game: GameInput): Promise<GameSession>;
  pause(sessionId: string): Promise<void>;
  resume(sessionId: string): Promise<void>;
  stop(sessionId: string): Promise<void>;
  restart(sessionId: string): Promise<void>;
  dispose(sessionId: string): Promise<void>;
}
