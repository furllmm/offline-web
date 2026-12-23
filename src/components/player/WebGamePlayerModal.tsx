import React, { useEffect, useState, useRef } from 'react';
import {
  X,
  Play,
  Pause,
  RotateCcw,
  Maximize2,
  Volume2,
  VolumeX,
  Gamepad2,
  ShieldAlert,
  AlertCircle,
} from 'lucide-react';
import { ArchiveItem } from '../../core/types/archive';
import { webGamePlayer } from '../../core/player/runtimeRegistry';
import { CompatibilityResult, GameInput, GameSession } from '../../core/types/player';

interface WebGamePlayerModalProps {
  gameItem: ArchiveItem | null;
  onClose: () => void;
}

export const WebGamePlayerModal: React.FC<WebGamePlayerModalProps> = ({ gameItem, onClose }) => {
  const [session, setSession] = useState<GameSession | null>(null);
  const [sandboxPayload, setSandboxPayload] = useState<{ htmlBlobUrl?: string; rawHtml?: string }>({});
  const [compatibility, setCompatibility] = useState<CompatibilityResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [measuredFps, setMeasuredFps] = useState<number | null>(null);
  const [measuredMemoryMb, setMeasuredMemoryMb] = useState<number | null>(null);
  const [ruffleNote, setRuffleNote] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const activeSessionIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!gameItem) {
      setSession(null);
      setSandboxPayload({});
      setCompatibility(null);
      setErrorMsg(null);
      setMeasuredFps(null);
      setMeasuredMemoryMb(null);
      return;
    }

    const gameInput: GameInput = {
      id: gameItem.id,
      title: gameItem.title,
      technology: gameItem.content.gameTechnology || 'html5',
      entrypoint: gameItem.content.entrypoint || 'index.html',
      sizeBytes: gameItem.content.sizeBytes,
      sha256: gameItem.content.sha256,
      htmlContent: gameItem.content.htmlEmbedContent,
    };

    let active = true;
    setErrorMsg(null);
    setMeasuredFps(null);
    setMeasuredMemoryMb(null);
    setIsMuted(false);
    setRuffleNote(null);

    if (gameInput.technology === 'flash') {
      webGamePlayer
        .checkRuffleAvailability()
        .then((status) => {
          if (active && !status.available) {
            setRuffleNote(status.note);
          }
        })
        .catch(() => {});
    }

    webGamePlayer
      .checkCompatibility(gameInput)
      .then((comp) => {
        if (active) setCompatibility(comp);
      })
      .catch((err) => {
        if (active) setErrorMsg(err instanceof Error ? err.message : String(err));
      });

    webGamePlayer
      .launch(gameInput)
      .then((sess) => {
        if (active) {
          activeSessionIdRef.current = sess.sessionId;
          setSession(sess);
        } else {
          void webGamePlayer.dispose(sess.sessionId);
        }
      })
      .catch((err) => {
        if (active) setErrorMsg(err instanceof Error ? err.message : String(err));
      });

    webGamePlayer
      .prepareSandboxPayload(gameInput)
      .then((payload) => {
        if (active) setSandboxPayload(payload);
      })
      .catch((err) => {
        if (active) setErrorMsg(err instanceof Error ? err.message : String(err));
      });

    const handleMessage = (event: MessageEvent) => {
      if (!active) return;
      if (iframeRef.current && event.source !== iframeRef.current.contentWindow) return;
      const data = event.data as {
        type?: string;
        fps?: number;
        memoryMb?: number | null;
      } | null;
      if (data && data.type === 'ow_player_telemetry') {
        if (typeof data.fps === 'number' && Number.isFinite(data.fps)) {
          setMeasuredFps(data.fps);
        }
        if (typeof data.memoryMb === 'number' && Number.isFinite(data.memoryMb)) {
          setMeasuredMemoryMb(data.memoryMb);
        }
      }
    };

    window.addEventListener('message', handleMessage);

    return () => {
      active = false;
      window.removeEventListener('message', handleMessage);
      if (activeSessionIdRef.current) {
        const sid = activeSessionIdRef.current;
        activeSessionIdRef.current = null;
        void webGamePlayer.stop(sid);
        void webGamePlayer.dispose(sid);
      }
    };
  }, [gameItem]);

  if (!gameItem) return null;

  const postToGame = (message: Record<string, unknown>) => {
    try {
      iframeRef.current?.contentWindow?.postMessage(message, '*');
    } catch {
      // Cross-origin or unloaded frame ignore
    }
  };

  const handleRestart = () => {
    if (!session) return;
    webGamePlayer.restart(session.sessionId);
    setSession({ ...session, status: 'running' });
    setMeasuredFps(null);
    if (iframeRef.current) {
      if (sandboxPayload.rawHtml) {
        iframeRef.current.srcdoc = sandboxPayload.rawHtml;
      } else if (sandboxPayload.htmlBlobUrl) {
        iframeRef.current.src = sandboxPayload.htmlBlobUrl;
      }
    }
  };

  const handleTogglePause = () => {
    if (!session) return;
    if (session.status === 'running') {
      webGamePlayer.pause(session.sessionId);
      postToGame({ type: 'ow_pause' });
      setSession({ ...session, status: 'paused' });
    } else {
      webGamePlayer.resume(session.sessionId);
      postToGame({ type: 'ow_resume' });
      setSession({ ...session, status: 'running' });
    }
  };

  const handleToggleMute = () => {
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    postToGame({ type: 'ow_mute', muted: nextMuted });
  };

  const handleToggleFullscreen = () => {
    if (iframeRef.current?.requestFullscreen) {
      iframeRef.current.requestFullscreen().catch(() => {});
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-4xl bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden flex flex-col h-[85vh]">
        {/* Player Header */}
        <div className="h-14 px-6 border-b border-slate-800 flex items-center justify-between gap-4 shrink-0 bg-slate-950/60">
          <div className="flex items-center gap-3 truncate">
            <div className="p-1.5 bg-emerald-500/10 text-emerald-400 rounded-lg">
              <Gamepad2 className="w-4 h-4" />
            </div>
            <div className="truncate">
              <h3 className="text-sm font-semibold text-slate-100 truncate">
                {gameItem.title}
              </h3>
              <div className="flex items-center gap-2 text-[11px] text-slate-400 font-mono">
                <span className="text-emerald-400 uppercase font-semibold">
                  {gameItem.content.gameTechnology || 'HTML5'}
                </span>
                <span>·</span>
                <span className="tabular-nums">
                  {measuredFps !== null ? `${measuredFps} FPS` : 'FPS ölçümü yok'}
                </span>
                {measuredMemoryMb !== null && (
                  <>
                    <span>·</span>
                    <span className="tabular-nums">{measuredMemoryMb} MB JS Heap</span>
                  </>
                )}
                <span>·</span>
                <span>{session?.status === 'paused' ? 'Duraklatıldı' : 'İzole Sandbox'}</span>
              </div>
            </div>
          </div>

          {/* Controls Bar */}
          <div className="flex items-center gap-2">
            <button
              onClick={handleTogglePause}
              className="p-2 text-slate-300 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
              title={session?.status === 'running' ? 'Duraklat' : 'Devam Et'}
            >
              {session?.status === 'running' ? (
                <Pause className="w-4 h-4" />
              ) : (
                <Play className="w-4 h-4" />
              )}
            </button>

            <button
              onClick={handleRestart}
              className="p-2 text-slate-300 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
              title="Yeniden Başlat"
            >
              <RotateCcw className="w-4 h-4" />
            </button>

            <button
              onClick={handleToggleMute}
              className="p-2 text-slate-300 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
              title={isMuted ? 'Sesi Aç' : 'Sesi Kapat'}
            >
              {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>

            <button
              onClick={handleToggleFullscreen}
              className="p-2 text-slate-300 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
              title="Tam Ekran"
            >
              <Maximize2 className="w-4 h-4" />
            </button>

            <div className="h-4 w-px bg-slate-800 mx-1" />

            <button
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
              title="Kapat"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Compatibility / Ruffle Notice */}
        {(ruffleNote || (compatibility && !compatibility.supported)) && (
          <div className="px-6 py-2 bg-amber-950/60 border-b border-amber-900/80 text-amber-200 text-xs flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>{ruffleNote || compatibility?.notes.join(' · ')}</span>
          </div>
        )}

        {/* Game Viewport Canvas/Iframe Container */}
        <div className="flex-1 bg-black relative flex items-center justify-center overflow-hidden">
          {errorMsg ? (
            <div className="max-w-md p-5 bg-rose-950/50 border border-rose-800 rounded-xl text-rose-200 text-xs flex items-start gap-3">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <div>
                <p className="font-semibold mb-1">Oyun Çalıştırılamadı</p>
                <p className="text-rose-300/90 leading-relaxed">{errorMsg}</p>
              </div>
            </div>
          ) : sandboxPayload.rawHtml ? (
            <iframe
              ref={iframeRef}
              title={gameItem.title}
              srcDoc={sandboxPayload.rawHtml}
              sandbox="allow-scripts allow-pointer-lock"
              className="w-full h-full border-none bg-black select-none"
            />
          ) : sandboxPayload.htmlBlobUrl ? (
            <iframe
              ref={iframeRef}
              title={gameItem.title}
              src={sandboxPayload.htmlBlobUrl}
              sandbox="allow-scripts allow-pointer-lock"
              className="w-full h-full border-none bg-black select-none"
            />
          ) : (
            <div className="text-center text-slate-500 font-mono text-xs">
              Oyun çalışma ortamı hazırlanıyor...
            </div>
          )}
        </div>

        {/* Footer info & Controls hint */}
        <div className="h-10 px-6 border-t border-slate-800 bg-slate-950 flex items-center justify-between text-xs text-slate-400 font-mono">
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-slate-500">Kontroller:</span>
            <span>Yön Tuşları / WASD / Fare / Space</span>
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
            <span>CSP connect-src: none</span>
            <span>·</span>
            <span className="text-slate-400">Offline Web Player Layer</span>
          </div>
        </div>
      </div>
    </div>
  );
};
