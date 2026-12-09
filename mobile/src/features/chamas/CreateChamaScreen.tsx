import { useState } from 'react';

import { t } from '../../i18n';
import { Banner, Button, Heading, HeroIcon, Screen, Text, TextField } from '../../ui';

const MAX_NAME = 120;

/**
 * Create a chama by name. The creator becomes its chair and it becomes the active chama. The
 * constitution (contributions, fines, loan rules) is set up next, in the Governance tab.
 */
export function CreateChamaScreen({
  onCreate,
  onCancel,
  onProfile,
}: {
  /** Resolves to an error message, or null on success. */
  onCreate: (name: string) => Promise<string | null>;
  /** Absent when the user has no chama yet. */
  onCancel?: () => void;
  /** Profile: invitations and sign out, also before any chama exists. */
  onProfile?: () => void;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();

  async function submit(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      setError(await onCreate(trimmed));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen testID="create-chama">
      <HeroIcon name="groups" />
      <Heading level="display">{t('chamas.create.title')}</Heading>
      <Text tone="secondary">{t('chamas.create.explain')}</Text>
      <TextField
        label={t('chamas.create.name')}
        hint={t('chamas.create.nameHint')}
        value={name}
        onChangeText={setName}
        maxLength={MAX_NAME}
        testID="chama-name"
      />
      {error !== null ? <Banner tone="error" message={error} /> : null}
      <Button
        label={t('chamas.create.submit')}
        busy={busy}
        disabled={trimmed === ''}
        onPress={() => void submit()}
      />
      {onCancel !== undefined ? (
        <Button variant="quiet" label={t('common.cancel')} onPress={onCancel} />
      ) : null}
      {onProfile !== undefined ? (
        <Button variant="secondary" icon="person-outline" label={t('profile.open')} onPress={onProfile} />
      ) : null}
    </Screen>
  );
}
