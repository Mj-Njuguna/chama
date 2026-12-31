import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { t } from '../../i18n';
import { space } from '../../theme';
import { Banner, Button, Loading, Text } from '../../ui';
import { StaleNotice } from '../shell/QueryStates';
import type { ReadError } from '../shell/useAuthedQuery';

/**
 * Loading, error, offline and empty states for one server read inside a screen section. Cached
 * data stays visible read-only with a notice when a refresh fails.
 */
export function QueryBlock<T>({
  query,
  isEmpty,
  emptyText,
  children,
}: {
  query: UseQueryResult<T, ReadError>;
  isEmpty?: (data: T) => boolean;
  emptyText?: string;
  children: (data: T) => ReactNode;
}) {
  if (query.data === undefined) {
    if (query.error === null) return <Loading label={t('common.loading')} />;
    const offline = query.error.failure === 'offline';
    return (
      <View style={styles.stack} testID="block-error">
        <Banner
          tone={offline ? 'offline' : 'error'}
          message={t(offline ? 'common.offlineEmpty' : 'common.failed')}
        />
        <Button variant="secondary" label={t('common.retry')} onPress={() => void query.refetch()} />
      </View>
    );
  }
  const data = query.data;
  return (
    <View style={styles.stack}>
      <StaleNotice error={query.error} />
      {isEmpty?.(data) === true && emptyText !== undefined ? (
        <Text tone="secondary" style={styles.empty}>
          {emptyText}
        </Text>
      ) : (
        children(data)
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.sm },
  empty: { paddingVertical: space.xs },
});
