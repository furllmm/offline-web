import React from 'react';
import { Search, LayoutGrid, List, Sun, Moon, Plus, Share2, Gamepad2, HardDrive } from 'lucide-react';

interface TopBarProps {
  searchQuery: string;
  onSearchChange: (q: string) => void;
  viewMode: 'grid' | 'table';
  onChangeViewMode: (mode: 'grid' | 'table') => void;
  isDark: boolean;
  onToggleTheme: () => void;
  onOpenImporter: () => void;
  onOpenGraph: () => void;
  onOpenPlayer: () => void;
  itemCount: number;
  currentTitle: string;
}

export const TopBar: React.FC<TopBarProps> = ({
  searchQuery,
  onSearchChange,
  viewMode,
  onChangeViewMode,
  isDark,
  onToggleTheme,
  onOpenImporter,
  onOpenGraph,
  onOpenPlayer,
  itemCount,
  currentTitle,
}) => {
  return (
    <header className="h-14 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-6 flex items-center justify-between gap-8 shrink-0">
      {/* Zone 1: Breadcrumb Title */}
      <div className="flex items-center gap-3 shrink-0">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
          {currentTitle}
        </h2>
        <span className="text-slate-300 dark:text-slate-700">/</span>
        <span className="text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap">
          {itemCount} öğe
        </span>
      </div>

      {/* Zone 2: Search Input & View Mode Toggles */}
      <div className="flex-1 max-w-xl flex items-center gap-3">
        <div className="relative w-full">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Başlık, metin, yazar, wiki veya etiket ara..."
            className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700/60 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-slate-400 dark:focus:ring-slate-500 transition-all"
          />
        </div>

        {/* View Toggle (Grid / Table) */}
        <div className="flex items-center p-0.5 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700/60 rounded-lg shrink-0">
          <button
            onClick={() => onChangeViewMode('grid')}
            title="Kart Görünümü"
            className={`p-1.5 rounded-md transition-colors ${
              viewMode === 'grid'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <LayoutGrid className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => onChangeViewMode('table')}
            title="Tablo Görünümü"
            className={`p-1.5 rounded-md transition-colors ${
              viewMode === 'table'
                ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <List className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Zone 3: Actions (Graph, Game Player, Theme, Import) */}
      <div className="flex items-center gap-2.5 shrink-0">
        <button
          onClick={onOpenGraph}
          className="p-1.5 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
          title="Graph View Aç"
        >
          <Share2 className="w-4 h-4" />
        </button>

        <button
          onClick={onOpenPlayer}
          className="p-1.5 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
          title="Web Game Player Aç"
        >
          <Gamepad2 className="w-4 h-4" />
        </button>

        <button
          onClick={onToggleTheme}
          className="p-1.5 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
          title={isDark ? 'Açık Temaya Geç' : 'Koyu Temaya Geç'}
        >
          {isDark ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
        </button>

        <button
          onClick={onOpenImporter}
          className="py-1.5 px-3 text-xs font-medium text-white bg-slate-900 dark:bg-slate-100 dark:text-slate-900 rounded-lg hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Ekle</span>
        </button>
      </div>
    </header>
  );
};
