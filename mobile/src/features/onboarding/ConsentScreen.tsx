import { useState } from 'react';
import { Linking } from 'react-native';

import type { AuthedResult } from '../../auth/tokenManager';
import { type MessageKey, t } from '../../i18n';
import { Banner, Button, Heading, HeroIcon, ListGroup, ListRow, Screen, Text, toneFor } from '../../ui';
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
    <Screen
      testID="consent"
      footer={
        <>
          <Button label={t('consent.accept')} onPress={() => void agree()} busy={busy} />
          <Button variant="quiet" label={t('consent.notNow')} onPress={() => void notNow()} disabled={busy} />
          <Text variant="small" tone="secondary" align="center">
            {t('consent.notNowNote')}
          </Text>
        </>
      }
    >
      <HeroIcon name="privacy-tip" />
      <Heading level="display">
        {t(consent.firstTime ? 'consent.title.welcome' : 'consent.title.changed')}
      </Heading>
      <Text tone="secondary">{t(consent.firstTime ? 'consent.intro.welcome' : 'consent.intro.changed')}</Text>
      {message !== null ? (
        <Banner tone={notice ? 'info' : toneFor(message)} message={t(message)} testID="consent-message" />
      ) : null}
      <Text variant="overline" tone="secondary" accessibilityRole="header">
        {t('consent.section')}
      </Text>
      <ListGroup>
        {ITEMS.map((item, i) => (
          <ListRow
            key={item.title}
            title={t(item.title)}
            subtitle={t(item.why)}
            last={i === ITEMS.length - 1}
          />
        ))}
      </ListGroup>
      <Button
        variant="secondary"
        icon="open-in-new"
        label={t('consent.readPolicy')}
        onPress={() => void readPolicy()}
      />
      <Text variant="small" tone="secondary" align="center" testID="consent-version">
        {t('consent.version', { version: consent.policyVersion })}
      </Text>
    </Screen>
  );
}
