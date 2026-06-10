import { useEffect, useState, useCallback } from 'react';
import { Clipboard, LayoutDashboard, RefreshCw, Star, Trash2 } from 'lucide-react';
import type { Prompt, AIPlatform } from '../../lib/types';
import {
  getRecentPrompts,
  searchPrompts,
  getFavorites,
  getPromptsByPlatform,
  getPromptCount,
  deleteAllPrompts,
  getSettings,
  markReviewPromptShown,
  markOnboardingShown,
} from '../../lib/storage';
import { db } from '../../lib/db';
import { PromptCard } from '../../components/PromptCard';
import { SearchBar } from '../../components/SearchBar';
import {
  Button,
  Dialog,
  Logo,
  PromptCardSkeleton,
  useToast,
} from '../../components/ui';
import { getPlatformInfo } from '../../lib/platform';

type FilterType =
  | { kind: 'recent' }
  | { kind: 'favorites' }
  | { kind: 'platform'; platform: AIPlatform };

const platformChips: AIPlatform[] = [
  'chatgpt',
  'gemini',
  'claude',
  'perplexity',
  'grok',
  'copilot',
];

export default function App() {
  const { toast } = useToast();
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterType>({ kind: 'recent' });
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [clearDialogOpen, setClearDialogOpen] = useState(false);
  const [showReviewBanner, setShowReviewBanner] = useState(false);
  const [showOnboardingBanner, setShowOnboardingBanner] = useState(false);
  // Two-step review flow: rate first, then either go to CWS (5★) or
  // collect feedback internally (< 5★) so we don't get bad public reviews
  // from solvable problems.
  const [reviewStep, setReviewStep] = useState<'rate' | 'feedback'>('rate');
  const [feedbackRating, setFeedbackRating] = useState(0);
  const [feedbackText, setFeedbackText] = useState('');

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
        default:
          results = await getRecentPrompts(100);
      }
    }

    setPrompts(results);
    setTotalCount(await getPromptCount());
    setLoading(false);
  }, [search, filter]);

  useEffect(() => {
    const timer = setTimeout(loadPrompts, search ? 300 : 0);
    return () => clearTimeout(timer);
  }, [loadPrompts, search]);

  const checkReviewPrompt = useCallback(async () => {
    const [count, settings] = await Promise.all([
      getPromptCount(),
      getSettings(),
    ]);
    if (count >= 10 && !settings.reviewPromptShown) {
      setShowReviewBanner(true);
    }
  }, []);

  useEffect(() => {
    checkReviewPrompt();
  }, [checkReviewPrompt]);

  useEffect(() => {
    getSettings().then((s) => {
      if (!s.onboardingShown) setShowOnboardingBanner(true);
    });
    chrome.runtime
      .sendMessage({ type: 'TRACK', event: 'sidepanel_opened' })
      .catch(() => {/* fire-and-forget */});
  }, []);

  useEffect(() => {
    const handleMessage = (message: { type: string }) => {
      if (message.type === 'SHOW_REVIEW_PROMPT') {
        checkReviewPrompt();
      } else if (message.type === 'PROMPT_SAVED') {
        // Live-update: refresh whenever the background saves a new prompt.
        // Dexie hooks don't fire across contexts, so this is the bridge.
        loadPrompts();
      }
    };
    chrome.runtime.onMessage.addListener(handleMessage);
    return () => chrome.runtime.onMessage.removeListener(handleMessage);
  }, [checkReviewPrompt, loadPrompts]);

  const openDashboard = () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('/dashboard.html') });
  };

  function openCompareDashboard(promptText?: string) {
    const url = new URL(chrome.runtime.getURL('/dashboard.html'));
    url.searchParams.set('tab', 'compare');
    if (promptText) url.searchParams.set('prompt', promptText);
    chrome.tabs.create({ url: url.toString() });
  }

  const handleClearAll = async () => {
    await deleteAllPrompts();
    toast(`Deleted ${totalCount} prompts`, 'success');
  };

  const handleDismissReview = async () => {
    await markReviewPromptShown();
    setShowReviewBanner(false);
    setReviewStep('rate');
    setFeedbackRating(0);
    setFeedbackText('');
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

  const handleRateStar = (stars: number) => {
    setFeedbackRating(stars);
    if (stars === 5) {
      // Send happy users straight to the public review page.
      chrome.tabs.create({
        url: 'https://chromewebstore.google.com/detail/hbaodafglfcggljhdefilahgcpipcckg/reviews',
      });
      void handleDismissReview();
    } else {
      // Capture critical feedback privately before they post a 1-2★ public review.
      setReviewStep('feedback');
    }
  };

  const handleSendFeedback = async () => {
    // Optimistic dismiss — UX feels instant, network failure is logged
    // but doesn't block the user (their feedback is unrecoverable
    // anyway, since they only get one shot at the modal).
    void handleDismissReview();
    toast('Thanks for the feedback!', 'success');

    try {
      const res = await fetch('https://api.promptory.chat/v1/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rating: feedbackRating,
          message: feedbackText.trim() || undefined,
          version: chrome.runtime.getManifest().version,
          source: 'sidepanel',
        }),
      });
      if (!res.ok) {
        console.warn('[Promptory] feedback API returned', res.status);
      }
    } catch (err) {
      console.warn('[Promptory] feedback POST failed', err);
    }
  };

  // Paste prompt text into the active AI tool's input field.
  const pasteIntoActive = async (text: string) => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) {
      toast('No active tab found', 'error');
      return;
    }

    try {
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (t: string) => {
          const input =
            document.querySelector<HTMLTextAreaElement | HTMLElement>(
              'textarea, [contenteditable="true"]',
            );
          if (!input) return false;

          if (input instanceof HTMLTextAreaElement) {
            input.value = t;
            input.dispatchEvent(new Event('input', { bubbles: true }));
          } else {
            input.textContent = t;
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }
          input.focus();
          return true;
        },
        args: [text],
      });

      if (result?.result) {
        toast('Pasted into active page', 'success');
      } else {
        toast('No input field found on this page', 'error');
      }
    } catch (err) {
      console.warn('[Promptory] Paste failed', err);
      toast('Paste failed — open an AI tool first', 'error');
    }
  };

  const chipClass = (active: boolean, bg?: string) =>
    `text-xs px-2.5 py-1 rounded-full font-medium transition-colors whitespace-nowrap ${
      active
        ? bg
          ? 'text-white'
          : 'bg-brand-600 text-white'
        : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
    }`;

  return (
    <div className="flex h-screen flex-col bg-white">
      {/* Header */}
      <header className="border-b border-gray-200 px-3 py-2">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Logo size={24} />
            <h1 className="text-sm font-semibold text-gray-900">Promptory</h1>
            {totalCount > 0 && (
              <span className="text-xs text-gray-400">{totalCount}</span>
            )}
          </div>
          <div className="flex items-center gap-1">
            {totalCount > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setClearDialogOpen(true)}
                leadingIcon={<Trash2 className="h-3 w-3" />}
                title="Clear all prompts"
              >
                Clear
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => loadPrompts()}
              title="Refresh"
              aria-label="Refresh prompt list"
            >
              <RefreshCw className="h-3 w-3" />
            </Button>
            <Button variant="primary" size="sm" onClick={() => openCompareDashboard()}>
              New comparison
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={openDashboard}
              leadingIcon={<LayoutDashboard className="h-3 w-3" />}
              className="text-brand-600 hover:bg-brand-50 hover:text-brand-700"
              title="Open full library"
            >
              Library
            </Button>
          </div>
        </div>

        <SearchBar value={search} onChange={setSearch} />

        {/* Filter chips */}
        <div className="mt-2 flex items-center gap-1 overflow-x-auto pb-1">
          <button
            onClick={() => setFilter({ kind: 'recent' })}
            className={chipClass(filter.kind === 'recent')}
          >
            Recent
          </button>
          <button
            onClick={() => setFilter({ kind: 'favorites' })}
            className={chipClass(filter.kind === 'favorites')}
          >
            Favorites
          </button>
          {platformChips.map((p) => {
            const info = getPlatformInfo(p);
            const active = filter.kind === 'platform' && filter.platform === p;
            return (
              <button
                key={p}
                onClick={() => setFilter({ kind: 'platform', platform: p })}
                className={chipClass(active, info.color)}
                style={
                  active
                    ? { backgroundColor: info.color, color: 'white' }
                    : undefined
                }
              >
                {info.label}
              </button>
            );
          })}
        </div>
      </header>

      {showOnboardingBanner && (
        <div className="mx-3 mt-2 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2">
          <p className="text-xs font-medium text-brand-800">Finish setup</p>
          <p className="mt-0.5 text-xs text-brand-700">
            Choose your privacy preferences — analytics &amp; community.
          </p>
          <div className="mt-2 flex items-center justify-between">
            <button
              onClick={handleOpenSetup}
              className="text-xs font-medium text-brand-700 underline-offset-2 hover:underline"
            >
              Open setup →
            </button>
            <button
              onClick={handleDismissOnboardingBanner}
              className="text-xs text-brand-600 hover:text-brand-800"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {showReviewBanner && reviewStep === 'rate' && (
        <div className="mx-3 mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
          <p className="text-xs font-medium text-amber-800">
            ⚡ You've saved 10 prompts!
          </p>
          <p className="mt-0.5 text-xs text-amber-700">
            How's Promptory so far?
          </p>
          <div className="mt-2 flex items-center justify-between">
            <div className="flex gap-1">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  onClick={() => handleRateStar(n)}
                  className="rounded p-1 text-amber-500 transition-transform hover:scale-110 hover:text-amber-600"
                  aria-label={`Rate ${n} star${n === 1 ? '' : 's'}`}
                >
                  <Star className="h-4 w-4 fill-current" />
                </button>
              ))}
            </div>
            <button
              onClick={handleDismissReview}
              className="text-xs text-amber-600 hover:text-amber-800"
            >
              Maybe later
            </button>
          </div>
        </div>
      )}

      {showReviewBanner && reviewStep === 'feedback' && (
        <div className="mx-3 mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
          <p className="text-xs font-medium text-amber-800">
            Sorry it's not perfect — what would make it better?
          </p>
          <p className="mt-0.5 text-xs text-amber-700">
            Your feedback goes straight to the team.
          </p>
          <textarea
            value={feedbackText}
            onChange={(e) => setFeedbackText(e.target.value)}
            placeholder="What could we improve?"
            rows={3}
            className="mt-2 w-full rounded border border-amber-300 bg-white px-2 py-1 text-xs text-gray-900 placeholder-gray-400 focus:border-amber-500 focus:outline-none"
          />
          <div className="mt-2 flex gap-2">
            <button
              onClick={handleSendFeedback}
              className="rounded bg-amber-500 px-2 py-1 text-xs font-medium text-white hover:bg-amber-600"
            >
              Send feedback
            </button>
            <button
              onClick={handleDismissReview}
              className="text-xs text-amber-600 hover:text-amber-800"
            >
              Skip
            </button>
          </div>
        </div>
      )}

      {/* Prompt list */}
      <div className="flex-1 overflow-y-auto px-3 pt-1 pb-2">
        {loading ? (
          <>
            <PromptCardSkeleton />
            <PromptCardSkeleton />
            <PromptCardSkeleton />
          </>
        ) : prompts.length === 0 ? (
          <EmptyState search={search} filter={filter} />
        ) : (
          prompts.map((prompt) => (
            <div
              key={prompt.id}
              className="group relative"
              onClick={() =>
                setExpandedId(expandedId === prompt.id ? null : prompt.id)
              }
            >
              <PromptCard
                prompt={prompt}
                compact={expandedId !== prompt.id}
                onUpdate={loadPrompts}
              />
              {/* Paste button — appears on hover */}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  pasteIntoActive(prompt.promptText);
                }}
                aria-label="Paste into active page"
                title="Paste into active AI tool"
                className="absolute right-10 top-3 flex items-center gap-1 rounded border border-gray-200 bg-white px-1.5 py-0.5 text-xs text-gray-500 opacity-0 transition-opacity hover:text-brand-600 group-hover:opacity-100"
              >
                <Clipboard className="h-3 w-3" />
                Paste
              </button>
            </div>
          ))
        )}
      </div>

      <Dialog
        open={clearDialogOpen}
        onClose={() => setClearDialogOpen(false)}
        title="Delete all prompts?"
        description={
          <>
            This permanently removes{' '}
            <strong className="text-gray-900">{totalCount}</strong> prompts from
            your device. This action cannot be undone.
          </>
        }
        confirmLabel="Delete all"
        onConfirm={handleClearAll}
        variant="danger"
      />
    </div>
  );
}

function EmptyState({
  search,
  filter,
}: {
  search: string;
  filter: FilterType;
}) {
  let title: string;
  if (search) {
    title = 'No prompts match your search';
  } else if (filter.kind === 'favorites') {
    title = 'No favorites yet';
  } else if (filter.kind === 'platform') {
    title = `No ${getPlatformInfo(filter.platform).label} prompts yet`;
  } else {
    title = 'No prompts saved yet';
  }

  return (
    <div className="flex h-60 flex-col items-center justify-center px-4 text-center">
      <p className="mb-1 text-sm text-gray-700">{title}</p>
      <p className="text-xs text-gray-400">
        Start chatting with any AI tool and your prompts will appear here.
      </p>
    </div>
  );
}
