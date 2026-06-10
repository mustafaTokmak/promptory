import type { AIPlatform } from '../../../lib/types';
import { getPlatformInfo } from '../../../lib/platform';
import { Dialog } from '../../../components/ui';

export function ComparePreflightDialog({
  open,
  promptText,
  platforms,
  firstUse,
  loginStateByPlatform,
  onConfirm,
  onClose,
}: {
  open: boolean;
  promptText: string;
  platforms: AIPlatform[];
  firstUse: boolean;
  loginStateByPlatform?: Map<AIPlatform, 'signed-out' | 'unknown'>;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={firstUse ? 'Use Promptory Compare?' : 'Start comparison?'}
      description={
        <div className="space-y-3 text-sm text-gray-600">
          <p>
            Promptory will open these sites in a new window and type this prompt into your logged-in accounts, then read the answers. This may be subject to each provider&apos;s terms.
          </p>
          <div className="flex flex-wrap gap-2">
            {platforms.map((platform) => {
              const state = loginStateByPlatform?.get(platform) ?? 'unknown';
              return (
                <span key={platform} className="rounded-md border border-gray-200 px-2 py-1 text-xs">
                  {getPlatformInfo(platform).label}
                  <span className="ml-1 text-gray-400">
                    {state === 'signed-out' ? 'sign-in needed' : 'login unknown'}
                  </span>
                </span>
              );
            })}
          </div>
          {firstUse && (
            <p className="rounded-md bg-brand-50 px-3 py-2 text-xs text-brand-800">
              First use opt-in: Promptory will only type after you confirm each comparison.
            </p>
          )}
          <pre className="max-h-40 overflow-auto rounded-md bg-gray-50 p-3 text-xs whitespace-pre-wrap">{promptText}</pre>
        </div>
      }
      confirmLabel="Start comparison"
      cancelLabel="Cancel"
      onConfirm={onConfirm}
      variant="default"
    />
  );
}
