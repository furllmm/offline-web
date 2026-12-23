import React from 'react';
import { Star, Gamepad2, ArrowUpRight, Globe, FileText, Image, Cpu } from 'lucide-react';
import { ArchiveItem, ContentCategory } from '../../core/types/archive';

interface ItemTableProps {
  items: ArchiveItem[];
  onSelectItem: (item: ArchiveItem) => void;
  onToggleFavorite: (id: string, e: React.MouseEvent) => void;
  onLaunchGame: (item: ArchiveItem, e: React.MouseEvent) => void;
}

export const ItemTable: React.FC<ItemTableProps> = ({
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
    <div className="p-6 overflow-x-auto">
      <table className="w-full text-left text-xs text-slate-600 dark:text-slate-400 border-collapse">
        <thead>
          <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            <th className="py-2.5 px-3 w-8"></th>
            <th className="py-2.5 px-3">Başlık</th>
            <th className="py-2.5 px-3">Kategori</th>
            <th className="py-2.5 px-3">Kaynak</th>
            <th className="py-2.5 px-3 text-right">Boyut</th>
            <th className="py-2.5 px-3 text-right">Tarih</th>
            <th className="py-2.5 px-3 text-right w-16">Eylem</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
          {items.map((item) => {
            const isGame = item.subCategory === 'web_game' || item.subCategory === 'game';

            return (
              <tr
                key={item.id}
                onClick={() => onSelectItem(item)}
                className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors cursor-pointer group"
              >
                <td className="py-2.5 px-3 text-center">
                  <button
                    onClick={(e) => onToggleFavorite(item.id, e)}
                    className="p-0.5 text-slate-300 dark:text-slate-600 hover:text-amber-400 transition-colors"
                  >
                    <Star
                      className={`w-3.5 h-3.5 ${
                        item.metadata.isFavorite ? 'fill-amber-400 text-amber-400' : ''
                      }`}
                    />
                  </button>
                </td>
                <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-slate-100 max-w-sm truncate">
                  <div className="flex items-center gap-2">
                    {getCategoryIcon(item.category)}
                    <span className="truncate">{item.title}</span>
                  </div>
                </td>
                <td className="py-2.5 px-3 capitalize">
                  {item.subCategory.replace('_', ' ')}
                </td>
                <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 truncate max-w-xs">
                  {item.source.domain || item.source.sourceType}
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                  {formatSize(item.content.sizeBytes)}
                </td>
                <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-500">
                  {new Date(item.createdAt).toLocaleDateString()}
                </td>
                <td className="py-2.5 px-3 text-right">
                  {isGame ? (
                    <button
                      onClick={(e) => onLaunchGame(item, e)}
                      className="px-2 py-0.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-[10px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap ml-auto"
                    >
                      <Gamepad2 className="w-2.5 h-2.5" />
                      <span>Oyna</span>
                    </button>
                  ) : (
                    <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-slate-700 dark:group-hover:text-slate-200 transition-colors ml-auto" />
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
