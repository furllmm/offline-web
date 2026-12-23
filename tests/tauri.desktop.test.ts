import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { TauriBridge, TauriBridgeError, type TauriInvokeArgs } from '../src/core/tauri/bridge';
import { createBackendServices } from '../src/core/services';
import { TauriGameAssetService } from '../src/core/services/tauriAdapters';
import {
  buildDesktopGameAssetUrl,
  buildDevServerGameAssetUrl,
  validateGameAssetRelativePath,
  validateGameItemId,
} from '../src/core/player/assetUrl';

describe('Tauri 2 Desktop Bridge & Error Propagation', () => {
  test('throws TauriBridgeError instead of returning null when desktop runtime is absent', async () => {
    const bridge = new TauriBridge({
      isDesktop: () => false,
      invoke: async () => {
        throw new Error('should not be called');
      },
    });
    expect(bridge.isDesktop()).toBe(false);
    await expect(bridge.invoke('storage_get_stats')).rejects.toThrow('not available');
  });

  test('propagates Rust command errors as TauriBridgeError', async () => {
    const bridge = new TauriBridge({
      isDesktop: () => true,
      invoke: async () => {
        throw new Error('SSRF blocked private/local target');
      },
    });
    let caught: unknown = null;
    try {
      await bridge.invoke('importer_import_url', { request: { url: 'http://127.0.0.1' } });
    } catch (err) {
      caught = err;
    }
    expect(caught instanceof TauriBridgeError).toBe(true);
    expect((caught as TauriBridgeError).command).toBe('importer_import_url');
    expect((caught as Error).message).toContain('SSRF blocked');
  });
});

