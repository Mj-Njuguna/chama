import { useState } from 'react';
import { StyleSheet, Switch, View } from 'react-native';

import { type MessageKey, t } from '../../i18n';
import { colors, space } from '../../theme';
import {
  Banner,
  Button,
  Card,
  EmptyState,
  Heading,
  HeroIcon,
  Icon,
  Screen,
  Skeleton,
  Text,
  toneFor,
} from '../../ui';
import type { MeMembership } from '../chamas/chamaApi';

/** What the screen asks for: the server answers with an error message key, or null when done. */
export type InvitationActions = {
  /** Accept (with the invite terms) and switch to the chama. */
  readonly accept: (chamaId: string, scheduledStkOptIn: boolean) => Promise<MessageKey | null>;
  readonly decline: (chamaId: string) => Promise<MessageKey | null>;
};

type View_ =
  | { readonly kind: 'list' }
  | { readonly kind: 'join'; readonly invite: MeMembership }
  | { readonly kind: 'decline'; readonly invite: MeMembership };

const TERMS: readonly MessageKey[] = [
  'invitations.terms.records',
  'invitations.terms.messages',
  'invitations.terms.rules',
];

/**
 * Pending invitations of the signed-in phone number (GET /me memberships with status
 * `invited`). Shown after sign-in before anything else while some are pending, and from the
 * profile screen later. Joining shows the chama's invite terms and the due-date M-Pesa prompt
 * choice (on by default) first; declining asks for confirmation.
 */
export function InvitationsScreen({
  invites,
  loading,
  loadFailed,
  onRetry,
  actions,
  onClose,
  closeLabel,
}: {
  invites: readonly MeMembership[];
  loading: boolean;
  /** /me could not be read: the message to show (offline or failed). */
  loadFailed: MessageKey | null;
  onRetry: () => void;
  actions: InvitationActions;
  /** "Not now" after sign-in, "Back" from the profile. */
  onClose: () => void;
  closeLabel: MessageKey;
}) {
  const [view, setView] = useState<View_>({ kind: 'list' });
  const [stk, setStk] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<MessageKey | null>(null);

  async function run(action: () => Promise<MessageKey | null>): Promise<void> {
    setBusy(true);
    setMessage(null);
    try {
      const error = await action();
      setMessage(error);
      if (error === null || error === 'invitations.gone') setView({ kind: 'list' });
    } finally {
      setBusy(false);
    }
  }

  const status =
    message !== null ? (
      <Banner
        tone={message === 'invitations.gone' ? 'info' : toneFor(message)}
        message={t(message)}
        testID="invitations-message"
      />
    ) : null;

  if (view.kind === 'join') {
    const chama = view.invite.chama_name;
    return (
      <Screen
        testID="invitation-join"
        footer={
          <>
            <Button
              label={t('invitations.join.confirm', { chama })}
              busy={busy}
              onPress={() => void run(() => actions.accept(view.invite.chama_id, stk))}
            />
            <Button
              variant="quiet"
              label={t('common.back')}
              disabled={busy}
              onPress={() => setView({ kind: 'list' })}
            />
          </>
        }
      >
        <HeroIcon name="group-add" />
        <Heading level="display">{t('invitations.join.title', { chama })}</Heading>
        <Text tone="secondary">{t('invitations.join.intro')}</Text>
        <View style={styles.terms}>
          {TERMS.map((key) => (
            <View key={key} style={styles.term}>
              <Icon name="check" color={colors.textPrimary} />
              <Text style={styles.flex}>{t(key)}</Text>
            </View>
          ))}
        </View>
        <Card>
          <View style={styles.switchRow}>
            <View style={styles.flex}>
              <Text variant="bodyStrong">{t('settings.scheduledStk')}</Text>
              <Text variant="small" tone="secondary">
                {t('settings.scheduledStkHint')}
              </Text>
            </View>
            <Switch
              accessibilityLabel={t('settings.scheduledStk')}
              value={stk}
              onValueChange={setStk}
              disabled={busy}
              trackColor={{ false: colors.borderStrong, true: colors.primary }}
              thumbColor={colors.textPrimary}
              testID="invitation-stk"
            />
          </View>
        </Card>
        {status}
      </Screen>
    );
  }

  if (view.kind === 'decline') {
    const chama = view.invite.chama_name;
    return (
      <Screen
        testID="invitation-decline"
        centered
        footer={
          <>
            <Button
              variant="destructive"
              icon="close"
              label={t('invitations.decline.confirm')}
              busy={busy}
              onPress={() => void run(() => actions.decline(view.invite.chama_id))}
            />
            <Button
              variant="quiet"
              label={t('common.back')}
              disabled={busy}
              onPress={() => setView({ kind: 'list' })}
            />
          </>
        }
      >
        <Heading level="title">{t('invitations.decline.title', { chama })}</Heading>
        <Text tone="secondary">{t('invitations.decline.body')}</Text>
        {status}
      </Screen>
    );
  }

  return (
    <Screen testID="invitations" footer={<Button variant="quiet" label={t(closeLabel)} onPress={onClose} />}>
      <Heading level="display">{t('invitations.title')}</Heading>
      {loading ? (
        <Skeleton lines={2} label={t('common.loading')} />
      ) : loadFailed !== null && invites.length === 0 ? (
        <Banner
          tone={toneFor(loadFailed)}
          message={t(loadFailed)}
          action={{ label: t('common.retry'), onPress: onRetry }}
        />
      ) : invites.length === 0 ? (
        <EmptyState icon="mail-outline" body={t('invitations.empty')} testID="invitations-empty" />
      ) : (
        <>
          <Text tone="secondary">{t('invitations.intro')}</Text>
          {status}
          {invites.map((invite) => (
            <Card key={invite.chama_id} testID={`invite-${invite.chama_id}`}>
              <Text variant="heading">{invite.chama_name}</Text>
              <Text variant="small" tone="secondary">
                {t('invitations.invitedAs', { role: t(`role.${invite.role}`) })}
              </Text>
              <View style={styles.actions}>
                <Button
                  style={styles.flex}
                  label={t('invitations.join')}
                  onPress={() => {
                    setMessage(null);
                    setStk(true);
                    setView({ kind: 'join', invite });
                  }}
                />
                <Button
                  variant="quiet"
                  label={t('invitations.decline')}
                  onPress={() => {
                    setMessage(null);
                    setView({ kind: 'decline', invite });
                  }}
                />
              </View>
            </Card>
          ))}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  terms: { gap: space.sm },
  term: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  actions: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.xs },
});
