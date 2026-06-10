import type {
  AIPlatform,
  CompareErrorCode,
  Comparison,
  ComparisonResult,
  ComparisonResultStatus,
} from './types';

export const COMPARE_TERMINAL_RESULT_STATUSES = [
  'done',
  'partial',
  'error',
  'stopped',
] as const satisfies ComparisonResultStatus[];

export const COMPARE_TERMINAL_COMPARISON_STATUSES = [
  'done',
  'partial',
  'error',
  'stopped',
] as const satisfies Comparison['status'][];

export interface CompareJob {
  comparisonId: string;
  resultId: string;
  tabId: number;
  platform: AIPlatform;
  role: ComparisonResult['role'];
  promptText: string;
  stateVersion: number;
}

export interface CompareResultReport {
  comparisonId: string;
  resultId: string;
  status: ComparisonResultStatus;
  responseText?: string;
  maybeIncomplete?: boolean;
  turnIndexAtSubmit?: number | null;
  errorCode?: CompareErrorCode | null;
  errorMessage?: string | null;
}

export type CompareMessage =
  | { type: 'START_COMPARISON'; payload: { comparisonId: string } }
  | { type: 'RETRY_RESULT'; payload: { resultId: string } }
  | { type: 'STOP_COMPARISON'; payload: { comparisonId: string; resultId?: string } }
  | { type: 'GET_JOB'; payload: { tabId: number; platform: AIPlatform } }
  | { type: 'JOB_STATUS'; payload: { resultId: string; status: ComparisonResultStatus; stateVersion: number } }
  | { type: 'BROADCAST_RESULT'; payload: CompareResultReport }
  | { type: 'RUN_JOB'; payload: { job: CompareJob } }
  | { type: 'STOP_JOB'; payload: { resultId: string } }
  | { type: 'COMPARISON_UPDATED'; payload: { comparisonId: string } };

export interface CompareErrorUi {
  title: string;
  description: string;
  retryable: boolean;
}

export function isTerminalComparisonResultStatus(
  status: ComparisonResultStatus,
): boolean {
  return COMPARE_TERMINAL_RESULT_STATUSES.includes(
    status as (typeof COMPARE_TERMINAL_RESULT_STATUSES)[number],
  );
}

export function compareErrorToUi(code: CompareErrorCode): CompareErrorUi {
  const map: Record<CompareErrorCode, CompareErrorUi> = {
    permission_missing: {
      title: 'Permission missing',
      description: 'Promptory could not access chrome.storage.session.',
      retryable: false,
    },
    platform_not_configured: {
      title: 'Platform not configured',
      description: 'This AI needs verified Compare selectors before it can run.',
      retryable: false,
    },
    tab_create_failed: {
      title: 'Tab could not open',
      description: 'Promptory could not open this AI tab.',
      retryable: true,
    },
    tab_group_failed: {
      title: 'Tab group unavailable',
      description: 'The comparison can continue without grouping.',
      retryable: false,
    },
    tab_closed: {
      title: 'Tab closed',
      description: 'The AI tab was closed before the answer finished.',
      retryable: true,
    },
    navigation_timeout: {
      title: 'Page did not load',
      description: 'The AI page did not finish loading in time.',
      retryable: true,
    },
    login_required: {
      title: 'Sign in required',
      description: 'Open this AI tab, sign in, then retry this column.',
      retryable: true,
    },
    composer_not_found: {
      title: 'Composer not found',
      description: 'Promptory could not find the prompt box on this page.',
      retryable: true,
    },
    composer_disabled: {
      title: 'Composer disabled',
      description: 'The prompt box is visible but not ready for typing.',
      retryable: true,
    },
    typing_failed: {
      title: 'Typing failed',
      description: 'Promptory could not place the prompt text in the composer.',
      retryable: true,
    },
    submit_control_not_found: {
      title: 'Submit control not found',
      description: 'Promptory could not find a send button or working keyboard submit.',
      retryable: true,
    },
    submit_failed: {
      title: 'Submit failed',
      description: 'The AI site did not accept the submitted prompt.',
      retryable: true,
    },
    turn_not_detected: {
      title: 'Turn not detected',
      description: 'Promptory could not match the answer to the submitted prompt.',
      retryable: true,
    },
    response_timeout: {
      title: 'Response timed out',
      description: 'The AI response did not finish before the time limit.',
      retryable: true,
    },
    response_empty: {
      title: 'Empty response',
      description: 'The AI returned no readable answer text.',
      retryable: true,
    },
    response_maybe_incomplete: {
      title: 'Response may be incomplete',
      description: 'Promptory captured the visible answer after the time limit.',
      retryable: true,
    },
    capture_firewall_failed: {
      title: 'Privacy guard failed',
      description: 'Promptory stopped before typing because passive capture was not suppressed.',
      retryable: false,
    },
    storage_write_failed: {
      title: 'Storage write failed',
      description: 'Promptory could not save comparison progress locally.',
      retryable: true,
    },
    orchestrator_stopped: {
      title: 'Comparison stopped',
      description: 'The comparison was stopped before this answer finished.',
      retryable: true,
    },
    extension_context_invalidated: {
      title: 'Extension restarted',
      description: 'The extension service worker restarted during this comparison.',
      retryable: true,
    },
    unknown: {
      title: 'Unknown error',
      description: 'Promptory hit an unexpected comparison error.',
      retryable: true,
    },
  };
  return map[code];
}