describe('Adapter Selection & Full Tauri IPC Command Contract', () => {
  test('selects tauri_desktop or local_server_dev cleanly', () => {
    const desktopBridge = new TauriBridge({
      isDesktop: () => true,
      invoke: async <T>() => ({} as T),
    });
    expect(createBackendServices(true, desktopBridge).mode).toBe('tauri_desktop');
    expect(createBackendServices(false, desktopBridge).mode).toBe('local_server_dev');
  });

  test('every Rust IPC command invoked by Tauri adapters is registered in lib.rs', () => {
    const adapterSource = fs.readFileSync(
      path.join(process.cwd(), 'src/core/services/tauriAdapters.ts'),
      'utf-8'
    );
    const libRsSource = fs.readFileSync(
      path.join(process.cwd(), 'src-tauri/src/lib.rs'),
      'utf-8'
    );

    const invokedMatches = [...adapterSource.matchAll(/\.invoke(?:<[^>]+>)?\(\s*'([a-z0-9_]+)'/g)].map(
      (m) => m[1]
    );
    const uniqueInvoked = [...new Set(invokedMatches)];
    expect(uniqueInvoked.length).toBeGreaterThan(25);

    const handlerBlock = libRsSource.slice(
      libRsSource.indexOf('generate_handler!['),
      libRsSource.indexOf('])')
    );

    const missing = uniqueInvoked.filter(
      (cmd) => !handlerBlock.includes(`commands::${cmd}`) && !handlerBlock.includes(cmd)
    );
    expect(missing).toEqual([]);
  });

  test('desktop services route all operations via IPC with zero fetch calls', async () => {
    const calls: Array<{ command: string; args?: TauriInvokeArgs }> = [];
    const originalFetch = globalThis.fetch;
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      throw new Error('Express fetch must never be called in Tauri desktop mode');
    }) as unknown as typeof fetch;

    try {
      const bridge = new TauriBridge({
        isDesktop: () => true,
        invoke: async <T>(command: string, args?: TauriInvokeArgs): Promise<T> => {
          calls.push({ command, args });
          if (command === 'check_system_storage') return { status: 'ready' } as T;
          if (command === 'storage_get_stats') {
            return {
              totalItems: 0,
              totalSizeBytes: 0,
              categoryCounts: { web: 0, media: 0, software: 0, documents: 0, other: 0 },
              favoriteCount: 0,
              manifestCount: 0,
              catalogVersion: '2.0.0-rust-sqlite-fts5',
              isTauriDesktop: true,
            } as T;
          }
          if (command === 'storage_cleanup_incomplete_imports') {
            return { removedCount: 2, removedPaths: ['Library/.tmp_1'] } as T;
          }
          if (command === 'youtube_detect_ytdlp') {
            return { installed: false, version: null, binaryPath: null, guidance: 'install yt-dlp' } as T;
          }
          if (command === 'player_ruffle_status') {
            return { available: false, expectedPath: '.offlineweb/runtimes/ruffle/ruffle.js', note: 'missing' } as T;
          }
          if (command === 'queue_list_jobs') return [] as T;
          if (command === 'nearby_get_status') return { mode: 'off' } as T;
          if (command === 'media_list_providers') return [] as T;
          if (command === 'updates_check_all') return [] as T;
          if (command === 'storage_list_item_versions') return [] as T;
          if (command === 'youtube_get_comments') return [] as T;
          return {} as T;
        },
      });

      const services = createBackendServices(true, bridge);
      await services.storage.initialize();
      await services.storage.getStats();
      await services.storage.cleanupTempFiles();
      await services.storage.listItemVersions('item_1');
      await services.importer.inspectUrl('https://example.com');
      await services.importer.inspectWikiXml('<mediawiki></mediawiki>');
      await services.queue.listQueue();
      await services.queue.pauseJob('job_1');
      await services.queue.resumeJob('job_1');
      await services.queue.cancelJob('job_1');
      await services.queue.retryJob('job_1');
      await services.youtube.getStatus();
      await services.youtube.getComments('yt_1');
      await services.nearby.getStatus();
      await services.mediaProviders.listProviders();
      await services.updateWatcher.checkAllUpdates(true);
      await services.gameAssets.checkRuffleStatus();
      await services.gameAssets.disposeSession('sess_1');

      expect(fetchCalled).toBe(false);
      const commandNames = calls.map((c) => c.command);
      expect(commandNames).toContain('check_system_storage');
      expect(commandNames).toContain('storage_cleanup_incomplete_imports');
      expect(commandNames).toContain('importer_inspect_url');
      expect(commandNames).toContain('queue_pause_job');
      expect(commandNames).toContain('youtube_get_comments');
      expect(commandNames).toContain('nearby_get_status');
      expect(commandNames).toContain('media_list_providers');
      expect(commandNames).toContain('updates_check_all');
      expect(commandNames).toContain('player_ruffle_status');
      expect(commandNames).toContain('player_dispose_session');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('Game Asset URL Resolution & Traversal Guards', () => {
  test('builds desktop owasset:// URLs for Linux/macOS and Windows platforms', () => {
    expect(buildDesktopGameAssetUrl('game_01', 'bundle/index.html', false)).toBe(
      'owasset://localhost/game_01/bundle/index.html'
    );
    expect(buildDesktopGameAssetUrl('game_01', 'bundle/js/game.js', true)).toBe(
      'http://owasset.localhost/game_01/bundle/js/game.js'
    );
    expect(buildDevServerGameAssetUrl('game_01', 'bundle/assets/sprite.png')).toBe(
      '/api/library-asset/game_01/bundle/assets/sprite.png'
    );
    const service = new TauriGameAssetService(undefined, false);
    expect(service.resolveAssetUrl('game_01', 'bundle/css/style.css')).toBe(
      'owasset://localhost/game_01/bundle/css/style.css'
    );
  });

  test('blocks unsafe IDs and path traversal / reserved names in asset URLs', () => {
    expect(() => validateGameItemId('../evil')).toThrow();
    expect(() => validateGameItemId('game/../../secret')).toThrow();
    expect(() => validateGameItemId('')).toThrow();

    expect(() => validateGameAssetRelativePath('../secret.txt')).toThrow();
    expect(() => validateGameAssetRelativePath('bundle/%2e%2e/manifest.json')).toThrow();
    expect(() => validateGameAssetRelativePath('/etc/passwd')).toThrow();
    expect(() => validateGameAssetRelativePath('C:\\Windows\\system32')).toThrow();
    expect(() => validateGameAssetRelativePath('bundle/CON.txt')).toThrow();
    expect(() => validateGameAssetRelativePath('bundle/file.')).toThrow();
    expect(() => validateGameAssetRelativePath('bundle/a\0b.js')).toThrow();
    const deep = Array.from({ length: 18 }, (_, i) => `d${i}`).join('/') + '/x.js';
    expect(() => validateGameAssetRelativePath(deep)).toThrow();
  });

  test('Rust lib.rs strictly requires app_data_dir without silent cwd fallback', () => {
    const libRsSource = fs.readFileSync(
      path.join(process.cwd(), 'src-tauri/src/lib.rs'),
      'utf-8'
    );
    expect(libRsSource).toContain('register_uri_scheme_protocol("owasset"');
    expect(libRsSource).toContain('app_data_dir()');
    expect(libRsSource).not.toContain('current_dir()');
    expect(libRsSource).toContain('recover_interrupted_jobs');
    expect(libRsSource).toContain('stop_server()');
    expect(libRsSource).toContain('nearby_rotate_token');
  });
});

describe('Desktop Hardening & Release Readiness Contracts', () => {
  test('Nearby Rust backend enforces TLS, certificate fingerprint pinning, PIN lockout, streaming, and Range checks', () => {
    const nearbyRs = fs.readFileSync(path.join(process.cwd(), 'src-tauri/src/nearby.rs'), 'utf-8');
    expect(nearbyRs).toContain('PinnedFingerprintVerifier');
    expect(nearbyRs).toContain('ServerCertVerifier');
    expect(nearbyRs).toContain('MAX_PIN_FAILURES');
    expect(nearbyRs).toContain('MAX_CONCURRENT_CONNS');
    expect(nearbyRs).toContain('MAX_REQUEST_HEADERS_BYTES');
    expect(nearbyRs).toContain('stream_file_range');
    expect(nearbyRs).toContain('parse_byte_range');
    expect(nearbyRs).toContain('416 Range Not Satisfiable');
    expect(nearbyRs).toContain('rotate_device_token');
    expect(nearbyRs).toContain('revoked_at');
    expect(nearbyRs).toContain('token_expires_at');
    expect(nearbyRs).toContain('cleanup_transfer_temp_dir');
    expect(nearbyRs).not.toContain('read_to_end(&mut all)');
  });

  test('YouTube Rust backend avoids shell, caps output tails, avoids holding storage lock, and enforces staging + timeouts', () => {
    const ytRs = fs.readFileSync(path.join(process.cwd(), 'src-tauri/src/youtube.rs'), 'utf-8');
    const cmdRs = fs.readFileSync(path.join(process.cwd(), 'src-tauri/src/commands.rs'), 'utf-8');
    expect(ytRs).toContain('--no-config');
    expect(ytRs).toContain('--no-exec');
    expect(ytRs).toContain('--restrict-filenames');
    expect(ytRs).toContain('MAX_OUTPUT_TAIL_BYTES');
    expect(ytRs).toContain('try_wait()');
    expect(ytRs).toContain('CREATE_NO_WINDOW');
    expect(ytRs).not.toContain('read_to_string(&mut se');
    expect(cmdRs).toContain('Do NOT hold storage Mutex across external yt-dlp execution');
    expect(cmdRs).toContain('try_register');
  });

  test('Storage Rust backend uses atomic writes, WAL busy_timeout, single-transaction rebuild, and orphan/symlink integrity reporting', () => {
    const storageRs = fs.readFileSync(path.join(process.cwd(), 'src-tauri/src/storage.rs'), 'utf-8');
    expect(storageRs).toContain('PRAGMA busy_timeout = 5000');
    expect(storageRs).toContain('uuid::Uuid::new_v4()');
    expect(storageRs).toContain('orphan_manifests');
    expect(storageRs).toContain('corrupted_manifests');
    expect(storageRs).toContain('symlink_warnings');
    expect(storageRs).toContain('Refusing to overwrite authoritative manifest.json');
  });

  test('Tauri config, CSP, and capabilities follow least-privilege with zero Express runtime dependency', () => {
    const tauriConf = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'src-tauri/tauri.conf.json'), 'utf-8')
    );
    const caps = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'src-tauri/capabilities/default.json'), 'utf-8')
    );

    expect(tauriConf.build.beforeBuildCommand).toBe('bun run build');
    expect(tauriConf.build.beforeBuildCommand).not.toContain('server.ts');
    expect(tauriConf.build.frontendDist).toBe('../dist');
    expect(tauriConf.app.security.csp).toContain("object-src 'none'");
    expect(tauriConf.app.security.csp).toContain("form-action 'none'");
    expect(tauriConf.app.security.csp).toContain("frame-ancestors 'none'");
    expect(tauriConf.app.security.csp).toContain('owasset:');
    expect(tauriConf.app.security.csp).toContain('http://owasset.localhost');
    expect(tauriConf.app.security.csp).not.toContain("'unsafe-eval'");
    expect(tauriConf.bundle.windows.nsis.installMode).toBe('currentUser');
    expect(tauriConf.bundle.windows.webviewInstallMode.type).toBe('downloadBootstrapper');
    expect(caps.permissions).toEqual(['core:default', 'opener:default']);

    // Verify no UI/core module outside localServerAdapters.ts & assetUrl.ts imports express or fetches /api/
    const srcDir = path.join(process.cwd(), 'src');
    const walk = (dir: string): string[] => {
      const out: string[] = [];
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) out.push(...walk(full));
        else if (/\.(ts|tsx)$/.test(ent.name)) out.push(full);
      }
      return out;
    };
    const offenders: string[] = [];
    for (const file of walk(srcDir)) {
      const rel = path.relative(process.cwd(), file).replace(/\\/g, '/');
      if (rel === 'src/core/services/localServerAdapters.ts' || rel === 'src/core/player/assetUrl.ts') {
        continue;
      }
      const content = fs.readFileSync(file, 'utf-8');
      if (/fetch\(\s*['"`]\/api\//.test(content) || /from\s+['"]express['"]/.test(content)) {
        offenders.push(rel);
      }
    }
    expect(offenders).toEqual([]);
  });

  test('Cargo.toml declares rustls/tokio-rustls/rcgen for Nearby LAN TLS pinning', () => {
    const cargo = fs.readFileSync(path.join(process.cwd(), 'src-tauri/Cargo.toml'), 'utf-8');
    expect(cargo).toContain('rustls =');
    expect(cargo).toContain('tokio-rustls =');
    expect(cargo).toContain('rcgen =');
  });
});

