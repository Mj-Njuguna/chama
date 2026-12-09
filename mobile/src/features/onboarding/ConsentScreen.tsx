import { useState } from 'react';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { AuthedResult } from '../../auth/tokenManager';
import { Button, LinkButton } from '../../components/ui';
import { type MessageKey, t } from '../../i18n';
import { c } from '../app/theme';
import type { Me } from './onboardingApi';
import type { ConsentState } from './setup';

type Required = Extract<ConsentState, { kind: 'required' }>;

/** What the screen does with the server's answer to POST /me/consent (exported for tests). */
export function consentOutcome(result: AuthedResult<Me>): 'done' | 'version_changed' | MessageKey {
  if (result.ok) return 'done';
  if ('offline' in result) return 'common.needsConnection';
  if ('error' in result && result.error.code === 'state_conflict') {
    return result.error.reason === 'policy_version_changed' ? 'version_changed' : 'consent.failed';
  }
  return 'consent.failed';
}

const ITEMS: readonly { title: MessageKey; why: MessageKey }[] = [
  { title: 'consent.item.phone.title', why: 'consent.item.phone.why' },
  { title: 'consent.item.name.title', why: 'consent.item.name.why' },
  { title: 'consent.item.records.title', why: 'consent.item.records.why' },
  { title: 'consent.item.device.title', why: 'consent.item.device.why' },
  { title: 'consent.item.security.title', why: 'consent.item.security.why' },
];

/**
 * Privacy consent (Data Protection Act), before anything else once signed in. Plain-language
 * summary, a link to the full policy and an explicit "I agree"; nothing is pre-selected and
 * there is no way past it except agreeing or "Not now", which signs out on this phone.
 *
 * The version and the link come from GET /me and are sent back unchanged. If the policy changed
 * while the screen was open (409 `policy_version_changed`), /me is read again and the new
 * version is shown with a notice.
 */
export function ConsentScreen({
  consent,
  accept,
  reloadMe,
  onMe,
  onDecline,
  openUrl = (url) => Linking.openURL(url),
}: {
  consent: Required;
  accept: (policyVersion: string) => Promise<AuthedResult<Me>>;
  reloadMe: () => Promise<AuthedResult<Me>>;
  /** The updated /me body: the session moves to the next setup step. */
  onMe: (me: Me) => void;
  /** "Not now": sign out on this phone. */
  onDecline: () => Promise<void>;
  openUrl?: (url: string) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<MessageKey | null>(null);

  async function agree(): Promise<void> {
    setBusy(true);
    setMessage(null);
    try {
      const result = await accept(consent.policyVersion);
      const outcome = consentOutcome(result);
      if (outcome === 'done' && result.ok) {
        onMe(result.data);
        return;
      }
      if (outcome === 'version_changed') {
        const fresh = await reloadMe();
        if (fresh.ok) onMe(fresh.data); // still required: the screen stays, with the new version
        setMessage(fresh.ok ? 'consent.versionChanged' : 'consent.failed');
        return;
      }
      setMessage(outcome === 'done' ? 'consent.failed' : outcome);
    } finally {
      setBusy(false);
    }
  }

  async function notNow(): Promise<void> {
    setBusy(true);
    try {
      await onDecline();
    } finally {
      setBusy(false);
    }
  }

  async function readPolicy(): Promise<void> {
    try {
      await openUrl(consent.policyUrl);
    } catch {
      setMessage('consent.linkFailed');
    }
  }

  const notice = message === 'consent.versionChanged';
  return (
    <SafeAreaView style={styles.screen} testID="consent">
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.badge} importantForAccessibility="no-hide-descendants">
          <View style={styles.shield} />
        </View>
        <Text accessibilityRole="header" style={styles.title}>
          {t(consent.firstTime ? 'consent.title.welcome' : 'consent.title.changed')}
        </Text>
        <Text style={styles.intro}>
          {t(consent.firstTime ? 'consent.intro.welcome' : 'consent.intro.changed')}
        </Text>
        {message !== null ? (
          <Text
            accessibilityLiveRegion="polite"
            style={[styles.message, notice ? styles.notice : styles.error]}
            testID="consent-message"
          >
            {t(message)}
          </Text>
        ) : null}
        <Text accessibilityRole="header" style={styles.section}>
          {t('consent.section')}
        </Text>
        <View style={styles.list}>
          {ITEMS.map((item) => (
            <View key={item.title} style={styles.item} accessible>
              <Text style={styles.itemTitle}>{t(item.title)}</Text>
              <Text style={styles.itemWhy}>{t(item.why)}</Text>
            </View>
          ))}
        </View>
        <LinkButton label={t('consent.readPolicy')} onPress={() => void readPolicy()} />
        <Text style={styles.version} testID="consent-version">
          {t('consent.version', { version: consent.policyVersion })}
        </Text>
      </ScrollView>
      <View style={styles.footer}>
        <Button label={t('consent.accept')} onPress={() => void agree()} busy={busy} />
        <LinkButton label={t('consent.notNow')} onPress={() => void notNow()} disabled={busy} />
        <Text style={styles.note}>{t('consent.notNowNote')}</Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.white },
  content: { paddingHorizontal: 24, paddingTop: 40, paddingBottom: 16 },
  badge: {
    width: 56,
    height: 56,
    borderRadius: 18,
    backgroundColor: c.tealSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shield: {
    width: 22,
    height: 26,
    backgroundColor: c.teal,
    borderTopLeftRadius: 4,
    borderTopRightRadius: 4,
    borderBottomLeftRadius: 11,
    borderBottomRightRadius: 11,
  },
  title: { fontSize: 26, fontWeight: '700', color: c.ink, marginTop: 18 },
  intro: { fontSize: 16, lineHeight: 23, color: c.muted, marginTop: 8 },
  message: { fontSize: 15, lineHeight: 21, marginTop: 16, padding: 12, borderRadius: 10 },
  notice: { color: c.warnText, backgroundColor: c.warnBg },
  error: { color: c.red, backgroundColor: c.redBg },
  section: { fontSize: 13, fontWeight: '700', color: c.muted, marginTop: 24, letterSpacing: 0.4 },
  list: { marginTop: 10, borderTopWidth: 1, borderColor: c.border },
  item: { paddingVertical: 12, borderBottomWidth: 1, borderColor: c.border },
  itemTitle: { fontSize: 16, fontWeight: '600', color: c.ink },
  itemWhy: { fontSize: 15, lineHeight: 21, color: c.muted, marginTop: 2 },
  version: { fontSize: 13, color: c.muted, textAlign: 'center' },
  footer: {
    paddingHorizontal: 24,
    paddingTop: 12,
    paddingBottom: 16,
    borderTopWidth: 1,
    borderColor: c.border,
    gap: 4,
  },
  note: { fontSize: 13, lineHeight: 18, color: c.muted, textAlign: 'center' },
});
