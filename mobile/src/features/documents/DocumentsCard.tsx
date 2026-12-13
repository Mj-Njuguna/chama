import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Button, Segmented } from '../../components/ui';
import { type MessageKey, t } from '../../i18n';
import { space } from '../../theme';
import { Button as UiButton } from '../../ui';
import { Card, SectionLabel } from '../app/kit';
import { c } from '../app/theme';
import { isOfficial } from '../chamas/chamaApi';
import { type Deps, writeFailure } from '../m2/deps';
import type { ChamaDocument, DocumentPeriod } from '../m2/m2Api';
import { type PdfSharer, systemPdfSharer } from './pdfFiles';

type Kind = 'statement' | 'audit_report';

/** How long to wait for the server to finish a PDF before asking the user to try again. */
export const POLL_INTERVAL_MS = 2_000;
export const POLL_TRIES = 15;

const sleepMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Statements and reports (D-M4-08): any member gets their own statement as a PDF; officials also
 * the chama's audit report. Each asks for a fresh PIN (the server's step-up). The server renders
 * the PDF in the background; the app waits for it, downloads it through the short-lived link and
 * opens the share sheet (save, print, WhatsApp...). The link is never shown or kept.
 */
export function DocumentsCard({
  deps,
  sharer = systemPdfSharer,
  sleep = sleepMs,
}: {
  deps: Deps;
  sharer?: PdfSharer;
  sleep?: (ms: number) => Promise<void>;
}) {
  const [period, setPeriod] = useState<Extract<DocumentPeriod, 'this_year' | 'last_year'>>('this_year');
  const [busy, setBusy] = useState<Kind | null>(null);
  const [message, setMessage] = useState<
    { key: MessageKey; ok: boolean } | { text: string; ok: boolean } | null
  >(null);

  async function waitUntilDone(first: ChamaDocument): Promise<ChamaDocument | null> {
    let doc = first;
    for (let i = 0; i < POLL_TRIES && doc.status === 'pending'; i++) {
      await sleep(POLL_INTERVAL_MS);
      const next = await deps.callAuthed(deps.m2.document(doc.document_id));
      if (!next.ok) return null;
      doc = next.data;
    }
    return doc;
  }

  async function get(kind: Kind): Promise<void> {
    setBusy(kind);
    setMessage(null);
    try {
      const call =
        kind === 'statement' ? deps.m2.requestStatement(period) : deps.m2.requestAuditReport(period);
      const asked = await deps.runWithStepUp(call, { reason: 'documents.reasonStepUp' });
      if (!asked.ok) {
        const text = writeFailure(asked, (e) => (e.code === 'validation_error' ? 'documents.failed' : null));
        if (text !== null) setMessage({ text, ok: false });
        return;
      }
      setMessage({ key: 'documents.preparing', ok: true });
      const doc = await waitUntilDone(asked.data);
      if (doc === null || doc.status === 'failed') {
        setMessage({ key: 'documents.failed', ok: false });
        return;
      }
      if (doc.status !== 'ready' || doc.download_url === null) {
        setMessage({ key: 'documents.slow', ok: false });
        return;
      }
      const fileName = kind === 'statement' ? 'statement.pdf' : 'audit-report.pdf';
      const title = t(kind === 'statement' ? 'documents.statement' : 'documents.auditReport');
      const outcome = await sharer.share(doc.download_url, fileName, title);
      setMessage(
        outcome === 'shared'
          ? { key: 'documents.ready', ok: true }
          : { key: outcome === 'unavailable' ? 'documents.cannotShare' : 'documents.failed', ok: false },
      );
    } finally {
      setBusy(null);
    }
  }

  const text = message === null ? null : 'key' in message ? t(message.key) : message.text;
  return (
    <Card testID="documents">
      <SectionLabel>{t('documents.title')}</SectionLabel>
      <Segmented
        options={[
          { key: 'this_year', label: t('documents.thisYear') },
          { key: 'last_year', label: t('documents.lastYear') },
        ]}
        value={period}
        onChange={setPeriod}
      />
      <View style={styles.buttons}>
        <Button
          label={t('documents.getStatement')}
          busy={busy === 'statement'}
          onPress={() => void get('statement')}
        />
        {isOfficial(deps.role) ? (
          <UiButton
            variant="secondary"
            label={t('documents.getAuditReport')}
            disabled={busy !== null}
            onPress={() => void get('audit_report')}
          />
        ) : null}
      </View>
      {text !== null && message !== null ? (
        <Text
          style={message.ok ? styles.ok : styles.bad}
          accessibilityLiveRegion="polite"
          testID="documents-message"
        >
          {text}
        </Text>
      ) : null}
      <Text style={styles.note}>{t('documents.note')}</Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  buttons: { gap: space.sm },
  ok: { fontSize: 14, color: c.green },
  bad: { fontSize: 14, color: c.alertText },
  note: { fontSize: 13, color: c.muted },
});
