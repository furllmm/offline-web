import React from 'react';
import { Star, Gamepad2, ArrowUpRight, Globe, FileText, Image, Cpu } from 'lucide-react';
import { ArchiveItem, ContentCategory } from '../../core/types/archive';

interface ItemGridProps {
  items: ArchiveItem[];
  onSelectItem: (item: ArchiveItem) => void;
  onToggleFavorite: (id: string, e: React.MouseEvent) => void;
  onLaunchGame: (item: ArchiveItem, e: React.MouseEvent) => void;
}

export const ItemGrid: React.FC<ItemGridProps> = ({
  items,
  onSelectItem,
  onToggleFavorite,
  onLaunchGame,
}) => {
  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-80 text-center px-4">
        <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
          Bu kriterlere uygun içerik bulunamadı
        </p>
        <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">
          Arama sorgusunu temizleyin veya sol menüden başka bir kategori seçin.
        </p>
      </div>
    );
  }

  const formatSize = (bytes: number) => {
    if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${bytes} B`;
  };

  const getCategoryIcon = (cat: ContentCategory) => {
    switch (cat) {
      case 'web':
        return <Globe className="w-3.5 h-3.5 text-sky-500" />;
      case 'media':
        return <Image className="w-3.5 h-3.5 text-rose-500" />;
      case 'software':
        return <Cpu className="w-3.5 h-3.5 text-emerald-500" />;
      case 'documents':
        return <FileText className="w-3.5 h-3.5 text-amber-500" />;
      default:
        return <FileText className="w-3.5 h-3.5 text-purple-500" />;
    }
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 p-6">
      {items.map((item) => {
        const isGame = item.subCategory === 'web_game' || item.subCategory === 'game';

        return (
          <div
            key={item.id}
            onClick={() => onSelectItem(item)}
            className="group relative bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4.5 hover:border-slate-400 dark:hover:border-slate-600 hover:shadow-xs transition-all cursor-pointer flex flex-col justify-between"
          >
            {/* Header: Unboxed metadata & Favorite */}
            <div>
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 mb-2.5">
                {/* Zero-Pill: Clean unboxed metadata with typographic separators */}
                <div className="flex items-center gap-1.5 truncate">
                  {getCategoryIcon(item.category)}
                  <span className="capitalize">{item.subCategory.replace('_', ' ')}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{formatSize(item.content.sizeBytes)}</span>
                </div>

                <button
                  onClick={(e) => onToggleFavorite(item.id, e)}
                  className="p-1 text-slate-400 hover:text-amber-500 transition-colors"
                  title={item.metadata.isFavorite ? 'Favorilerden Çıkar' : 'Favorilere Ekle'}
                >
                  <Star
                    className={`w-4 h-4 ${
                      item.metadata.isFavorite
                        ? 'fill-amber-400 text-amber-400'
                        : 'text-slate-300 dark:text-slate-600 hover:text-amber-400'
                    }`}
                  />
                </button>
              </div>

              {/* Title */}
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 group-hover:text-sky-600 dark:group-hover:text-sky-400 transition-colors line-clamp-2 leading-snug mb-2">
                {item.title}
              </h3>

              {/* Summary / Excerpt */}
              {item.summary && (
                <p className="text-xs text-slate-500 dark:text-slate-400 line-clamp-2 leading-relaxed mb-4">
                  {item.summary}
                </p>
              )}
            </div>

            {/* Bottom Row: Tags & Actions */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2 mt-auto">
              {/* Unboxed tags */}
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400 dark:text-slate-500 truncate">
                {item.metadata.tags.slice(0, 2).map((tag) => (
                  <span key={tag} className="hover:text-slate-600 dark:hover:text-slate-300">
                    #{tag}
                  </span>
                ))}
              </div>

              {/* Game Play Action or View Arrow */}
              {isGame ? (
                <button
                  onClick={(e) => onLaunchGame(item, e)}
                  className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap"
                  title="Web Game Player ile Çalıştır"
                >
                  <Gamepad2 className="w-3 h-3" />
                  <span>Oyna</span>
                </button>
              ) : (
                <div className="p-1 text-slate-400 group-hover:text-slate-700 dark:group-hover:text-slate-200 transition-colors">
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};
