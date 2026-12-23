import React from 'react';
import {
  Archive,
  Clock,
  Star,
  RefreshCw,
  Globe,
  FileText,
  Rss,
  BookOpen,
  MessageSquare,
  HelpCircle,
  FolderArchive,
  Image,
  Layers,
  Box,
  FileCode,
  Music,
  Video,
  Mic,
  Cpu,
  Gamepad2,
  Puzzle,
  Share2,
  HardDrive,
  Download,
  Tag,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { ContentCategory, SubCategory } from '../../core/types/archive';

export interface SidebarFilter {
  category: ContentCategory | 'all' | 'favorites' | 'recent' | 'updates';
  subCategory?: SubCategory;
  tagName?: string;
  viewMode?: 'library' | 'graph' | 'player' | 'storage';
}

interface SidebarProps {
  currentFilter: SidebarFilter;
  onSelectFilter: (filter: SidebarFilter) => void;
  categoryCounts: Record<ContentCategory, number>;
  totalCount: number;
  favoriteCount: number;
  onOpenImporter: () => void;
  onOpenGraph: () => void;
  onOpenPlayer: () => void;
  onOpenStorage: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentFilter,
  onSelectFilter,
  categoryCounts,
  totalCount,
  favoriteCount,
  onOpenImporter,
  onOpenGraph,
  onOpenPlayer,
  onOpenStorage,
}) => {
  const [collapsedSections, setCollapsedSections] = React.useState<Record<string, boolean>>({});

  const toggleSection = (name: string) => {
    setCollapsedSections((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  const isSelected = (cat: string, sub?: string) => {
    if (sub) {
      return currentFilter.category === cat && currentFilter.subCategory === sub;
    }
    return currentFilter.category === cat && !currentFilter.subCategory && !currentFilter.tagName;
  };

  return (
    <aside className="w-64 shrink-0 bg-slate-50 dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col h-full select-none">
      {/* Brand & Workspace Header */}
      <div className="p-4 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-slate-900 dark:bg-slate-100 flex items-center justify-center text-white dark:text-slate-900 font-bold text-sm tracking-wider">
            OW
          </div>
          <div className="overflow-hidden">
            <h1 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100 truncate">
              Offline Web
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">Personal Archive</p>
          </div>
        </div>

        {/* Quick Action Button */}
        <button
          onClick={onOpenImporter}
          className="mt-3 w-full py-2 px-3 text-xs font-medium text-white bg-slate-900 dark:bg-slate-100 dark:text-slate-900 rounded-lg hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors flex items-center justify-center gap-2"
        >
          <Download className="w-3.5 h-3.5" />
          İçerik İçe Aktar
        </button>
      </div>

      {/* Navigation Tree */}
      <div className="flex-1 overflow-y-auto px-2 py-3 space-y-4 text-xs font-medium text-slate-600 dark:text-slate-400">
        {/* SECTION: KÜTÜPHANE */}
        <div>
          <div
            onClick={() => toggleSection('library')}
            className="px-2 py-1 flex items-center justify-between text-[11px] font-semibold tracking-wider text-slate-400 dark:text-slate-500 uppercase cursor-pointer hover:text-slate-600 dark:hover:text-slate-300"
          >
            <span>Kütüphane</span>
            {collapsedSections['library'] ? (
              <ChevronRight className="w-3 h-3" />
            ) : (
              <ChevronDown className="w-3 h-3" />
            )}
          </div>

          {!collapsedSections['library'] && (
            <div className="mt-1 space-y-0.5">
              <button
                onClick={() => onSelectFilter({ category: 'all' })}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md transition-colors ${
                  isSelected('all')
                    ? 'bg-slate-200/80 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/60'
                }`}
              >
                <div className="flex items-center gap-2 truncate">
                  <Archive className="w-3.5 h-3.5" />
                  <span className="truncate">Tüm İçerikler</span>
                </div>
                <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                  {totalCount}
                </span>
              </button>

              <button
                onClick={() => onSelectFilter({ category: 'favorites' })}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md transition-colors ${
                  isSelected('favorites')
                    ? 'bg-slate-200/80 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/60'
                }`}
              >
                <div className="flex items-center gap-2 truncate">
                  <Star className="w-3.5 h-3.5 text-amber-500" />
                  <span className="truncate">Favoriler</span>
                </div>
                <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                  {favoriteCount}
                </span>
              </button>

              <button
                onClick={() => onSelectFilter({ category: 'recent' })}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md transition-colors ${
                  isSelected('recent')
                    ? 'bg-slate-200/80 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/60'
                }`}
              >
                <div className="flex items-center gap-2 truncate">
                  <Clock className="w-3.5 h-3.5" />
                  <span className="truncate">Son Eklenenler</span>
                </div>
              </button>

              <button
                onClick={() => onSelectFilter({ category: 'updates' })}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md transition-colors ${
                  isSelected('updates')
                    ? 'bg-slate-200/80 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/60'
                }`}
              >
                <div className="flex items-center gap-2 truncate">
                  <RefreshCw className="w-3.5 h-3.5 text-emerald-500" />
                  <span className="truncate">Güncellemeler</span>
                </div>
              </button>
            </div>
          )}
        </div>

        {/* SECTION: WEB */}
        <div>
          <div
            onClick={() => toggleSection('web')}
            className="px-2 py-1 flex items-center justify-between text-[11px] font-semibold tracking-wider text-slate-400 dark:text-slate-500 uppercase cursor-pointer hover:text-slate-600 dark:hover:text-slate-300"
          >
            <span>Web</span>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-mono tabular-nums">{categoryCounts.web || 0}</span>
              {collapsedSections['web'] ? (
                <ChevronRight className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
            </div>
          </div>

          {!collapsedSections['web'] && (
            <div className="mt-1 space-y-0.5">
              <button
                onClick={() => onSelectFilter({ category: 'web' })}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md transition-colors ${
                  isSelected('web')
                    ? 'bg-slate-200/80 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/60'
                }`}
              >
                <div className="flex items-center gap-2 truncate">
                  <Globe className="w-3.5 h-3.5 text-sky-500" />
                  <span>Tüm Web Sayfaları</span>
                </div>
              </button>
              <button
                onClick={() => onSelectFilter({ category: 'web', subCategory: 'article' })}
                className={`w-full flex items-center px-2.5 py-1.5 pl-6 rounded-md transition-colors ${
                  isSelected('web', 'article')
                    ? 'bg-slate-200/80 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/60'
                }`}
              >
                <span className="truncate">Makaleler & Blog</span>
              </button>
              <button
                onClick={() => onSelectFilter({ category: 'web', subCategory: 'wiki' })}
                className={`w-full flex items-center px-2.5 py-1.5 pl-6 rounded-md transition-colors ${
                  isSelected('web', 'wiki')
                    ? 'bg-slate-200/80 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/60'
                }`}
              >
                <span className="truncate">Wiki & Fandom</span>
              </button>
            </div>
          )}
        </div>

        {/* SECTION: GALERİ & MEDYA */}
        <div>
          <div
            onClick={() => toggleSection('media')}
            className="px-2 py-1 flex items-center justify-between text-[11px] font-semibold tracking-wider text-slate-400 dark:text-slate-500 uppercase cursor-pointer hover:text-slate-600 dark:hover:text-slate-300"
          >
            <span>Galeri & Medya</span>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-mono tabular-nums">{categoryCounts.media || 0}</span>
              {collapsedSections['media'] ? (
                <ChevronRight className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
            </div>
          </div>

          {!collapsedSections['media'] && (
            <div className="mt-1 space-y-0.5">
              <button
                onClick={() => onSelectFilter({ category: 'media' })}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md transition-colors ${
                  isSelected('media')
                    ? 'bg-slate-200/80 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/60'
                }`}
              >
                <div className="flex items-center gap-2 truncate">
                  <Image className="w-3.5 h-3.5 text-rose-500" />
                  <span>Tüm Medya</span>
                </div>
              </button>
              <button
                onClick={() => onSelectFilter({ category: 'media', subCategory: 'photo' })}
                className={`w-full flex items-center px-2.5 py-1.5 pl-6 rounded-md transition-colors ${
                  isSelected('media', 'photo')
                    ? 'bg-slate-200/80 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/60'
                }`}
              >
                <span className="truncate">Stok Fotoğraflar</span>
              </button>
              <button
                onClick={() => onSelectFilter({ category: 'media', subCategory: 'pixel_art' })}
                className={`w-full flex items-center px-2.5 py-1.5 pl-6 rounded-md transition-colors ${
                  isSelected('media', 'pixel_art')
                    ? 'bg-slate-200/80 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/60'
                }`}
              >
                <span className="truncate">Pixel Art & Sprites</span>
              </button>
            </div>
          )}
        </div>

        {/* SECTION: YAZILIM & OYUN */}
        <div>
          <div
            onClick={() => toggleSection('software')}
            className="px-2 py-1 flex items-center justify-between text-[11px] font-semibold tracking-wider text-slate-400 dark:text-slate-500 uppercase cursor-pointer hover:text-slate-600 dark:hover:text-slate-300"
          >
            <span>Yazılım & Oyun</span>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-mono tabular-nums">{categoryCounts.software || 0}</span>
              {collapsedSections['software'] ? (
                <ChevronRight className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
            </div>
          </div>

          {!collapsedSections['software'] && (
            <div className="mt-1 space-y-0.5">
              <button
                onClick={() => onSelectFilter({ category: 'software' })}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md transition-colors ${
                  isSelected('software')
                    ? 'bg-slate-200/80 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/60'
                }`}
              >
                <div className="flex items-center gap-2 truncate">
                  <Cpu className="w-3.5 h-3.5 text-emerald-500" />
                  <span>Tüm Yazılımlar</span>
                </div>
              </button>
              <button
                onClick={() => onSelectFilter({ category: 'software', subCategory: 'program' })}
                className={`w-full flex items-center px-2.5 py-1.5 pl-6 rounded-md transition-colors ${
                  isSelected('software', 'program')
                    ? 'bg-slate-200/80 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/60'
                }`}
              >
                <span className="truncate">Programlar & Araçlar</span>
              </button>
              <button
                onClick={() => onSelectFilter({ category: 'software', subCategory: 'web_game' })}
                className={`w-full flex items-center px-2.5 py-1.5 pl-6 rounded-md transition-colors ${
                  isSelected('software', 'web_game')
                    ? 'bg-slate-200/80 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/60'
                }`}
              >
                <span className="truncate">Web Oyunları</span>
              </button>
              <button
                onClick={() => onSelectFilter({ category: 'software', subCategory: 'code_repo' })}
                className={`w-full flex items-center px-2.5 py-1.5 pl-6 rounded-md transition-colors ${
                  isSelected('software', 'code_repo')
                    ? 'bg-slate-200/80 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/60'
                }`}
              >
                <span className="truncate">Kod Arşivi</span>
              </button>
            </div>
          )}
        </div>

        {/* SECTION: DİĞER (BELGELER) */}
        <div>
          <div
            onClick={() => toggleSection('documents')}
            className="px-2 py-1 flex items-center justify-between text-[11px] font-semibold tracking-wider text-slate-400 dark:text-slate-500 uppercase cursor-pointer hover:text-slate-600 dark:hover:text-slate-300"
          >
            <span>Belgeler & Diğer</span>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-mono tabular-nums">{categoryCounts.documents || 0}</span>
              {collapsedSections['documents'] ? (
                <ChevronRight className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
            </div>
          </div>

          {!collapsedSections['documents'] && (
            <div className="mt-1 space-y-0.5">
              <button
                onClick={() => onSelectFilter({ category: 'documents' })}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md transition-colors ${
                  isSelected('documents')
                    ? 'bg-slate-200/80 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold'
                    : 'hover:bg-slate-100 dark:hover:bg-slate-800/60'
                }`}
              >
                <div className="flex items-center gap-2 truncate">
                  <FileText className="w-3.5 h-3.5 text-amber-500" />
                  <span>PDF & Şartnameler</span>
                </div>
              </button>
            </div>
          )}
        </div>

        {/* SECTION: KEŞİF VE YÖNETİM */}
        <div>
          <div className="px-2 py-1 text-[11px] font-semibold tracking-wider text-slate-400 dark:text-slate-500 uppercase">
            Keşif & Yönetim
          </div>
          <div className="mt-1 space-y-0.5">
            <button
              onClick={onOpenGraph}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800/60 transition-colors text-slate-700 dark:text-slate-300"
            >
              <Share2 className="w-3.5 h-3.5 text-indigo-500" />
              <span className="truncate">Graph View</span>
            </button>

            <button
              onClick={onOpenPlayer}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800/60 transition-colors text-slate-700 dark:text-slate-300"
            >
              <Gamepad2 className="w-3.5 h-3.5 text-purple-500" />
              <span className="truncate">Game Player Layer</span>
            </button>

            <button
              onClick={onOpenStorage}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800/60 transition-colors text-slate-700 dark:text-slate-300"
            >
              <HardDrive className="w-3.5 h-3.5 text-slate-500" />
              <span className="truncate">Depolama (.offlineweb)</span>
            </button>
          </div>
        </div>
      </div>

      {/* Footer Info */}
      <div className="p-3 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-400 dark:text-slate-500 flex items-center justify-between">
        <span className="font-mono">Tauri 2 Core</span>
        <span className="text-[10px] bg-slate-200 dark:bg-slate-800 px-1.5 py-0.5 rounded text-slate-600 dark:text-slate-400 font-mono">
          Local-First
        </span>
      </div>
    </aside>
  );
};
