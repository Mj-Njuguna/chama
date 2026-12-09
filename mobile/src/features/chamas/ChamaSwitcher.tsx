import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { t } from '../../i18n';
import { space } from '../../theme';
import { Banner, Button, EmptyState, Heading, ListGroup, ListRow, Screen } from '../../ui';
import type { MeMembership } from './chamaApi';

/**
 * Lists the user's chamas (from GET /me) and switches the session's active chama through the
 * server. The server decides; this screen never assumes a switch worked.
 */
export function ChamaSwitcher({
  memberships,
  activeChamaId,
  onSwitch,
  onCreate,
  onClose,
}: {
  memberships: readonly MeMembership[];
  activeChamaId: string | null;
  /** Resolves to an error message key on failure, or null on success. */
  onSwitch: (chamaId: string) => Promise<string | null>;
  onCreate: () => void;
  /** Absent when a chama must be chosen before anything else. */
  onClose?: () => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const active = memberships.filter((m) => m.status === 'active');

  async function choose(chamaId: string): Promise<void> {
    if (chamaId === activeChamaId) {
      onClose?.();
      return;
    }
    setBusyId(chamaId);
    setError(null);
    try {
      setError(await onSwitch(chamaId));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Screen
      testID="chama-switcher"
      footer={<Button label={t('chamas.create.open')} icon="add" onPress={onCreate} />}
    >
      <View style={styles.header}>
        <View style={styles.flex}>
          <Heading level="display">{t('chamas.switcher.title')}</Heading>
        </View>
        {onClose !== undefined ? (
          <Button variant="quiet" label={t('common.close')} onPress={onClose} />
        ) : null}
      </View>
      {active.length === 0 ? (
        <EmptyState icon="groups" body={t('chamas.switcher.empty')} />
      ) : (
        <ListGroup>
          {active.map((item, i) => (
            <ListRow
              key={item.chama_id}
              icon="groups"
              title={item.chama_name}
              subtitle={t(`role.${item.role}`)}
              selected={item.chama_id === activeChamaId}
              busy={busyId === item.chama_id}
              disabled={busyId !== null}
              onPress={() => void choose(item.chama_id)}
              testID={`chama-${item.chama_id}`}
              last={i === active.length - 1}
            />
          ))}
        </ListGroup>
      )}
      {error !== null ? <Banner tone="error" message={error} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
});
