import { t } from '../../i18n';
import { Banner, Button, Loading, Screen } from '../../ui';
import type { ReadError } from './useAuthedQuery';

/** Notice above cached data after a failed refresh (offline or server error). */
export function StaleNotice({ error }: { error: ReadError | null }) {
  if (error === null) return null;
  return (
    <Banner
      tone={error.failure === 'offline' ? 'offline' : 'warning'}
      message={t(error.failure === 'offline' ? 'common.offline' : 'common.staleFailed')}
      testID="stale-notice"
    />
  );
}

/** Full-screen state when there is nothing cached to show. */
export function NoData({
  loading,
  error,
  onRetry,
  notice,
}: {
  loading: boolean;
  error: ReadError | null;
  onRetry: () => void;
  /** Shown above the error (e.g. opened offline with the phone's screen lock). */
  notice?: string;
}) {
  if (loading || error === null) return <Loading label={t('common.loading')} />;
  return (
    <Screen testID="no-data" centered footer={<Button label={t('common.retry')} onPress={onRetry} />}>
      {notice === undefined ? null : <Banner tone="info" message={notice} />}
      <Banner
        tone={error.failure === 'offline' ? 'offline' : 'error'}
        message={t(error.failure === 'offline' ? 'common.offlineEmpty' : 'common.failed')}
      />
    </Screen>
  );
}
