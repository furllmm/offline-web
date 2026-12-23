import React, { useEffect, useState } from 'react';
import {
  X,
  HardDrive,
  FolderTree,
  ShieldCheck,
  CheckCircle,
  AlertTriangle,
  Database,
  RefreshCw,
  Wifi,
  Copy,
  KeyRound,
  Trash2,
} from 'lucide-react';
import {
  DuplicateGroup,
  IntegrityCheckResult,
  StorageStats,
} from '../../core/types/storage';
import { storageEngine } from '../../core/storage/storageEngine';
import {
  backendServices,
  type NearbyMode,
  type NearbyStatus,
  type UpdateCheckResult,
} from '../../core/services';
import { tauriBridge } from '../../core/tauri/bridge';

interface StorageSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onDataChanged: () => void;
}

export const StorageSettingsModal: React.FC<StorageSettingsModalProps> = ({
  isOpen,
  onClose,
  onDataChanged,
}) => {
  const [activeTab, setActiveTab] = useState<'storage' | 'updates' | 'nearby'>('storage');
  const [stats, setStats] = useState<StorageStats | null>(null);
  const [integrityResult, setIntegrityResult] = useState<IntegrityCheckResult | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicateGroup[]>([]);
  const [checkingIntegrity, setCheckingIntegrity] = useState(false);
  const [rebuildingCatalog, setRebuildingCatalog] = useState(false);
  const [rebuildStatus, setRebuildStatus] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [updateResults, setUpdateResults] = useState<UpdateCheckResult[]>([]);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [editingTrackingId, setEditingTrackingId] = useState<string | null>(null);
  const [trackingUrlInput, setTrackingUrlInput] = useState('');
  const [cleanupNote, setCleanupNote] = useState<string | null>(null);

  const [nearbyStatus, setNearbyStatus] = useState<NearbyStatus | null>(null);

  const refreshAll = async () => {
    setErrorMsg(null);
    try {
      const [st, dups, nb] = await Promise.all([
        storageEngine.getStats(),
        storageEngine.findDuplicates(),
        backendServices.nearby.getStatus().catch(() => null),
      ]);
      setStats(st);
      setDuplicates(dups);
      if (nb) setNearbyStatus(nb);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setIntegrityResult(null);
    setRebuildStatus(null);
    refreshAll();
  }, [isOpen]);

  if (!isOpen) return null;

  const handleRunIntegrityCheck = async () => {
    setCheckingIntegrity(true);
    setErrorMsg(null);
    try {
      const res = await storageEngine.checkIntegrity();
      setIntegrityResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingIntegrity(false);
    }
  };

  const handleRebuildCatalog = async () => {
    setRebuildingCatalog(true);
    setRebuildStatus(null);
    setErrorMsg(null);
    try {
      const count = await storageEngine.rebuildCatalogFromManifests();
      setRebuildStatus(`${count} adet içerik diskteki manifest.json dosyalarından yeniden oluşturuldu.`);
      await refreshAll();
      onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRebuildingCatalog(false);
    }
  };

  const handleCheckUpdates = async () => {
    setCheckingUpdates(true);
    setErrorMsg(null);
    try {
      const results = await backendServices.updateWatcher.checkAllUpdates();
      setUpdateResults(results);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleNearbyMode = async (mode: NearbyMode) => {
    try {
      const status = await backendServices.nearby.setMode(mode);
      setNearbyStatus(status);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleGeneratePin = async () => {
    try {
      const status = await backendServices.nearby.rotatePin();
      setNearbyStatus(status);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRevokeDevice = async (deviceId: string) => {
    try {
      const status = await backendServices.nearby.revokeDevice(deviceId);
      setNearbyStatus(status);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCleanupTemp = async () => {
    setCleanupNote(null);
    try {
      const data = await storageEngine.cleanupTempFiles();
      setCleanupNote(`${data.removedCount} adet yarım kalmış geçici (.tmp_/.part) dosya temizlendi.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveTrackingUrl = async (itemId: string) => {
    setErrorMsg(null);
    try {
      await backendServices.updateWatcher.setTrackingConfig(itemId, {
        upstreamUrl: trackingUrlInput.trim(),
        enabled: Boolean(trackingUrlInput.trim()),
      });
      setEditingTrackingId(null);
      setTrackingUrlInput('');
      await handleCheckUpdates();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTransferAction = async (
    transferId: string,
    action: 'approve' | 'reject' | 'cancel',
    conflictPolicy?: 'skip' | 'keep_both' | 'overwrite_approved'
  ) => {
    try {
      let status: NearbyStatus;
      if (action === 'approve') {
        status = await backendServices.nearby.approveTransfer(transferId, conflictPolicy);
      } else if (action === 'reject') {
        status = await backendServices.nearby.rejectTransfer(transferId);
      } else {
        status = await backendServices.nearby.cancelTransfer(transferId);
      }
      setNearbyStatus(status);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const formatSize = (bytes: number) => {
    if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(2)} GB`;
    if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${bytes} B`;
  };

  const sysInfo = tauriBridge.getSystemInfo();
  const hasIntegrityIssues =
    integrityResult && (integrityResult.corruptedCount > 0 || integrityResult.missingFiles.length > 0);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 bg-slate-100 dark:bg-slate-800 rounded-lg text-slate-800 dark:text-slate-200">
              <HardDrive className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Sistem, Depolama & Yerel Paylaşım
              </h3>
              <p className="text-[11px] text-slate-500 font-mono">
                Manifest-First Disk Storage · Update Watcher · Nearby LAN
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-lg transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sub Tabs */}
        <div className="flex border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-xs font-medium px-6">
          {(
            [
              ['storage', 'Depolama & Bütünlük'],
              ['updates', 'Update Watcher'],
              ['nearby', 'Nearby LAN Paylaşımı'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setActiveTab(id)}
              className={`py-2.5 px-3 border-b-2 transition-colors ${
                activeTab === id
                  ? 'border-slate-900 dark:border-slate-100 text-slate-900 dark:text-white font-semibold'
                  : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Content body */}
        <div className="p-6 space-y-5 overflow-y-auto text-xs text-slate-600 dark:text-slate-400">
          {errorMsg && (
            <div className="p-3 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 rounded-lg text-rose-700 dark:text-rose-300">
              {errorMsg}
            </div>
          )}

          {activeTab === 'storage' && (
            <>
              {stats && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="p-3 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200/80 dark:border-slate-800">
                    <span className="text-[11px] text-slate-400 block mb-0.5">Toplam Öğe</span>
                    <span className="text-base font-bold text-slate-900 dark:text-slate-100 font-mono tabular-nums">
                      {stats.totalItems}
                    </span>
                  </div>
                  <div className="p-3 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200/80 dark:border-slate-800">
                    <span className="text-[11px] text-slate-400 block mb-0.5">Arşiv Boyutu</span>
                    <span className="text-base font-bold text-slate-900 dark:text-slate-100 font-mono tabular-nums">
                      {formatSize(stats.totalSizeBytes)}
                    </span>
                  </div>
                  <div className="p-3 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200/80 dark:border-slate-800">
                    <span className="text-[11px] text-slate-400 block mb-0.5">Boş Disk Alanı</span>
                    <span className="text-sm font-bold text-slate-900 dark:text-slate-100 font-mono tabular-nums">
                      {stats.diskFreeBytes !== undefined ? formatSize(stats.diskFreeBytes) : '—'}
                    </span>
                  </div>
                  <div className="p-3 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200/80 dark:border-slate-800">
                    <span className="text-[11px] text-slate-400 block mb-0.5">Depolama Motoru</span>
                    <span className="text-[11px] font-semibold text-slate-900 dark:text-slate-100 font-mono">
                      {sysInfo.storageAdapter}
                    </span>
                  </div>
                </div>
              )}

              {stats?.rootDir && (
                <div className="space-y-1.5">
                  <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <FolderTree className="w-3.5 h-3.5 text-slate-500" />
                    Gerçek Disk Yolları
                  </h4>
                  <div className="p-3 bg-slate-950 text-slate-300 rounded-lg font-mono text-[11px] space-y-1 border border-slate-800 break-all">
                    <div>Kök Dizin: {stats.rootDir}</div>
                    {stats.dbPath && <div className="text-slate-400">SQLite FTS5: {stats.dbPath}</div>}
                    <div className="text-sky-400">Manifest Sayısı: {stats.manifestCount}</div>
                  </div>
                </div>
              )}

              {/* Integrity Check */}
              <div className="p-4 bg-slate-50 dark:bg-slate-800/40 rounded-xl border border-slate-200/80 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <h5 className="font-semibold text-slate-900 dark:text-slate-100 text-xs flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-emerald-500" />
                      SHA-256 Veri Bütünlüğü Doğrulaması
                    </h5>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Diskteki manifest.json ve varlık dosyalarının SHA-256 hash özetlerini gerçek zamanlı yeniden hesaplar.
                    </p>
                  </div>
                  <button
                    onClick={handleRunIntegrityCheck}
                    disabled={checkingIntegrity}
                    className="py-1.5 px-3 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 rounded-lg text-xs font-medium hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors shrink-0 disabled:opacity-50"
                  >
                    {checkingIntegrity ? 'Taranıyor...' : 'Bütünlüğü Doğrula'}
                  </button>
                </div>

                {integrityResult && (
                  <div className="p-3 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800 text-[11px] space-y-1.5">
                    {hasIntegrityIssues ? (
                      <div className="flex items-center gap-1.5 text-amber-600 dark:text-amber-400 font-medium">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>
                          {integrityResult.checkedCount} öğe tarandı — {integrityResult.corruptedCount} bozuk/uyumsuz,{' '}
                          {integrityResult.missingFiles.length} eksik dosya bulundu ({integrityResult.durationMs} ms)
                        </span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium">
                        <CheckCircle className="w-3.5 h-3.5" />
                        <span>
                          {integrityResult.validCount}/{integrityResult.checkedCount} öğe disk üzerinde doğrulandı (
                          {integrityResult.durationMs} ms)
                        </span>
                      </div>
                    )}
                    {integrityResult.missingFiles.length > 0 && (
                      <div className="font-mono text-[10px] text-rose-500 space-y-0.5">
                        {integrityResult.missingFiles.map((f, i) => (
                          <div key={i}>· {f}</div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Duplicate Groups */}
              <div className="p-4 bg-slate-50 dark:bg-slate-800/40 rounded-xl border border-slate-200/80 dark:border-slate-800 space-y-2">
                <h5 className="font-semibold text-slate-900 dark:text-slate-100 text-xs">
                  Yinelenen İçerik Grupları ({duplicates.length})
                </h5>
                {duplicates.length === 0 ? (
                  <p className="text-[11px] text-slate-500">Aynı SHA-256 özetine sahip mükerrer kayıt bulunamadı.</p>
                ) : (
                  <div className="space-y-2">
                    {duplicates.map((g) => (
                      <div key={g.sha256} className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800">
                        <div className="font-mono text-[10px] text-slate-400 truncate">SHA-256: {g.sha256}</div>
                        <div className="text-[11px] text-slate-700 dark:text-slate-300 mt-1">
                          {g.items.map((it) => it.title).join(' · ')}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Manifest Reconstruction */}
              <div className="p-4 bg-slate-50 dark:bg-slate-800/40 rounded-xl border border-slate-200/80 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <h5 className="font-semibold text-slate-900 dark:text-slate-100 text-xs flex items-center gap-1.5">
                      <Database className="w-4 h-4 text-sky-500" />
                      Manifestlerden Kataloğu Sıfırdan Üret
                    </h5>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      catalog.db silinse bile diskteki Library/**/manifest.json dosyalarından SQLite FTS5 indeksini yeniden kurar.
                    </p>
                  </div>
                  <button
                    onClick={handleRebuildCatalog}
                    disabled={rebuildingCatalog}
                    className="py-1.5 px-3 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg text-xs font-medium transition-colors shrink-0 disabled:opacity-50"
                  >
                    {rebuildingCatalog ? 'Oluşturuluyor...' : 'Yeniden Üret'}
                  </button>
                </div>

                {rebuildStatus && (
                  <div className="p-3 bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-900 rounded-lg text-sky-800 dark:text-sky-300 text-[11px]">
                    {rebuildStatus}
                  </div>
                )}

                <div className="flex items-center justify-between gap-4 pt-3 border-t border-slate-200 dark:border-slate-800">
                  <div>
                    <p className="text-[11px] font-medium text-slate-800 dark:text-slate-200">
                      Yarım Kalan İçe Aktarma Kalıntılarını Temizle
                    </p>
                    <p className="text-[10px] text-slate-500">
                      Kesintiye uğramış .tmp_ ve .part geçici dosyalarını diskten güvenle kaldırır.
                    </p>
                  </div>
                  <button
                    onClick={handleCleanupTemp}
                    className="py-1 px-2.5 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg text-[11px] shrink-0"
                  >
                    Kalıntıları Temizle
                  </button>
                </div>
                {cleanupNote && (
                  <div className="text-[11px] text-emerald-600 dark:text-emerald-400">{cleanupNote}</div>
                )}
              </div>
            </>
          )}

          {activeTab === 'updates' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="font-semibold text-slate-900 dark:text-slate-100">
                    Yazılım & Oyun Sürüm Takibi (Update Watcher)
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    GitHub Releases, RSS/Atom veya resmi kaynaklardan yeni sürümleri denetler. Mevcut sürümlerin üzerine otomatik yazmaz.
                  </p>
                </div>
                <button
                  onClick={handleCheckUpdates}
                  disabled={checkingUpdates}
                  className="py-1.5 px-3 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 rounded-lg text-xs font-medium flex items-center gap-1.5 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdates ? 'animate-spin' : ''}`} />
                  <span>{checkingUpdates ? 'Denetleniyor...' : 'Güncellemeleri Denetle'}</span>
                </button>
              </div>

              {updateResults.length === 0 ? (
                <div className="p-6 text-center bg-slate-50 dark:bg-slate-800/30 rounded-xl text-slate-400">
                  Yazılım öğelerini kaynak depolarıyla karşılaştırmak için &quot;Güncellemeleri Denetle&quot;ye basın.
                </div>
              ) : (
                <div className="space-y-2">
                  {updateResults.map((u) => (
                    <div
                      key={u.itemId}
                      className="p-3 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 rounded-xl flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {u.title}
                        </p>
                        <p className="text-[11px] font-mono text-slate-500">
                          Yerel: v{u.currentVersion}
                          {u.latestVersion ? ` · Uzak: v${u.latestVersion}` : ''}
                          {u.sourceType ? ` · ${u.sourceType}` : ''}
                        </p>
                        {editingTrackingId === u.itemId ? (
                          <div className="flex gap-1.5 mt-1.5">
                            <input
                              type="url"
                              value={trackingUrlInput}
                              onChange={(e) => setTrackingUrlInput(e.target.value)}
                              placeholder="https://github.com/owner/repo"
                              className="flex-1 px-2 py-1 text-[11px] bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded"
                            />
                            <button
                              onClick={() => handleSaveTrackingUrl(u.itemId)}
                              className="px-2 py-1 text-[10px] bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 rounded"
                            >
                              Kaydet
                            </button>
                            <button
                              onClick={() => setEditingTrackingId(null)}
                              className="px-2 py-1 text-[10px] text-slate-500"
                            >
                              Vazgeç
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={() => {
                              setEditingTrackingId(u.itemId);
                              setTrackingUrlInput('');
                            }}
                            className="text-[10px] text-sky-600 dark:text-sky-400 hover:underline mt-0.5"
                          >
                            Kaynak URL düzenle
                          </button>
                        )}
                        {u.error && <p className="text-[11px] text-rose-500 mt-0.5">{u.error}</p>}
                      </div>
                      <span
                        className={`text-[11px] font-mono shrink-0 ${
                          u.status === 'update_available'
                            ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                            : u.status === 'up_to_date'
                            ? 'text-slate-500'
                            : 'text-amber-500'
                        }`}
                      >
                        {u.status === 'update_available'
                          ? 'Yeni Sürüm Var'
                          : u.status === 'up_to_date'
                          ? 'Güncel'
                          : u.status === 'rate_limited'
                          ? `Bekleyin (${u.retryAfterSeconds ?? 60}s)`
                          : u.status === 'no_source'
                          ? 'Kaynak URL Yok'
                          : 'Denetlenemedi'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'nearby' && nearbyStatus && (
            <div className="space-y-4">
              <div className="p-4 bg-slate-50 dark:bg-slate-800/40 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Wifi className="w-4 h-4 text-sky-500" />
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      Nearby Yerel Ağ Paylaşım Modu ({nearbyStatus.deviceName})
                    </span>
                  </div>
                  <select
                    value={nearbyStatus.mode}
                    onChange={(e) => handleNearbyMode(e.target.value as NearbyStatus['mode'])}
                    className="px-2.5 py-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-xs"
                  >
                    <option value="off">Kapalı</option>
                    <option value="read_only">Salt Okunur (Read-Only)</option>
                    <option value="sync">Eşitleme (Sync)</option>
                  </select>
                </div>

                {nearbyStatus.mode !== 'off' && (
                  <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <div>
                      <span className="text-[11px] text-slate-400 block mb-1">Yerel Ağ (LAN) Adresleri</span>
                      {nearbyStatus.lanUrls.length === 0 ? (
                        <span className="font-mono text-[11px] text-slate-500">
                          Harici IPv4 ağ arayüzü tespit edilemedi (yalnızca localhost).
                        </span>
                      ) : (
                        <div className="space-y-1">
                          {nearbyStatus.lanUrls.map((url) => (
                            <div key={url} className="flex items-center justify-between font-mono text-[11px] text-sky-500">
                              <span>{url}</span>
                              <button
                                onClick={() => navigator.clipboard.writeText(url)}
                                className="text-slate-400 hover:text-white"
                                title="Kopyala"
                              >
                                <Copy className="w-3 h-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800">
                      <div>
                        <span className="text-[11px] text-slate-400 block">Tek Kullanımlık Eşleştirme PIN</span>
                        <span className="font-mono text-sm font-bold text-slate-900 dark:text-slate-100 tracking-widest">
                          {nearbyStatus.pairingPin || 'Üretilmedi'}
                        </span>
                      </div>
                      <button
                        onClick={handleGeneratePin}
                        className="px-2.5 py-1 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 rounded text-[11px] flex items-center gap-1"
                      >
                        <KeyRound className="w-3 h-3" />
                        <span>PIN Üret</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Paired Devices */}
              <div className="p-4 bg-slate-50 dark:bg-slate-800/40 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
                <h5 className="font-semibold text-slate-900 dark:text-slate-100">
                  Eşleştirilmiş Cihazlar ({nearbyStatus.pairedDevices.length})
                </h5>
                {nearbyStatus.pairedDevices.length === 0 ? (
                  <p className="text-[11px] text-slate-500">Henüz eşleştirilmiş yerel cihaz yok.</p>
                ) : (
                  nearbyStatus.pairedDevices.map((dev) => (
                    <div
                      key={dev.deviceId}
                      className="flex items-center justify-between p-2 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800"
                    >
                      <div>
                        <span className="font-medium text-slate-900 dark:text-slate-100 block">
                          {dev.deviceName}
                        </span>
                        <span className="text-[10px] font-mono text-slate-400">
                          {dev.permissions} · {new Date(dev.pairedAt).toLocaleString()}
                        </span>
                      </div>
                      <button
                        onClick={() => handleRevokeDevice(dev.deviceId)}
                        className="p-1 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950 rounded"
                        title="Erişimi İptal Et"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>

              {/* Transfer Requests & Progress */}
              {nearbyStatus.transfers && nearbyStatus.transfers.length > 0 && (
                <div className="p-4 bg-slate-50 dark:bg-slate-800/40 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
                  <h5 className="font-semibold text-slate-900 dark:text-slate-100">
                    Aktarım İstekleri & Geçmiş ({nearbyStatus.transfers.length})
                  </h5>
                  {nearbyStatus.transfers.slice(0, 10).map((t) => (
                    <div
                      key={t.transferId}
                      className="p-2.5 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-medium text-slate-900 dark:text-slate-100 block truncate">
                            {t.itemTitle}
                          </span>
                          <span className="text-[10px] font-mono text-slate-400">
                            {t.peerName} · {t.status} · {t.conflictPolicy} · {t.progressPercent}%
                          </span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {t.status === 'awaiting_approval' && (
                            <>
                              <button
                                onClick={() => handleTransferAction(t.transferId, 'approve', 'keep_both')}
                                className="px-2 py-0.5 bg-emerald-600 text-white rounded text-[10px]"
                              >
                                Onayla
                              </button>
                              <button
                                onClick={() => handleTransferAction(t.transferId, 'reject')}
                                className="px-2 py-0.5 bg-rose-600 text-white rounded text-[10px]"
                              >
                                Reddet
                              </button>
                            </>
                          )}
                          {t.status === 'transferring' && (
                            <button
                              onClick={() => handleTransferAction(t.transferId, 'cancel')}
                              className="px-2 py-0.5 border border-rose-500 text-rose-500 rounded text-[10px]"
                            >
                              İptal
                            </button>
                          )}
                        </div>
                      </div>
                      {t.error && <p className="text-[10px] text-rose-500">{t.error}</p>}
                    </div>
                  ))}
                </div>
              )}

              {/* Honest Transport Capability Table */}
              <div className="p-3 bg-slate-50 dark:bg-slate-800/30 rounded-xl border border-slate-200 dark:border-slate-800 text-[11px] space-y-1">
                <div>
                  <span className="font-semibold">LAN HTTP:</span> {nearbyStatus.transports.lanHttp.note}
                </div>
                <div className="text-slate-500">
                  <span className="font-semibold">Wi-Fi Direct:</span> {nearbyStatus.transports.wifiDirect.note}
                </div>
                <div className="text-slate-500">
                  <span className="font-semibold">Bluetooth:</span> {nearbyStatus.transports.bluetooth.note}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
