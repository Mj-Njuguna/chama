import { useState } from 'react';
import { ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button, LinkButton, Loading } from '../../components/ui';
import { type MessageKey, t } from '../../i18n';
import { c } from '../app/theme';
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
      <Text accessibilityLiveRegion="polite" style={styles.error} testID="invitations-message">
        {t(message)}
      </Text>
    ) : null;

  if (view.kind === 'join') {
    const chama = view.invite.chama_name;
    return (
      <SafeAreaView style={styles.screen} testID="invitation-join">
        <ScrollView contentContainerStyle={styles.content}>
          <Text accessibilityRole="header" style={styles.title}>
            {t('invitations.join.title', { chama })}
          </Text>
          <Text style={styles.intro}>{t('invitations.join.intro')}</Text>
          <View style={styles.terms}>
            {TERMS.map((key) => (
              <View key={key} style={styles.term}>
                <View style={styles.bullet} importantForAccessibility="no-hide-descendants" />
                <Text style={styles.termText}>{t(key)}</Text>
              </View>
            ))}
          </View>
          <View style={styles.switchRow}>
            <View style={styles.switchText}>
              <Text style={styles.label}>{t('settings.scheduledStk')}</Text>
              <Text style={styles.note}>{t('settings.scheduledStkHint')}</Text>
            </View>
            <Switch
              accessibilityLabel={t('settings.scheduledStk')}
              value={stk}
              onValueChange={setStk}
              disabled={busy}
              testID="invitation-stk"
            />
          </View>
          {status}
        </ScrollView>
        <View style={styles.footer}>
          <Button
            label={t('invitations.join.confirm', { chama })}
            busy={busy}
            onPress={() => void run(() => actions.accept(view.invite.chama_id, stk))}
          />
          <LinkButton label={t('common.back')} disabled={busy} onPress={() => setView({ kind: 'list' })} />
        </View>
      </SafeAreaView>
    );
  }

  if (view.kind === 'decline') {
    const chama = view.invite.chama_name;
    return (
      <SafeAreaView style={styles.screen} testID="invitation-decline">
        <View style={[styles.content, styles.grow]}>
          <Text accessibilityRole="header" style={styles.title}>
            {t('invitations.decline.title', { chama })}
          </Text>
          <Text style={styles.intro}>{t('invitations.decline.body')}</Text>
          {status}
        </View>
        <View style={styles.footer}>
          <Button
            label={t('invitations.decline.confirm')}
            busy={busy}
            onPress={() => void run(() => actions.decline(view.invite.chama_id))}
          />
          <LinkButton label={t('common.back')} disabled={busy} onPress={() => setView({ kind: 'list' })} />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.screen} testID="invitations">
      <ScrollView contentContainerStyle={styles.content}>
        <Text accessibilityRole="header" style={styles.title}>
          {t('invitations.title')}
        </Text>
        {loading ? (
          <Loading label={t('common.loading')} />
        ) : loadFailed !== null && invites.length === 0 ? (
          <View style={styles.block}>
            <Text style={styles.error}>{t(loadFailed)}</Text>
            <LinkButton label={t('common.retry')} onPress={onRetry} />
          </View>
        ) : invites.length === 0 ? (
          <Text style={styles.intro} testID="invitations-empty">
            {t('invitations.empty')}
          </Text>
        ) : (
          <>
            <Text style={styles.intro}>{t('invitations.intro')}</Text>
            {status}
            <View style={styles.list}>
              {invites.map((invite) => (
                <View key={invite.chama_id} style={styles.card} testID={`invite-${invite.chama_id}`}>
                  <Text style={styles.chama}>{invite.chama_name}</Text>
                  <Text style={styles.note}>
                    {t('invitations.invitedAs', { role: t(`role.${invite.role}`) })}
                  </Text>
                  <View style={styles.actions}>
                    <View style={styles.grow}>
                      <Button
                        label={t('invitations.join')}
                        onPress={() => {
                          setMessage(null);
                          setStk(true);
                          setView({ kind: 'join', invite });
                        }}
                      />
                    </View>
                    <LinkButton
                      label={t('invitations.decline')}
                      onPress={() => {
                        setMessage(null);
                        setView({ kind: 'decline', invite });
                      }}
                    />
                  </View>
                </View>
              ))}
            </View>
          </>
        )}
      </ScrollView>
      <View style={styles.footer}>
        <LinkButton label={t(closeLabel)} onPress={onClose} />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.white },
  content: { paddingHorizontal: 24, paddingTop: 40, paddingBottom: 16, gap: 12 },
  grow: { flex: 1 },
  block: { gap: 8 },
  title: { fontSize: 26, fontWeight: '700', color: c.ink },
  intro: { fontSize: 16, lineHeight: 23, color: c.muted },
  error: {
    fontSize: 15,
    lineHeight: 21,
    color: c.red,
    backgroundColor: c.redBg,
    padding: 12,
    borderRadius: 10,
  },
  list: { gap: 12, marginTop: 4 },
  card: { borderWidth: 1, borderColor: c.border, borderRadius: 14, padding: 16, gap: 4 },
  chama: { fontSize: 18, fontWeight: '700', color: c.ink },
  note: { fontSize: 14, lineHeight: 20, color: c.muted },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 12 },
  terms: { gap: 12, marginTop: 4 },
  term: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  bullet: { width: 8, height: 8, borderRadius: 4, backgroundColor: c.teal, marginTop: 8 },
  termText: { flex: 1, fontSize: 16, lineHeight: 23, color: c.ink },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 12,
    padding: 16,
    borderRadius: 14,
    backgroundColor: c.surface,
  },
  switchText: { flex: 1, gap: 2 },
  label: { fontSize: 16, fontWeight: '600', color: c.ink },
  footer: {
    paddingHorizontal: 24,
    paddingTop: 8,
    paddingBottom: 16,
    borderTopWidth: 1,
    borderColor: c.border,
  },
});
