/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState, useCallback } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { Sidebar, SidebarFilter } from './components/layout/Sidebar';
import { TopBar } from './components/layout/TopBar';
import { ItemGrid } from './components/library/ItemGrid';
import { ItemTable } from './components/library/ItemTable';
import { ItemDetailDrawer } from './components/library/ItemDetailDrawer';
import { WebGamePlayerModal } from './components/player/WebGamePlayerModal';
import { GraphViewModal } from './components/graph/GraphViewModal';
import { UniversalImporterModal } from './components/importer/UniversalImporterModal';
import { StorageSettingsModal } from './components/settings/StorageSettingsModal';
import { ArchiveItem, ContentCategory } from './core/types/archive';
import { storageEngine } from './core/storage/storageEngine';
import { StorageStats } from './core/types/storage';

export default function App() {
  const [items, setItems] = useState<ArchiveItem[]>([]);
  const [stats, setStats] = useState<StorageStats | null>(null);
  const [currentFilter, setCurrentFilter] = useState<SidebarFilter>({ category: 'all' });
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [isDark, setIsDark] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Modals & Panels state
  const [selectedItem, setSelectedItem] = useState<ArchiveItem | null>(null);
  const [activeGameItem, setActiveGameItem] = useState<ArchiveItem | null>(null);
  const [isGraphOpen, setIsGraphOpen] = useState(false);
  const [isImporterOpen, setIsImporterOpen] = useState(false);
  const [isStorageOpen, setIsStorageOpen] = useState(false);

  // Apply dark mode class to html document
  useEffect(() => {
    if (isDark) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [isDark]);

  // Load and refresh items and stats
  const refreshData = useCallback(async () => {
    try {
      setErrorBanner(null);
      const fetchedItems = await storageEngine.listItems({
        category: currentFilter.category,
        subCategory: currentFilter.subCategory,
        tag: currentFilter.tagName,
        searchQuery: searchQuery,
      });
      setItems(fetchedItems);

      const fetchedStats = await storageEngine.getStats();
      setStats(fetchedStats);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Veriler yüklenirken hata oluştu.');
    }
  }, [currentFilter, searchQuery]);

  useEffect(() => {
    storageEngine
      .initialize()
      .then(() => refreshData())
      .catch((err) => {
        setErrorBanner(
          err instanceof Error
            ? `Depolama motoru başlatılamadı: ${err.message}`
            : 'Depolama motoru başlatılamadı.'
        );
      });
  }, [refreshData]);

  // Favorite toggle handler
  const handleToggleFavorite = async (id: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    try {
      await storageEngine.toggleFavorite(id);
      await refreshData();
      if (selectedItem && selectedItem.id === id) {
        const updated = await storageEngine.getItem(id);
        setSelectedItem(updated);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Favori güncellenemedi.');
    }
  };

  // Delete item handler (invoked only after explicit confirmation in ItemDetailDrawer)
  const handleDeleteItem = async (id: string) => {
    await storageEngine.deleteItem(id);
    setSelectedItem(null);
    await refreshData();
  };

  // Game launch handler
  const handleLaunchGame = (item: ArchiveItem, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setActiveGameItem(item);
  };

  // Relation jump
  const handleNavigateToItem = async (targetId: string) => {
    try {
      const target = await storageEngine.getItem(targetId);
      if (target) {
        setSelectedItem(target);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'İlişkili öğe açılamadı.');
    }
  };

  // Compute title for breadcrumbs
  const getFilterTitle = () => {
    if (searchQuery) return `Arama: "${searchQuery}"`;
    if (currentFilter.subCategory) {
      return currentFilter.subCategory.toUpperCase().replace('_', ' ');
    }
    if (currentFilter.category === 'all') return 'Tüm İçerikler';
    if (currentFilter.category === 'favorites') return 'Favoriler';
    if (currentFilter.category === 'recent') return 'Son Eklenenler';
    if (currentFilter.category === 'updates') return 'Yazılım Güncellemeleri';
    return currentFilter.category.toUpperCase();
  };

  const defaultCounts: Record<ContentCategory, number> = {
    web: stats?.categoryCounts.web || 0,
    media: stats?.categoryCounts.media || 0,
    software: stats?.categoryCounts.software || 0,
    documents: stats?.categoryCounts.documents || 0,
    other: stats?.categoryCounts.other || 0,
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-sans antialiased">
      {/* 1. Obelisk-Inspired Sidebar */}
      <Sidebar
        currentFilter={currentFilter}
        onSelectFilter={(f) => {
          setCurrentFilter(f);
          setSearchQuery('');
        }}
        categoryCounts={defaultCounts}
        totalCount={stats?.totalItems || 0}
        favoriteCount={stats?.favoriteCount || 0}
        onOpenImporter={() => setIsImporterOpen(true)}
        onOpenGraph={() => setIsGraphOpen(true)}
        onOpenPlayer={() => {
          const defaultGame = items.find(
            (it) => it.subCategory === 'web_game' || it.subCategory === 'game'
          );
          if (defaultGame) {
            setActiveGameItem(defaultGame);
          } else {
            setIsImporterOpen(true);
          }
        }}
        onOpenStorage={() => setIsStorageOpen(true)}
      />

      {/* 2. Main Library Area */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        <TopBar
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          viewMode={viewMode}
          onChangeViewMode={setViewMode}
          isDark={isDark}
          onToggleTheme={() => setIsDark(!isDark)}
          onOpenImporter={() => setIsImporterOpen(true)}
          onOpenGraph={() => setIsGraphOpen(true)}
          onOpenPlayer={() => {
            const defaultGame = items.find(
              (it) => it.subCategory === 'web_game' || it.subCategory === 'game'
            );
            if (defaultGame) {
              setActiveGameItem(defaultGame);
            } else {
              setIsImporterOpen(true);
            }
          }}
          itemCount={items.length}
          currentTitle={getFilterTitle()}
        />

        {errorBanner && (
          <div className="mx-6 mt-4 p-3 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 rounded-lg text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorBanner}</span>
            </div>
            <button onClick={() => setErrorBanner(null)} className="p-0.5 hover:opacity-75">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Content Viewport */}
        <main className="flex-1 overflow-y-auto">
          {viewMode === 'grid' ? (
            <ItemGrid
              items={items}
              onSelectItem={setSelectedItem}
              onToggleFavorite={handleToggleFavorite}
              onLaunchGame={handleLaunchGame}
            />
          ) : (
            <ItemTable
              items={items}
              onSelectItem={setSelectedItem}
              onToggleFavorite={handleToggleFavorite}
              onLaunchGame={handleLaunchGame}
            />
          )}
        </main>
      </div>

      {/* 3. Detail Inspection Drawer */}
      <ItemDetailDrawer
        item={selectedItem}
        onClose={() => setSelectedItem(null)}
        onToggleFavorite={handleToggleFavorite}
        onDeleteItem={handleDeleteItem}
        onLaunchGame={handleLaunchGame}
        onNavigateToItem={handleNavigateToItem}
        onItemUpdated={(updated) => {
          setSelectedItem(updated);
          refreshData();
        }}
      />

      {/* 4. Web Game Player Layer Modal */}
      <WebGamePlayerModal
        gameItem={activeGameItem}
        onClose={() => setActiveGameItem(null)}
      />

      {/* 5. Interactive Graph View Modal */}
      <GraphViewModal
        items={items}
        isOpen={isGraphOpen}
        onClose={() => setIsGraphOpen(false)}
        onSelectItem={(item) => setSelectedItem(item)}
      />

      {/* 6. Universal Importer Modal */}
      <UniversalImporterModal
        isOpen={isImporterOpen}
        onClose={() => setIsImporterOpen(false)}
        onImportComplete={refreshData}
      />

      {/* 7. Storage Architecture & Integrity Modal */}
      <StorageSettingsModal
        isOpen={isStorageOpen}
        onClose={() => setIsStorageOpen(false)}
        onDataChanged={refreshData}
      />
    </div>
  );
}
