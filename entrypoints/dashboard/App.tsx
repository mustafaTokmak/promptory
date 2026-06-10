import { useEffect, useState, useCallback } from 'react';
import { Download, RefreshCw, Settings, Trash2, Upload } from 'lucide-react';
import type { Prompt, Folder } from '../../lib/types';
import {
  getAllPrompts,
  searchPrompts,
  getPromptsByFolder,
  getPromptsByPlatform,
  getFavorites,
  getAllFolders,
  deletePrompts,
  deleteAllPrompts,
  moveToFolder,
  exportAll,
  exportAsCsv,
  importData,
  getPromptCount,
  getSettings,
  setConsent,
  markOnboardingShown,
} from '../../lib/storage';
import { db } from '../../lib/db';
import { PromptCard } from '../../components/PromptCard';
import { SearchBar } from '../../components/SearchBar';
import { FolderSidebar, type FilterType } from '../../components/FolderSidebar';
import { SettingsDialog } from '../../components/SettingsDialog';
import { getPlatformInfo } from '../../lib/platform';
import {
  Button,
  Dialog,
  Logo,
  PromptCardSkeleton,
  useToast,
} from '../../components/ui';
import { CompareView } from './compare';

export default function App() {
  const { toast } = useToast();
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterType>({ kind: 'all' });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [clearDialogOpen, setClearDialogOpen] = useState(false);
  const [bulkDeleteDialogOpen, setBulkDeleteDialogOpen] = useState(false);

  type DashboardTab = 'library' | 'community' | 'compare';
  const [activeTab, setActiveTab] = useState<DashboardTab>('library');
  const [comparePrefill, setComparePrefill] = useState('');
  const [consentGiven, setConsentGiven] = useState(false);
  const [consentModalOpen, setConsentModalOpen] = useState(false);
  const [showOnboardingBanner, setShowOnboardingBanner] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Timestamp of the user's most recent onboarding decision. Used to
  // suppress the Community tab modal for 24h after a fresh decline so we
  // don't immediately re-prompt someone who just chose to skip.
  const [onboardingShownAt, setOnboardingShownAt] = useState<number | null>(null);

  const loadFolders = useCallback(async () => {
    setFolders(await getAllFolders());
  }, []);

  const loadPrompts = useCallback(async () => {
    setLoading(true);
    let results: Prompt[];

    if (search.trim()) {
      results = await searchPrompts(search);
    } else {
      switch (filter.kind) {
        case 'favorites':
          results = await getFavorites();
          break;
        case 'platform':
          results = await getPromptsByPlatform(filter.platform);
          break;
        case 'folder':
          results = await getPromptsByFolder(filter.folderId);
          break;
        default:
          results = await getAllPrompts();
      }
    }

    setPrompts(results);
    setTotalCount(await getPromptCount());
    setLoading(false);
  }, [search, filter]);

  useEffect(() => {
    loadFolders();
    getSettings().then((s) => {
      setConsentGiven(s.consentGiven);
      setOnboardingShownAt(s.onboardingShownAt ?? null);
      if (!s.onboardingShown) setShowOnboardingBanner(true);
    });
    chrome.runtime
      .sendMessage({ type: 'TRACK', event: 'dashboard_opened' })
      .catch(() => {/* fire-and-forget */});
  }, [loadFolders]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'compare') setActiveTab('compare');
    const prompt = params.get('prompt');
    if (prompt) setComparePrefill(prompt);
  }, []);

  useEffect(() => {
    const timer = setTimeout(loadPrompts, search ? 300 : 0);
    return () => clearTimeout(timer);
  }, [loadPrompts, search]);

  // Live-update when captures happen in other tabs (user on dashboard,
  // chatting in ChatGPT tab should not require manual refresh). The write
  // happens in the background service worker, so we listen for the broadcast
  // message it sends after each save.
  useEffect(() => {
    const listener = (message: { type?: string }) => {
      if (message?.type === 'PROMPT_SAVED') loadPrompts();
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [loadPrompts]);

  // ── Bulk actions ──

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAll = () => {
    if (selected.size === prompts.length) {
      setSelected(new Set());
    } else {
      setSelected(new Set(prompts.map((p) => p.id)));
    }
  };

  const handleBulkDelete = async () => {
    const count = selected.size;
    if (count === 0) return;
    await deletePrompts([...selected]);
    setSelected(new Set());
    toast(`Deleted ${count} prompt${count === 1 ? '' : 's'}`, 'success');
  };

  const handleClearAll = async () => {
    const count = totalCount;
    await deleteAllPrompts();
    setSelected(new Set());
    await loadPrompts();
    toast(`Deleted ${count} prompts`, 'success');
  };

  const handleBulkMove = async (folderId: string | null, folderLabel: string) => {
    if (selected.size === 0) return;
    const count = selected.size;
    await moveToFolder([...selected], folderId);
    setSelected(new Set());
    toast(
      `Moved ${count} prompt${count === 1 ? '' : 's'} to ${folderLabel}`,
      'success',
    );
  };

  // ── Export / Import ──

  const handleExport = async () => {
    const data = await exportAll();
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `promptory-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast(`Exported ${data.prompts?.length ?? totalCount} prompts`, 'success');
  };

  const handleExportCsv = async () => {
    const csv = await exportAsCsv();
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `promptory-export-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast(`Exported ${totalCount} prompts as CSV`, 'success');
  };

  const handleImport = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        const count = await importData(data);
        toast(
          `Imported ${count} prompt${count === 1 ? '' : 's'}`,
          'success',
        );
        loadFolders();
      } catch (err) {
        console.warn('[Promptory] Import failed', err);
        toast('Import failed — invalid JSON file', 'error');
      }
    };
    input.click();
  };

  const handleAcceptConsent = async () => {
    await setConsent(true);
    setConsentGiven(true);
    setConsentModalOpen(false);
    setActiveTab('community');
  };

  const handleOpenSetup = () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('/welcome.html') });
  };

  const handleDismissOnboardingBanner = async () => {
    await markOnboardingShown();
    setShowOnboardingBanner(false);
    chrome.runtime
      .sendMessage({
        type: 'TRACK',
        event: 'onboarding_skipped',
        params: { via: 'banner_dismiss' },
      })
      .catch(() => {/* fire-and-forget */});
  };


  const COMMUNITY_RE_PROMPT_COOLDOWN_MS = 24 * 60 * 60 * 1000;

  const handleTabClick = (tab: DashboardTab) => {
    if (tab === 'community' && !consentGiven) {
      // Suppress the modal if the user *just* declined community in
      // onboarding (or via banner Dismiss). After 24h treat the click as a
      // fresh signal of interest and re-ask. If onboardingShownAt is null
      // (e.g. "Decide later"), allow the modal — we haven't asked yet.
      const recentlyDeclined =
        onboardingShownAt !== null &&
        Date.now() - onboardingShownAt < COMMUNITY_RE_PROMPT_COOLDOWN_MS;
      if (recentlyDeclined) {
        // Still let them visit the tab; they'll see the "consent required"
        // empty state via the existing CommunityTab guard. No modal pop.
        setActiveTab(tab);
        return;
      }
      setConsentModalOpen(true);
      return;
    }
    setActiveTab(tab);
  };

  // Active filter label — used in empty-state copy + move-to toast
  const filterLabel = (() => {
    if (filter.kind === 'all') return null;
    if (filter.kind === 'favorites') return 'Favorites';
    if (filter.kind === 'platform')
      return getPlatformInfo(filter.platform).label;
    return folders.find((f) => f.id === filter.folderId)?.name ?? 'Folder';
  })();

  const allSelected =
    prompts.length > 0 && selected.size === prompts.length;

  return (
    <div className="flex h-screen flex-col bg-white">
      {/* Top bar */}
      <header className="flex flex-col border-b border-gray-200 px-6 py-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Logo size={32} />
            <h1 className="text-lg font-semibold text-gray-900">Promptory</h1>
            <span className="text-sm text-gray-400">
              {totalCount} prompt{totalCount === 1 ? '' : 's'} saved
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="md"
              onClick={() => loadPrompts()}
              title="Refresh"
              aria-label="Refresh prompt list"
            >
              <RefreshCw className="h-4 w-4" />
            </Button>
            {totalCount > 0 && (
              <Button
                variant="ghost"
                size="md"
                onClick={() => setClearDialogOpen(true)}
                leadingIcon={<Trash2 className="h-4 w-4" />}
                className="text-red-600 hover:bg-red-50 hover:text-red-700"
                title="Delete all prompts"
              >
                Clear all
              </Button>
            )}
            <Button
              variant="secondary"
              size="md"
              onClick={handleImport}
              leadingIcon={<Upload className="h-4 w-4" />}
            >
              Import
            </Button>
            <Button
              variant="primary"
              size="md"
              onClick={handleExport}
              leadingIcon={<Download className="h-4 w-4" />}
            >
              Export JSON
            </Button>
            <Button
              variant="secondary"
              size="md"
              onClick={handleExportCsv}
            >
              Export CSV
            </Button>
            <Button
              variant="ghost"
              size="md"
              onClick={() => setSettingsOpen(true)}
              title="Privacy & data settings"
              aria-label="Open privacy settings"
            >
              <Settings className="h-4 w-4" />
            </Button>
          </div>
        </div>
        {/* Tab bar */}
        <div className="mt-3 flex gap-1 border-b border-gray-200">
          <button
            onClick={() => handleTabClick('library')}
            className={`px-4 pb-2 text-sm font-medium transition-colors ${
              activeTab === 'library'
                ? 'border-b-2 border-brand-600 text-brand-600'
                : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            My Library
          </button>
          <button
            onClick={() => handleTabClick('community')}
            className={`flex items-center gap-1.5 px-4 pb-2 text-sm font-medium transition-colors ${
              activeTab === 'community'
                ? 'border-b-2 border-brand-600 text-brand-600'
                : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            Community
            <span className="rounded-full bg-brand-100 px-1.5 py-0.5 text-xs font-semibold text-brand-700">
              NEW
            </span>
          </button>
          <button
            onClick={() => handleTabClick('compare')}
            className={`px-4 pb-2 text-sm font-medium transition-colors ${
              activeTab === 'compare'
                ? 'border-b-2 border-brand-600 text-brand-600'
                : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            Compare
          </button>
        </div>
      </header>

      {showOnboardingBanner && (
        <div className="border-b border-brand-200 bg-brand-50 px-6 py-2">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-sm font-medium text-brand-800">
                Finish setup
              </span>
              <span className="ml-2 text-sm text-brand-700">
                Choose your privacy preferences — analytics &amp; community.
              </span>
            </div>
            <div className="flex items-center gap-3">
              <button
                onClick={handleOpenSetup}
                className="text-sm font-medium text-brand-700 hover:underline"
              >
                Open setup →
              </button>
              <button
                onClick={handleDismissOnboardingBanner}
                className="text-sm text-brand-600 hover:text-brand-800"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'library' ? (
      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar */}
        <FolderSidebar
          folders={folders}
          activeFilter={filter}
          onFilterChange={(f) => {
            setFilter(f);
            setSearch('');
            setSelected(new Set());
          }}
          onFoldersChanged={loadFolders}
        />

        {/* Main content */}
        <main className="flex flex-1 flex-col overflow-hidden">
          {/* Search + bulk actions bar */}
          <div className="flex items-center gap-4 border-b border-gray-100 px-6 py-3">
            <div className="max-w-md flex-1">
              <SearchBar value={search} onChange={setSearch} />
            </div>

            {selected.size > 0 && (
              <div className="flex items-center gap-2 text-sm">
                <span className="text-gray-500">
                  {selected.size} selected
                </span>
                <select
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '') return;
                    const label =
                      val === 'unfiled'
                        ? 'Unfiled'
                        : folders.find((f) => f.id === val)?.name ?? 'Folder';
                    handleBulkMove(val === 'unfiled' ? null : val, label);
                    e.target.value = '';
                  }}
                  className="rounded-md border border-gray-200 bg-white px-2 py-1 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
                  defaultValue=""
                >
                  <option value="" disabled>
                    Move to…
                  </option>
                  <option value="unfiled">Unfiled</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => setBulkDeleteDialogOpen(true)}
                  leadingIcon={<Trash2 className="h-3 w-3" />}
                >
                  Delete
                </Button>
              </div>
            )}

            {prompts.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={selectAll}
                className="ml-auto"
              >
                {allSelected ? 'Deselect all' : 'Select all'}
              </Button>
            )}
          </div>

          {/* Prompt list */}
          <div className="flex-1 overflow-y-auto px-6 py-4">
            {loading ? (
              <div className="max-w-3xl space-y-3">
                <PromptCardSkeleton />
                <PromptCardSkeleton />
                <PromptCardSkeleton />
                <PromptCardSkeleton />
                <PromptCardSkeleton />
              </div>
            ) : prompts.length === 0 ? (
              <EmptyState search={search} filterLabel={filterLabel} />
            ) : (
              <div className="max-w-3xl space-y-3">
                {prompts.map((prompt) => (
                  <div key={prompt.id} className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      checked={selected.has(prompt.id)}
                      onChange={() => toggleSelect(prompt.id)}
                      aria-label={`Select prompt from ${getPlatformInfo(prompt.platform).label}`}
                      className="mt-4 h-4 w-4 rounded border-gray-300 text-brand-600 focus:ring-brand-500"
                    />
                    <div className="flex-1">
                      <PromptCard prompt={prompt} onUpdate={loadPrompts} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </main>
      </div>
      ) : activeTab === 'community' ? (
        <CommunityTab
          consentGiven={consentGiven}
          onOpenSetup={handleOpenSetup}
        />
      ) : (
        <CompareView prefill={comparePrefill} />
      )}

      {/* Clear-all confirmation */}
      <Dialog
        open={clearDialogOpen}
        onClose={() => setClearDialogOpen(false)}
        title="Delete all prompts?"
        description={
          <>
            This permanently removes{' '}
            <strong className="text-gray-900">{totalCount}</strong> prompts
            from your device. Export first if you want a backup — this cannot
            be undone.
          </>
        }
        confirmLabel="Delete all"
        onConfirm={handleClearAll}
        variant="danger"
      />

      {/* Bulk-delete confirmation */}
      <Dialog
        open={bulkDeleteDialogOpen}
        onClose={() => setBulkDeleteDialogOpen(false)}
        title={`Delete ${selected.size} prompt${selected.size === 1 ? '' : 's'}?`}
        description="This cannot be undone."
        confirmLabel="Delete"
        onConfirm={handleBulkDelete}
        variant="danger"
      />

      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onConsentChanged={({ consentGiven: c }) => setConsentGiven(c)}
      />

      {/* Community consent modal */}
      <Dialog
        open={consentModalOpen}
        onClose={() => setConsentModalOpen(false)}
        title="Join the Community"
        description={
          <div className="space-y-3 text-sm text-gray-600">
            <p>
              Community Prompts lets you browse and reuse prompts shared by other
              Promptory users.
            </p>
            <p>
              To access this, we anonymize your saved prompts and include them in our
              shared dataset. Your personal information is never shared.
            </p>
            <a
              href="https://promptory.chat/privacy"
              target="_blank"
              rel="noreferrer"
              className="text-brand-600 underline hover:text-brand-700"
            >
              Read full policy
            </a>
          </div>
        }
        confirmLabel="Accept & Browse Community"
        onConfirm={handleAcceptConsent}
        variant="default"
      />
    </div>
  );
}

const PLATFORM_LAUNCHERS: Array<{ name: string; url: string; color: string }> = [
  { name: 'ChatGPT', url: 'https://chatgpt.com/', color: '#10a37f' },
  { name: 'Claude', url: 'https://claude.ai/', color: '#d97706' },
  { name: 'Gemini', url: 'https://gemini.google.com/', color: '#4285f4' },
  { name: 'Perplexity', url: 'https://www.perplexity.ai/', color: '#6366f1' },
  { name: 'Grok', url: 'https://grok.com/', color: '#1a1a1a' },
  { name: 'Copilot', url: 'https://copilot.microsoft.com/', color: '#0078d4' },
];

function EmptyState({
  search,
  filterLabel,
}: {
  search: string;
  filterLabel: string | null;
}) {
  // Search + filter empty states keep the simple single-line layout.
  if (search || filterLabel) {
    return (
      <div className="flex h-60 flex-col items-center justify-center px-4 text-center">
        <p className="mb-1 text-base text-gray-700">
          {search
            ? 'No prompts match your search'
            : `No prompts in ${filterLabel} yet`}
        </p>
        <p className="max-w-md text-sm text-gray-400">
          {search
            ? 'Try a different search term, or clear the filter on the left.'
            : 'Prompts you capture that match this filter will show up here automatically.'}
        </p>
      </div>
    );
  }

  // First-time empty state: invite the user to start a conversation on any
  // supported platform. Cards open in a new tab so the dashboard stays open.
  return (
    <div className="flex flex-col items-center px-4 py-10 text-center">
      <div className="text-4xl mb-3">✨</div>
      <p className="mb-1 text-lg font-semibold text-gray-900">
        No prompts saved yet
      </p>
      <p className="max-w-md text-sm text-gray-500 mb-6">
        Try it now — pick a platform. Promptory captures every prompt you
        send automatically.
      </p>
      <div className="grid w-full max-w-2xl grid-cols-2 gap-3 sm:grid-cols-3">
        {PLATFORM_LAUNCHERS.map((p) => (
          <a
            key={p.name}
            href={p.url}
            target="_blank"
            rel="noreferrer"
            className="group flex items-center gap-3 rounded-xl border border-gray-200 bg-white px-4 py-3 text-left transition-all hover:-translate-y-0.5 hover:border-brand-500 hover:shadow-sm"
          >
            <span
              className="h-2.5 w-2.5 flex-shrink-0 rounded-full"
              style={{ background: p.color }}
            />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-gray-900">
                {p.name}
              </div>
              <div className="text-xs text-gray-400 group-hover:text-brand-600">
                Open →
              </div>
            </div>
          </a>
        ))}
      </div>
    </div>
  );
}

function CommunityTab({
  consentGiven,
  onOpenSetup,
}: {
  consentGiven: boolean;
  onOpenSetup: () => void;
}) {
  if (!consentGiven) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
        <div className="mb-4 text-4xl">🤐</div>
        <h2 className="mb-2 text-lg font-semibold text-gray-900">
          Community sharing is off
        </h2>
        <p className="max-w-sm text-sm text-gray-500">
          You haven't opted in to contribute prompts to the community library
          yet. You can change this anytime — sharing helps everyone build a
          better collection.
        </p>
        <button
          onClick={onOpenSetup}
          className="mt-6 rounded-md bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700"
        >
          Open setup to opt in
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
      <div className="mb-4 text-4xl">🌐</div>
      <h2 className="mb-2 text-lg font-semibold text-gray-900">You're in!</h2>
      <p className="max-w-sm text-sm text-gray-500">
        Community prompts are coming soon. You'll be among the first to see
        them when they launch.
      </p>
      <p className="mt-3 text-xs text-gray-400">
        Your anonymized prompts help build this library for everyone.
      </p>
    </div>
  );
}
