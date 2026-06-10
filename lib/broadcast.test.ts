import { describe, expect, it } from 'vitest';
import {
  COMPARE_TERMINAL_RESULT_STATUSES,
  compareErrorToUi,
  isTerminalComparisonResultStatus,
} from './broadcast';

describe('compare broadcast protocol', () => {
  it('classifies only durable result terminal states as terminal', () => {
    expect(COMPARE_TERMINAL_RESULT_STATUSES).toEqual([
      'done',
      'partial',
      'error',
      'stopped',
    ]);
    expect(isTerminalComparisonResultStatus('done')).toBe(true);
    expect(isTerminalComparisonResultStatus('streaming')).toBe(false);
  });

  it('maps login_required to deterministic retryable UI copy', () => {
    expect(compareErrorToUi('login_required')).toEqual({
      title: 'Sign in required',
      description: 'Open this AI tab, sign in, then retry this column.',
      retryable: true,
    });
  });
});
