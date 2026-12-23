import React, { useEffect, useState } from 'react';
import {
  X,
  Download,
  Link,
  Upload,
  FileCode,
  Check,
  AlertCircle,
  Video,
  ListChecks,
  Image as ImageIcon,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  RefreshCw,
} from 'lucide-react';
import { ContentCategory } from '../../core/types/archive';
import {
  ImportQueueJob,
  universalImporter,
  WikiInspectResult,
  YtDlpStatus,
} from '../../core/importer/universalImporter';

import {
  backendServices,
  type StockPhotoResult,
  type StockProviderId,
  type StockProviderStatus,
} from '../../core/services';

interface UniversalImporterModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImportComplete: () => void;
}

type ImporterTab = 'url' | 'file' | 'xml' | 'youtube' | 'stock' | 'queue';

export const UniversalImporterModal: React.FC<UniversalImporterModalProps> = ({
  isOpen,
  onClose,
  onImportComplete,
}) => {
  const [activeTab, setActiveTab] = useState<ImporterTab>('url');
  const [urlInput, setUrlInput] = useState('');
  const [addToQueue, setAddToQueue] = useState(false);
  const [titleInput, setTitleInput] = useState('');
  const [categoryInput, setCategoryInput] = useState<ContentCategory>('web');
  const [tagsInput, setTagsInput] = useState('');

  // File / ZIP
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  // Wiki XML
  const [xmlInput, setXmlInput] = useState('');
  const [wikiInspect, setWikiInspect] = useState<WikiInspectResult | null>(null);
  const [wikiMode, setWikiMode] = useState<'full' | 'selective' | 'category'>('full');
  const [selectedWikiTitles, setSelectedWikiTitles] = useState<string[]>([]);
  const [targetWikiCategory, setTargetWikiCategory] = useState('');
  const [duplicatePolicy, setDuplicatePolicy] = useState<'skip' | 'update'>('skip');

  // YouTube yt-dlp
  const [ytStatus, setYtStatus] = useState<YtDlpStatus | null>(null);
  const [ytUrl, setYtUrl] = useState('');
  const [ytMode, setYtMode] = useState<'video' | 'audio' | 'metadata_only' | 'comments_only'>('video');
  const [ytFormat, setYtFormat] = useState('best');
  const [ytDownloadThumb, setYtDownloadThumb] = useState(true);
  const [ytDownloadSubs, setYtDownloadSubs] = useState(true);
  const [ytIncludeAutoSubs, setYtIncludeAutoSubs] = useState(false);
  const [ytDownloadComments, setYtDownloadComments] = useState(true);
  const [ytIncludeReplies, setYtIncludeReplies] = useState(true);
  const [ytCommentLimit, setYtCommentLimit] = useState(100);
  const [ytUpdateOutput, setYtUpdateOutput] = useState<string | null>(null);

  // Stock Photo Providers
  const [stockProviders, setStockProviders] = useState<StockProviderStatus[]>([]);
  const [selectedStockProvider, setSelectedStockProvider] = useState<StockProviderId>('unsplash');
  const [stockQuery, setStockQuery] = useState('');
  const [stockResults, setStockResults] = useState<StockPhotoResult[]>([]);
  const [stockMessage, setStockMessage] = useState<string | null>(null);

  // Queue
  const [queueJobs, setQueueJobs] = useState<ImportQueueJob[]>([]);

  const [isProcessing, setIsProcessing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg('');
    setSuccessMsg('');
    setWarnings([]);

    if (activeTab === 'youtube') {
      universalImporter
        .getYtDlpStatus()
        .then(setYtStatus)
        .catch((err) => setErrorMsg(err instanceof Error ? err.message : String(err)));
    } else if (activeTab === 'stock') {
      backendServices.mediaProviders
        .listProviders()
        .then(setStockProviders)
        .catch(() => {});
    } else if (activeTab === 'queue') {
      universalImporter.listQueue().then(setQueueJobs);
      const timer = setInterval(() => {
        universalImporter.listQueue().then(setQueueJobs);
      }, 1500);
      return () => clearInterval(timer);
    }
  }, [isOpen, activeTab]);

  if (!isOpen) return null;

  const parseTags = () =>
    tagsInput
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);

  const handleXmlFileLoad = async (file: File) => {
    const txt = await file.text();
    setXmlInput(txt);
    setWikiInspect(null);
  };

  const handleInspectWiki = async () => {
    setIsProcessing(true);
    setErrorMsg('');
    try {
      const res = await universalImporter.inspectWikiXml(xmlInput);
      setWikiInspect(res);
      if (res.pages) {
        setSelectedWikiTitles(res.pages.map((p) => p.title));
      }
      if (res.categories && res.categories.length > 0) {
        setTargetWikiCategory(res.categories[0]);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsProcessing(false);
    }
  };

  const handleStockSearch = async () => {
    setIsProcessing(true);
    setErrorMsg('');
    setStockMessage(null);
    try {
      const data = await backendServices.mediaProviders.search(selectedStockProvider, stockQuery);
      setStockResults(data.results || []);
      if (data.message) setStockMessage(data.message);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsProcessing(false);
    }
  };

  const handleImportStockPhoto = async (photo: StockPhotoResult) => {
    setIsProcessing(true);
    setErrorMsg('');
    try {
      await universalImporter.importUrl(photo.downloadUrl, {
        title: photo.title,
        category: 'media',
        tags: ['stock', photo.provider, ...parseTags()],
      });
      setSuccessMsg(`"${photo.title}" medya kütüphanesine indirildi.`);
      onImportComplete();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsProcessing(false);
    }
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsProcessing(true);
    setErrorMsg('');
    setSuccessMsg('');
    setWarnings([]);

    try {
      const tags = parseTags();

      if (activeTab === 'url') {
        if (!urlInput.trim()) throw new Error('Lütfen geçerli bir URL adresi girin.');
        const res = await universalImporter.importUrl(urlInput.trim(), {
          title: titleInput.trim() || undefined,
          category: categoryInput,
          tags,
          queued: addToQueue,
        });
        if (res.job) {
          setSuccessMsg(`Kuyruğa eklendi (${res.job.jobId}). Kuyruk sekmesinden izleyebilirsiniz.`);
          setActiveTab('queue');
        } else {
          setWarnings(res.warnings || []);
          setSuccessMsg(`${res.items?.length || 1} öğe diske kaydedildi ve indekslendi.`);
          onImportComplete();
        }
      } else if (activeTab === 'file') {
        if (!selectedFile) throw new Error('Lütfen içe aktarılacak bir dosya seçin.');
        const res = await universalImporter.importFile(selectedFile, {
          title: titleInput.trim() || undefined,
          category: categoryInput,
          tags,
        });
        setWarnings(res.warnings || []);
        setSuccessMsg(`${res.items.length} öğe arşivlendi ve SHA-256 ile doğrulandı.`);
        onImportComplete();
      } else if (activeTab === 'xml') {
        if (!xmlInput.trim()) throw new Error('Lütfen MediaWiki XML dökümü girin veya dosya yükleyin.');
        const res = await universalImporter.importWikiXml(xmlInput.trim(), {
          mode: wikiMode,
          selectedTitles: wikiMode === 'selective' ? selectedWikiTitles : undefined,
          targetCategory: wikiMode === 'category' ? targetWikiCategory : undefined,
          duplicatePolicy,
        });
        setWarnings(res.warnings || []);
        setSuccessMsg(`${res.items.length} Wiki sayfası içe aktarıldı.`);
        onImportComplete();
      } else if (activeTab === 'youtube') {
        if (!ytUrl.trim()) throw new Error('Lütfen geçerli bir YouTube URL adresi girin.');
        const res = await universalImporter.archiveYouTube({
          url: ytUrl.trim(),
          mode: ytMode,
          format: ytFormat,
          downloadThumbnail: ytDownloadThumb,
          downloadSubtitles: ytDownloadSubs,
          includeAutoSubtitles: ytIncludeAutoSubs,
          downloadComments: ytDownloadComments,
          includeReplies: ytIncludeReplies,
          commentLimit: ytCommentLimit,
          tags,
        });
        setWarnings(res.warnings || []);
        setSuccessMsg(`"${res.item.title}" YouTube arşivi tamamlandı.`);
        onImportComplete();
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'İçe aktarma sırasında hata oluştu.');
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 bg-slate-100 dark:bg-slate-800 rounded-lg text-slate-800 dark:text-slate-200">
              <Download className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Universal Importer
              </h3>
              <p className="text-[11px] text-slate-500 font-mono">
                Detector → Handler → Normalizer → Manifest & SQLite FTS5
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

        {/* Tab switchers */}
        <div className="flex border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-xs font-medium overflow-x-auto shrink-0">
          {(
            [
              ['url', 'URL', Link],
              ['file', 'Dosya / ZIP', Upload],
              ['xml', 'Wiki XML', FileCode],
              ['youtube', 'YouTube (yt-dlp)', Video],
              ['stock', 'Stok Medya', ImageIcon],
              ['queue', 'Kuyruk', ListChecks],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`px-3.5 py-2.5 flex items-center justify-center gap-1.5 border-b-2 whitespace-nowrap transition-colors ${
                activeTab === id
                  ? 'border-slate-900 dark:border-slate-100 text-slate-900 dark:text-white font-semibold'
                  : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 text-xs space-y-4">
          {errorMsg && (
            <div className="p-3 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 rounded-lg text-rose-700 dark:text-rose-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 rounded-lg text-emerald-700 dark:text-emerald-300 flex items-start gap-2">
              <Check className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {warnings.length > 0 && (
            <div className="p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 rounded-lg text-amber-800 dark:text-amber-300 space-y-1">
              <span className="font-semibold block">İçe Aktarma Uyarıları:</span>
              {warnings.map((w, i) => (
                <p key={i} className="text-[11px]">
                  · {w}
                </p>
              ))}
            </div>
          )}

          {activeTab === 'queue' ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-700 dark:text-slate-300">
                  Aktif ve Geçmiş İndirme / İçe Aktarma Görevleri
                </span>
                <button
                  type="button"
                  onClick={() => universalImporter.listQueue().then(setQueueJobs)}
                  className="text-sky-600 hover:underline flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Yenile</span>
                </button>
              </div>
              {queueJobs.length === 0 ? (
                <div className="p-6 text-center bg-slate-50 dark:bg-slate-800/30 rounded-xl text-slate-400">
                  Kuyrukta bekleyen görev bulunmuyor.
                </div>
              ) : (
                queueJobs.map((job) => (
                  <div
                    key={job.jobId}
                    className="p-3.5 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 rounded-xl space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="truncate">
                        <span className="font-semibold text-slate-900 dark:text-slate-100 block truncate">
                          {job.title}
                        </span>
                        <span className="text-[11px] font-mono text-slate-400">
                          {job.status.toUpperCase()} · {job.stage} · {job.progressPercent}%
                          {job.downloadedBytes && job.downloadedBytes > 0
                            ? ` · ${(job.downloadedBytes / 1024).toFixed(1)} KB`
                            : ''}
                          {job.totalBytes
                            ? ` / ${(job.totalBytes / 1024).toFixed(1)} KB`
                            : ''}
                          {job.speedBytesPerSec && job.speedBytesPerSec > 0
                            ? ` · ${(job.speedBytesPerSec / 1024).toFixed(1)} KB/s`
                            : ''}
                        </span>
                        {job.failedStage && (
                          <span className="text-[10px] font-mono text-rose-400 block">
                            Hata aşaması: {job.failedStage}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {job.status === 'running' || job.status === 'queued' ? (
                          <button
                            type="button"
                            onClick={() =>
                              universalImporter.controlQueueJob(job.jobId, 'pause').then(() =>
                                universalImporter.listQueue().then(setQueueJobs)
                              )
                            }
                            className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700"
                            title="Duraklat"
                          >
                            <Pause className="w-3.5 h-3.5" />
                          </button>
                        ) : null}
                        {job.status === 'paused' && job.canResume !== false && (
                          <button
                            type="button"
                            onClick={() =>
                              universalImporter.controlQueueJob(job.jobId, 'resume').then(() =>
                                universalImporter.listQueue().then(setQueueJobs)
                              )
                            }
                            className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700"
                            title="Devam Et"
                          >
                            <Play className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {(job.status === 'failed' || job.status === 'cancelled') && job.canResume !== false && (
                          <button
                            type="button"
                            onClick={() =>
                              universalImporter.controlQueueJob(job.jobId, 'retry').then(() =>
                                universalImporter.listQueue().then(setQueueJobs)
                              )
                            }
                            className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700"
                            title="Yeniden Dene"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {job.status !== 'completed' && job.status !== 'cancelled' && (
                          <button
                            type="button"
                            onClick={() =>
                              universalImporter.controlQueueJob(job.jobId, 'cancel').then(() =>
                                universalImporter.listQueue().then(setQueueJobs)
                              )
                            }
                            className="p-1.5 rounded text-rose-500 hover:bg-rose-100 dark:hover:bg-rose-950"
                            title="İptal Et"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="w-full h-1.5 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-sky-500 transition-all"
                        style={{ width: `${job.progressPercent}%` }}
                      />
                    </div>
                    {job.error && <p className="text-[11px] text-rose-500">{job.error}</p>}
                  </div>
                ))
              )}
            </div>
          ) : activeTab === 'stock' ? (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-2">
                {(['unsplash', 'pexels', 'pixabay'] as const).map((prov) => {
                  const status = stockProviders.find((p) => p.provider === prov);
                  return (
                    <button
                      key={prov}
                      type="button"
                      onClick={() => setSelectedStockProvider(prov)}
                      className={`p-2.5 rounded-lg border text-left transition-colors ${
                        selectedStockProvider === prov
                          ? 'border-slate-900 dark:border-slate-100 bg-slate-100 dark:bg-slate-800'
                          : 'border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      <span className="font-semibold capitalize block text-slate-900 dark:text-slate-100">
                        {prov}
                      </span>
                      <span className="text-[10px] font-mono text-slate-500">
                        {status?.configured ? 'API Anahtarı Hazır' : 'Anahtar Yapılandırılmamış'}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={stockQuery}
                  onChange={(e) => setStockQuery(e.target.value)}
                  placeholder="Stok fotoğraf ara (örn: mountain, architecture)..."
                  className="flex-1 px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
                <button
                  type="button"
                  onClick={handleStockSearch}
                  disabled={isProcessing}
                  className="px-4 py-2 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 rounded-lg font-medium disabled:opacity-50"
                >
                  Ara
                </button>
              </div>

              {stockMessage && (
                <div className="p-3 bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-600 dark:text-slate-300">
                  {stockMessage}
                </div>
              )}

              {stockResults.length > 0 && (
                <div className="grid grid-cols-2 gap-3">
                  {stockResults.map((photo) => (
                    <div
                      key={`${photo.provider}-${photo.id}`}
                      className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-slate-50 dark:bg-slate-800/30"
                    >
                      {photo.thumbnailUrl && (
                        <img
                          src={photo.thumbnailUrl}
                          alt={photo.title}
                          className="w-full h-28 object-cover"
                        />
                      )}
                      <div className="p-2.5 space-y-1">
                        <p className="font-medium text-slate-900 dark:text-slate-100 truncate">
                          {photo.title}
                        </p>
                        <p className="text-[10px] text-slate-500 truncate">
                          {photo.author} · {photo.license}
                        </p>
                        <button
                          type="button"
                          onClick={() => handleImportStockPhoto(photo)}
                          className="mt-1 w-full py-1 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 rounded text-[11px] font-medium"
                        >
                          Arşive İndir
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={handleImport} className="space-y-4">
              {activeTab === 'url' && (
                <div className="space-y-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Kaynak Web URL
                    </label>
                    <input
                      type="url"
                      value={urlInput}
                      onChange={(e) => setUrlInput(e.target.value)}
                      placeholder="https://example.com/article"
                      className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                    <p className="text-[10px] text-slate-400 mt-1">
                      SSRF korumalı sunucu indirmesi; harici alt kaynaklar eksikse uyarı raporlanır.
                    </p>
                  </div>
                  <label className="flex items-center gap-2 text-slate-600 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={addToQueue}
                      onChange={(e) => setAddToQueue(e.target.checked)}
                    />
                    <span>Arka plan kuyruğuna (Import Queue) ekle</span>
                  </label>
                </div>
              )}

              {activeTab === 'file' && (
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Yerel Dosya veya ZIP Arşivi Seçin
                  </label>
                  <input
                    type="file"
                    onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                    className="w-full text-xs text-slate-500 file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-slate-900 file:text-white dark:file:bg-slate-100 dark:file:text-slate-900 cursor-pointer"
                  />
                  <p className="text-[10px] text-slate-400 mt-1">
                    ZIP ve TAR/TAR.GZ arşivleri path traversal, symlink ve boyut bombası denetiminden geçirilerek açılır.
                  </p>
                </div>
              )}

              {activeTab === 'xml' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                      MediaWiki XML Dökümü
                    </label>
                    <input
                      type="file"
                      accept=".xml"
                      onChange={(e) => e.target.files?.[0] && handleXmlFileLoad(e.target.files[0])}
                      className="text-[11px] text-slate-500"
                    />
                  </div>
                  <textarea
                    rows={4}
                    value={xmlInput}
                    onChange={(e) => {
                      setXmlInput(e.target.value);
                      setWikiInspect(null);
                    }}
                    placeholder="<mediawiki><siteinfo><sitename>Wiki</sitename></siteinfo><page>...</page></mediawiki>"
                    className="w-full px-3 py-2 font-mono text-[11px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={handleInspectWiki}
                      disabled={!xmlInput.trim() || isProcessing}
                      className="px-3 py-1.5 border border-slate-300 dark:border-slate-700 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                    >
                      XML Analiz Et (Önizle)
                    </button>
                    <select
                      value={duplicatePolicy}
                      onChange={(e) => setDuplicatePolicy(e.target.value as 'skip' | 'update')}
                      className="px-2 py-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
                    >
                      <option value="skip">Yinelenenleri Atla</option>
                      <option value="update">Yeni Sürüm Olarak Güncelle</option>
                    </select>
                  </div>

                  {wikiInspect && wikiInspect.valid && (
                    <div className="p-3 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 rounded-xl space-y-2">
                      <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300">
                        Site: {wikiInspect.siteInfo?.siteName || 'MediaWiki'} · {wikiInspect.pageCount} sayfa
                      </div>
                      <div className="flex gap-2">
                        {(['full', 'selective', 'category'] as const).map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setWikiMode(m)}
                            className={`px-2 py-1 rounded border text-[11px] ${
                              wikiMode === m
                                ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 border-transparent'
                                : 'border-slate-300 dark:border-slate-700'
                            }`}
                          >
                            {m === 'full' ? 'Tam İçe Aktar' : m === 'selective' ? 'Sayfa Seç' : 'Kategoriye Göre'}
                          </button>
                        ))}
                      </div>
                      {wikiMode === 'category' && wikiInspect.categories && (
                        <select
                          value={targetWikiCategory}
                          onChange={(e) => setTargetWikiCategory(e.target.value)}
                          className="w-full px-2 py-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded"
                        >
                          {wikiInspect.categories.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      )}
                      {wikiMode === 'selective' && wikiInspect.pages && (
                        <div className="max-h-28 overflow-y-auto space-y-1">
                          {wikiInspect.pages.map((p) => (
                            <label key={p.title} className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={selectedWikiTitles.includes(p.title)}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedWikiTitles([...selectedWikiTitles, p.title]);
                                  } else {
                                    setSelectedWikiTitles(selectedWikiTitles.filter((t) => t !== p.title));
                                  }
                                }}
                              />
                              <span className="truncate">{p.title}</span>
                              <span className="text-[10px] text-slate-400 font-mono">
                                ({p.linksCount} link, {p.mediaCount} medya)
                              </span>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {activeTab === 'youtube' && (
                <div className="space-y-3">
                  {ytStatus && (
                    <div
                      className={`p-3 rounded-lg border text-[11px] ${
                        ytStatus.installed
                          ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
                          : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold">
                          {ytStatus.installed
                            ? `yt-dlp hazır (${ytStatus.version})`
                            : 'yt-dlp sistemde bulunamadı'}
                        </span>
                        {ytStatus.installed && (
                          <button
                            type="button"
                            onClick={async () => {
                              const r = await universalImporter.updateYtDlp();
                              setYtUpdateOutput(r.output);
                            }}
                            className="underline"
                          >
                            yt-dlp Güncelle
                          </button>
                        )}
                      </div>
                      <p className="mt-1">{ytStatus.guidance}</p>
                      {ytUpdateOutput && <p className="mt-1 font-mono">{ytUpdateOutput}</p>}
                    </div>
                  )}

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      YouTube Video / Shorts URL
                    </label>
                    <input
                      type="url"
                      value={ytUrl}
                      onChange={(e) => setYtUrl(e.target.value)}
                      placeholder="https://www.youtube.com/watch?v=..."
                      className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[11px] font-medium mb-1">Arşiv Modu</label>
                      <select
                        value={ytMode}
                        onChange={(e) =>
                          setYtMode(
                            e.target.value as 'video' | 'audio' | 'metadata_only' | 'comments_only'
                          )
                        }
                        className="w-full px-2 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
                      >
                        <option value="video">Video + Üstveri</option>
                        <option value="audio">Yalnızca Ses</option>
                        <option value="metadata_only">Yalnızca Üstveri</option>
                        <option value="comments_only">Yalnızca Yorumlar</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium mb-1">Format</label>
                      <select
                        value={ytFormat}
                        onChange={(e) => setYtFormat(e.target.value)}
                        className="w-full px-2 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
                      >
                        <option value="best">En İyi Kalite</option>
                        <option value="mp4">MP4</option>
                        <option value="mp3">MP3 / Ses</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium mb-1">Yorum Limiti</label>
                      <input
                        type="number"
                        min={1}
                        max={2000}
                        value={ytCommentLimit}
                        onChange={(e) => setYtCommentLimit(Number(e.target.value) || 100)}
                        className="w-full px-2 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={ytDownloadThumb}
                        onChange={(e) => setYtDownloadThumb(e.target.checked)}
                      />
                      <span>Kapak görseli (thumbnail)</span>
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={ytDownloadSubs}
                        onChange={(e) => setYtDownloadSubs(e.target.checked)}
                      />
                      <span>Altyazılar (.vtt)</span>
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={ytIncludeAutoSubs}
                        onChange={(e) => setYtIncludeAutoSubs(e.target.checked)}
                      />
                      <span>Otomatik altyazılar</span>
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={ytDownloadComments}
                        onChange={(e) => setYtDownloadComments(e.target.checked)}
                      />
                      <span>Yorumları arşivle (FTS5)</span>
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={ytIncludeReplies}
                        onChange={(e) => setYtIncludeReplies(e.target.checked)}
                      />
                      <span>Yorum yanıtlarını dahil et</span>
                    </label>
                  </div>
                </div>
              )}

              {/* Common optional metadata overrides */}
              {(activeTab === 'url' || activeTab === 'file') && (
                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Özel Başlık (İsteğe Bağlı)
                    </label>
                    <input
                      type="text"
                      value={titleInput}
                      onChange={(e) => setTitleInput(e.target.value)}
                      placeholder="Otomatik tespit edilir"
                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Kategori
                    </label>
                    <select
                      value={categoryInput}
                      onChange={(e) => setCategoryInput(e.target.value as ContentCategory)}
                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    >
                      <option value="web">Web</option>
                      <option value="media">Medya</option>
                      <option value="software">Yazılım & Oyun</option>
                      <option value="documents">Belgeler</option>
                    </select>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Etiketler (Virgülle ayırın)
                </label>
                <input
                  type="text"
                  value={tagsInput}
                  onChange={(e) => setTagsInput(e.target.value)}
                  placeholder="wiki, rehber, offline"
                  className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors"
                >
                  Kapat
                </button>
                <button
                  type="submit"
                  disabled={isProcessing || (activeTab === 'youtube' && ytStatus?.installed === false)}
                  className="px-4 py-1.5 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 rounded-lg text-xs font-medium hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors disabled:opacity-50"
                >
                  {isProcessing ? 'İşleniyor...' : 'Kütüphaneye Ekle'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
