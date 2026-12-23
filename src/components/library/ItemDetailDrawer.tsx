import React, { useEffect, useState } from 'react';
import {
  X,
  Star,
  Copy,
  Check,
  ExternalLink,
  ShieldCheck,
  Gamepad2,
  Share2,
  Trash2,
  Download,
  Edit3,
  MessageSquare,
  AlertTriangle,
} from 'lucide-react';
import { ArchiveItem } from '../../core/types/archive';
import { ManifestStore } from '../../core/storage/manifestStore';
import { storageEngine } from '../../core/storage/storageEngine';
import { backendServices, type YouTubeComment } from '../../core/services';

interface ItemDetailDrawerProps {
  item: ArchiveItem | null;
  onClose: () => void;
  onToggleFavorite: (id: string) => void;
  onDeleteItem: (id: string) => Promise<void> | void;
  onLaunchGame: (item: ArchiveItem) => void;
  onNavigateToItem: (id: string) => void;
  onItemUpdated?: (updated: ArchiveItem) => void;
}

export const ItemDetailDrawer: React.FC<ItemDetailDrawerProps> = ({
  item,
  onClose,
  onToggleFavorite,
  onDeleteItem,
  onLaunchGame,
  onNavigateToItem,
  onItemUpdated,
}) => {
  const [copiedHash, setCopiedHash] = useState(false);
  const [copiedManifest, setCopiedManifest] = useState(false);
  const [activeTab, setActiveTab] = useState<'preview' | 'manifest' | 'relations' | 'comments'>('preview');

  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);

  const [comments, setComments] = useState<YouTubeComment[]>([]);
  const [loadingComments, setLoadingComments] = useState(false);

  useEffect(() => {
    setConfirmingDelete(false);
    setDeleting(false);
    setIsEditing(false);
    setMetaError(null);
    setActiveTab('preview');
    if (item) {
      setEditTitle(item.title);
      setEditTags((item.metadata.tags || []).join(', '));
      setEditNotes(item.metadata.notes || '');
      setComments([]);
    }
  }, [item]);

  useEffect(() => {
    if (!item || activeTab !== 'comments') return;
    setLoadingComments(true);
    backendServices.youtube
      .getComments(item.id)
      .then((list) => {
        setComments(list);
      })
      .catch(() => setComments([]))
      .finally(() => setLoadingComments(false));
  }, [item, activeTab]);

  if (!item) return null;

  const isGame = item.subCategory === 'web_game' || item.subCategory === 'game';
  const isYouTube =
    item.subCategory === 'video' ||
    (item.metadata.tags || []).includes('youtube') ||
    (item.source.domain || '').includes('youtube');
  const manifestJson = ManifestStore.serialize(item);

  const handleCopyHash = () => {
    if (item.content.sha256) {
      navigator.clipboard.writeText(item.content.sha256);
      setCopiedHash(true);
      setTimeout(() => setCopiedHash(false), 2000);
    }
  };

  const handleCopyManifest = () => {
    navigator.clipboard.writeText(manifestJson);
    setCopiedManifest(true);
    setTimeout(() => setCopiedManifest(false), 2000);
  };

  const handleDownloadPortable = async () => {
    try {
      const bundle = await storageEngine.exportPortableBundle(item.id);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `offlineweb-${item.id}.manifest.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setMetaError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveMetadata = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingMeta(true);
    setMetaError(null);
    try {
      const parsedTags = editTags
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      const updated = await storageEngine.updateItemMetadata(item.id, {
        title: editTitle.trim() || item.title,
        tags: parsedTags,
        notes: editNotes,
      });
      setIsEditing(false);
      onItemUpdated?.(updated);
    } catch (err) {
      setMetaError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingMeta(false);
    }
  };

  const handleConfirmDelete = async () => {
    setDeleting(true);
    try {
      await onDeleteItem(item.id);
      setConfirmingDelete(false);
    } catch (err) {
      setMetaError(err instanceof Error ? err.message : String(err));
      setDeleting(false);
    }
  };

  const formatSize = (bytes: number) => {
    if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${bytes} B`;
  };

  const topComments = comments.filter((c) => !c.parentId || c.parentId === 'root');
  const repliesByParent = new Map<string, YouTubeComment[]>();
  for (const c of comments) {
    if (c.parentId && c.parentId !== 'root') {
      const arr = repliesByParent.get(c.parentId) || [];
      arr.push(c);
      repliesByParent.set(c.parentId, arr);
    }
  }

  return (
    <div className="fixed inset-y-0 right-0 w-full sm:w-[520px] bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl z-40 flex flex-col">
      {/* Top Bar */}
      <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2 text-xs text-slate-500 font-mono truncate">
          <span>{item.category.toUpperCase()}</span>
          <span>·</span>
          <span>{item.subCategory}</span>
          {item.metadata.version && (
            <>
              <span>·</span>
              <span>v{item.metadata.version}</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setIsEditing((prev) => !prev)}
            className={`p-1.5 rounded-lg transition-colors ${
              isEditing
                ? 'bg-slate-200 dark:bg-slate-800 text-slate-900 dark:text-white'
                : 'text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
            title="Üstveri & Notları Düzenle"
          >
            <Edit3 className="w-4 h-4" />
          </button>

          <button
            onClick={() => onToggleFavorite(item.id)}
            className="p-1.5 text-slate-400 hover:text-amber-500 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            title="Favori"
          >
            <Star
              className={`w-4 h-4 ${
                item.metadata.isFavorite ? 'fill-amber-400 text-amber-400' : ''
              }`}
            />
          </button>

          <button
            onClick={() => setConfirmingDelete(true)}
            className="p-1.5 text-slate-400 hover:text-rose-500 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            title="Arşivden Sil"
          >
            <Trash2 className="w-4 h-4" />
          </button>

          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-900 dark:hover:text-white rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Explicit Delete Confirmation Banner */}
      {confirmingDelete && (
        <div className="p-4 bg-rose-50 dark:bg-rose-950/50 border-b border-rose-200 dark:border-rose-900 text-xs space-y-2.5">
          <div className="flex items-start gap-2 text-rose-800 dark:text-rose-200">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-500" />
            <div>
              <p className="font-semibold">Bu içeriği kalıcı olarak silmek istiyor musunuz?</p>
              <p className="text-[11px] text-rose-700 dark:text-rose-300 mt-0.5">
                Diskteki manifest.json, arşiv dosyaları ve SQLite FTS5 indeksi silinecektir.
              </p>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              onClick={() => setConfirmingDelete(false)}
              disabled={deleting}
              className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800"
            >
              Vazgeç
            </button>
            <button
              onClick={handleConfirmDelete}
              disabled={deleting}
              className="px-3 py-1 rounded-md bg-rose-600 hover:bg-rose-500 text-white font-medium disabled:opacity-50"
            >
              {deleting ? 'Siliniyor...' : 'Evet, Kalıcı Olarak Sil'}
            </button>
          </div>
        </div>
      )}

      {/* Item Headline */}
      <div className="p-6 border-b border-slate-100 dark:border-slate-800/80">
        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 leading-snug mb-2">
          {item.title}
        </h2>
        {item.summary && (
          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
            {item.summary}
          </p>
        )}

        {isGame && (
          <button
            onClick={() => onLaunchGame(item)}
            className="mt-4 w-full py-2 px-4 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-semibold flex items-center justify-center gap-2 transition-colors shadow-xs"
          >
            <Gamepad2 className="w-4 h-4" />
            <span>Web Game Player ile Başlat</span>
          </button>
        )}
      </div>

      {/* Segmented View Tabs */}
      <div className="flex items-center px-6 border-b border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50 text-xs font-medium text-slate-600 dark:text-slate-400">
        <button
          onClick={() => setActiveTab('preview')}
          className={`py-2.5 px-3 border-b-2 transition-colors ${
            activeTab === 'preview'
              ? 'border-slate-900 dark:border-slate-100 text-slate-900 dark:text-white font-semibold'
              : 'border-transparent hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          Önizleme
        </button>
        <button
          onClick={() => setActiveTab('manifest')}
          className={`py-2.5 px-3 border-b-2 transition-colors ${
            activeTab === 'manifest'
              ? 'border-slate-900 dark:border-slate-100 text-slate-900 dark:text-white font-semibold'
              : 'border-transparent hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          Manifest & Hash
        </button>
        <button
          onClick={() => setActiveTab('relations')}
          className={`py-2.5 px-3 border-b-2 transition-colors ${
            activeTab === 'relations'
              ? 'border-slate-900 dark:border-slate-100 text-slate-900 dark:text-white font-semibold'
              : 'border-transparent hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          İlişkiler ({item.relations?.length || 0})
        </button>
        {isYouTube && (
          <button
            onClick={() => setActiveTab('comments')}
            className={`py-2.5 px-3 border-b-2 transition-colors flex items-center gap-1 ${
              activeTab === 'comments'
                ? 'border-slate-900 dark:border-slate-100 text-slate-900 dark:text-white font-semibold'
                : 'border-transparent hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <MessageSquare className="w-3 h-3" />
            <span>Yorumlar</span>
          </button>
        )}
      </div>

      {/* Tab Content */}
      <div className="flex-1 overflow-y-auto p-6 space-y-6 text-xs text-slate-600 dark:text-slate-400">
        {metaError && (
          <div className="p-3 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 rounded-lg text-rose-700 dark:text-rose-300">
            {metaError}
          </div>
        )}

        {isEditing && (
          <form
            onSubmit={handleSaveMetadata}
            className="p-4 bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 rounded-xl space-y-3"
          >
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Üstveri & Not Düzenle
            </h4>
            <div>
              <label className="block text-[11px] font-medium mb-1">Başlık</label>
              <input
                type="text"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium mb-1">Etiketler (virgülle)</label>
              <input
                type="text"
                value={editTags}
                onChange={(e) => setEditTags(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium mb-1">Kişisel Not</label>
              <textarea
                rows={3}
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsEditing(false)}
                className="px-2.5 py-1 text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                İptal
              </button>
              <button
                type="submit"
                disabled={savingMeta}
                className="px-3 py-1 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 rounded-md font-medium disabled:opacity-50"
              >
                {savingMeta ? 'Kaydediliyor...' : 'Kaydet'}
              </button>
            </div>
          </form>
        )}

        {activeTab === 'preview' && (
          <div className="space-y-6">
            {/* Sandboxed HTML preview (script-free sandbox="") */}
            {item.content.htmlEmbedContent ? (
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden bg-white dark:bg-slate-950">
                <iframe
                  title={`Önizleme: ${item.title}`}
                  srcDoc={item.content.htmlEmbedContent}
                  sandbox=""
                  className="w-full h-56 border-none bg-white"
                />
              </div>
            ) : item.content.rawText ? (
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-4 bg-slate-50 dark:bg-slate-950/60 font-mono text-[11px] whitespace-pre-wrap leading-relaxed max-h-60 overflow-y-auto">
                {item.content.rawText}
              </div>
            ) : null}

            {/* Source & Metadata Group */}
            <div className="space-y-3">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Kaynak ve Üstveri
              </h4>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="p-3 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200/60 dark:border-slate-800">
                  <span className="text-[11px] text-slate-400 block mb-0.5">Kaynak Türü</span>
                  <span className="font-mono text-slate-800 dark:text-slate-200 font-medium">
                    {item.source.sourceType}
                  </span>
                </div>
                <div className="p-3 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200/60 dark:border-slate-800">
                  <span className="text-[11px] text-slate-400 block mb-0.5">Boyut</span>
                  <span className="font-mono text-slate-800 dark:text-slate-200 font-medium tabular-nums">
                    {formatSize(item.content.sizeBytes)}
                  </span>
                </div>
              </div>

              {item.source.originalUrl && (
                <div className="p-3 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200/60 dark:border-slate-800">
                  <span className="text-[11px] text-slate-400 block mb-0.5">Orijinal URL</span>
                  <a
                    href={item.source.originalUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-sky-600 dark:text-sky-400 hover:underline flex items-center gap-1.5 truncate font-mono text-[11px]"
                  >
                    <span className="truncate">{item.source.originalUrl}</span>
                    <ExternalLink className="w-3 h-3 shrink-0" />
                  </a>
                </div>
              )}

              {item.source.license && (
                <div className="p-3 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200/60 dark:border-slate-800">
                  <span className="text-[11px] text-slate-400 block mb-0.5">Lisans</span>
                  <span className="text-slate-800 dark:text-slate-200">{item.source.license}</span>
                </div>
              )}

              {item.metadata.notes && (
                <div className="p-3 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200/60 dark:border-slate-800">
                  <span className="text-[11px] text-slate-400 block mb-0.5">Kişisel Not</span>
                  <p className="text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                    {item.metadata.notes}
                  </p>
                </div>
              )}

              {item.metadata.tags && item.metadata.tags.length > 0 && (
                <div>
                  <span className="text-[11px] text-slate-400 block mb-2">Etiketler</span>
                  <div className="flex flex-wrap gap-2 text-xs text-slate-600 dark:text-slate-300 font-mono">
                    {item.metadata.tags.map((tag) => (
                      <span key={tag}>#{tag}</span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'manifest' && (
          <div className="space-y-4">
            <div className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-lg border border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                  SHA-256 Bütünlük Özeti
                </span>
                <button
                  onClick={handleCopyHash}
                  className="text-[11px] text-sky-600 hover:text-sky-500 flex items-center gap-1"
                >
                  {copiedHash ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedHash ? 'Kopyalandı' : 'Kopyala'}</span>
                </button>
              </div>
              <p className="font-mono text-[11px] text-slate-700 dark:text-slate-300 break-all select-all">
                {item.content.sha256}
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  manifest.json (Taşınabilir Tanım)
                </span>
                <div className="flex items-center gap-3">
                  <button
                    onClick={handleDownloadPortable}
                    className="text-[11px] text-emerald-600 dark:text-emerald-400 hover:underline flex items-center gap-1"
                  >
                    <Download className="w-3 h-3" />
                    <span>İndir</span>
                  </button>
                  <button
                    onClick={handleCopyManifest}
                    className="text-[11px] text-sky-600 hover:text-sky-500 flex items-center gap-1"
                  >
                    {copiedManifest ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedManifest ? 'JSON Kopyalandı' : 'JSON Kopyala'}</span>
                  </button>
                </div>
              </div>
              <pre className="p-3 bg-slate-950 text-slate-300 rounded-lg font-mono text-[11px] overflow-x-auto max-h-80 border border-slate-800">
                {manifestJson}
              </pre>
            </div>
          </div>
        )}

        {activeTab === 'relations' && (
          <div className="space-y-4">
            <p className="text-xs text-slate-500">
              Bu içeriğin diğer kütüphane öğeleri, wiki sayfaları ve koleksiyonlarla olan bağlantıları:
            </p>

            {item.relations && item.relations.length > 0 ? (
              <div className="space-y-2">
                {item.relations.map((rel, idx) => (
                  <div
                    key={idx}
                    onClick={() => rel.targetId && onNavigateToItem(rel.targetId)}
                    className="p-3 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200/80 dark:border-slate-800 hover:border-sky-500 transition-colors cursor-pointer flex items-center justify-between"
                  >
                    <div>
                      <span className="font-medium text-slate-900 dark:text-slate-100 block">
                        {rel.targetTitle || rel.targetId}
                      </span>
                      <span className="text-[10px] text-slate-400 font-mono">
                        {rel.relationType} {rel.label ? `· ${rel.label}` : ''}
                      </span>
                    </div>
                    <Share2 className="w-3.5 h-3.5 text-slate-400" />
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-4 bg-slate-50 dark:bg-slate-800/30 rounded-lg text-center text-xs text-slate-400">
                Bu içeriğe bağlı herhangi bir ilişki bulunmuyor.
              </div>
            )}
          </div>
        )}

        {activeTab === 'comments' && (
          <div className="space-y-3">
            {loadingComments ? (
              <p className="text-slate-400">Yorumlar yükleniyor...</p>
            ) : topComments.length === 0 ? (
              <div className="p-4 bg-slate-50 dark:bg-slate-800/30 rounded-lg text-center text-xs text-slate-400">
                Bu içerik için arşivlenmiş yerel yorum bulunmuyor.
              </div>
            ) : (
              topComments.map((c) => {
                const replies = repliesByParent.get(c.id) || [];
                return (
                  <div
                    key={c.id}
                    className="p-3 bg-slate-50 dark:bg-slate-800/40 rounded-lg border border-slate-200/70 dark:border-slate-800 space-y-2"
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {c.author}
                      </span>
                      <span className="font-mono text-slate-400">{c.likes} beğeni</span>
                    </div>
                    <p className="text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
                      {c.text}
                    </p>
                    {replies.length > 0 && (
                      <div className="pl-3 border-l-2 border-slate-200 dark:border-slate-700 space-y-2 pt-1">
                        {replies.map((r) => (
                          <div key={r.id} className="text-[11px]">
                            <span className="font-semibold text-slate-800 dark:text-slate-200">
                              {r.author}
                            </span>{' '}
                            <span className="text-slate-600 dark:text-slate-400">{r.text}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
};
