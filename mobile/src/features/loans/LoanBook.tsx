import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { StyleSheet, Text, type TextInputInstance, View } from 'react-native';

import { TextField } from '../../components/ui';
import { type MessageKey, t } from '../../i18n';
import { formatKes } from '../../lib/money';
import { c, type ColorToken } from '../app/theme';
import { QueryBlock } from '../m2/QueryBlock';
import { useAuthedQuery } from '../shell/useAuthedQuery';
import type { AgingBucket, AttentionItem } from './api';
import { type LoanDeps, loanKeys } from './deps';
import { loanStyles, loanWriteFailure, OutlineButton, Pill, StatusLine } from './parts';

const BUCKET: Record<AgingBucket, { label: MessageKey; fill: ColorToken }> = {
  current: { label: 'loans.book.current', fill: 'ageCurrent' },
  days_1_30: { label: 'loans.book.d1_30', fill: 'age1to30' },
  days_31_90: { label: 'loans.book.d31_90', fill: 'age31to90' },
  days_90_plus: { label: 'loans.book.d90plus', fill: 'age90plus' },
};

/** Officials: money out on loan, arrears by age and the loans that need attention. */
export function LoanBookView({ deps }: { deps: LoanDeps }) {
  const query = useAuthedQuery(loanKeys.book(deps.chamaId), deps.loans.loanBook, deps.callAuthed);
  return (
    <QueryBlock query={query}>
      {(book) => (
        <View style={loanStyles.stack} testID="loan-book">
          <View style={loanStyles.row2}>
            <View style={[styles.tile, loanStyles.half]}>
              <Text style={styles.small}>{t('loans.book.out')}</Text>
              <Text style={styles.tileValue}>{formatKes(book.outstanding_principal_minor)}</Text>
              <Text style={styles.tiny}>{t('loans.book.activeCount', { count: book.active_loans })}</Text>
            </View>
            <View style={[styles.tile, loanStyles.half]}>
              <Text style={styles.small}>{t('loans.book.interest')}</Text>
              <Text style={styles.tileValue}>{formatKes(book.interest_earned_minor)}</Text>
              <Text style={styles.tiny}>{t('loans.book.thisCycle')}</Text>
            </View>
          </View>

          <View style={styles.card} testID="aging">
            <Text style={loanStyles.cardTitle}>{t('loans.book.aging')}</Text>
            {book.aging.map((b) => {
              const meta = BUCKET[b.bucket];
              const late = b.bucket === 'days_90_plus' && b.principal_minor > 0;
              return (
                <View
                  key={b.bucket}
                  style={styles.ageRow}
                  accessible
                  accessibilityLabel={`${t(meta.label)}: ${formatKes(b.principal_minor)}`}
                >
                  <Text style={styles.ageLabel}>{t(meta.label)}</Text>
                  <View style={styles.track}>
                    <View
                      style={[
                        styles.fill,
                        { width: `${Math.max(0, Math.min(100, b.percent))}%`, backgroundColor: c[meta.fill] },
                      ]}
                    />
                  </View>
                  <Text style={[styles.ageValue, late && { color: c.red }]}>
                    {formatKes(b.principal_minor)}
                  </Text>
                </View>
              );
            })}
            <Text style={styles.tiny}>{t('loans.book.agingNote')}</Text>
          </View>

          <Text style={loanStyles.section}>{t('loans.book.attention')}</Text>
          {book.attention.length === 0 ? (
            <Text style={styles.empty}>{t('loans.book.allCurrent')}</Text>
          ) : (
            <View style={styles.list}>
              {book.attention.map((item, i) => (
                <AttentionRow key={item.loan_id} deps={deps} item={item} first={i === 0} />
              ))}
            </View>
          )}
          <Text style={loanStyles.footNote}>{t('loans.book.defaultNote')}</Text>
        </View>
      )}
    </QueryBlock>
  );
}

function AttentionRow({ deps, item, first }: { deps: LoanDeps; item: AttentionItem; first: boolean }) {
  const queryClient = useQueryClient();
  const [proposing, setProposing] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; ok: boolean } | null>(null);
  const reasonRef = useRef<TextInputInstance>(null);

  async function act(kind: 'propose' | 'confirm'): Promise<void> {
    if (kind === 'propose' && reason.trim() === '') {
      setReasonError(t('loans.review.reasonMissing'));
      reasonRef.current?.focus();
      return;
    }
    setBusy(true);
    const result = await deps.runWithStepUp(
      kind === 'propose'
        ? deps.loans.proposeDefault(item.loan_id, reason.trim())
        : deps.loans.confirmDefault(item.loan_id),
      { reason: 'loans.default.stepUp' },
    );
    setBusy(false);
    if (result.ok) {
      setProposing(false);
      setStatus({
        text: t(kind === 'propose' ? 'loans.default.proposed' : 'loans.default.confirmed'),
        ok: true,
      });
      void queryClient.invalidateQueries({ queryKey: ['loans', deps.chamaId] });
      return;
    }
    const text = loanWriteFailure(result);
    if (text !== null) setStatus({ text, ok: false });
  }

  const detail = [
    t(item.installments_late === 1 ? 'loans.book.lateOne' : 'loans.book.lateMany', {
      count: item.installments_late,
    }),
    item.guarantors_notified ? t('loans.book.notified') : null,
    item.default_status === 'proposed' ? t('loans.book.defaultProposed') : null,
  ]
    .filter((x) => x !== null)
    .join(' · ');

  return (
    <View style={[styles.row, !first && styles.rowLine]} testID={`attention-${item.loan_id}`}>
      <View style={styles.rowTop}>
        <View style={styles.rowText}>
          <Text style={styles.name}>{item.borrower_name}</Text>
          <Text style={styles.small}>{detail}</Text>
        </View>
        <Pill
          label={t('loans.book.days', { count: item.days_late })}
          tone={item.days_late > 90 ? 'bad' : 'warn'}
        />
      </View>
      {item.can_propose_default && !proposing ? (
        <OutlineButton
          label={t('loans.default.propose', { name: item.borrower_name })}
          tone="danger"
          onPress={() => setProposing(true)}
          testID={`propose-default-${item.loan_id}`}
        />
      ) : null}
      {proposing ? (
        <>
          <TextField
            label={t('loans.default.reason')}
            value={reason}
            onChangeText={(v) => {
              setReason(v);
              setReasonError(undefined);
            }}
            maxLength={200}
            inputRef={reasonRef}
            {...(reasonError === undefined ? {} : { error: reasonError })}
          />
          <View style={loanStyles.row2}>
            <View style={loanStyles.half}>
              <OutlineButton label={t('common.cancel')} onPress={() => setProposing(false)} />
            </View>
            <View style={loanStyles.half}>
              <OutlineButton
                label={t('loans.default.send')}
                tone="danger"
                disabled={busy}
                onPress={() => void act('propose')}
              />
            </View>
          </View>
        </>
      ) : null}
      {item.can_confirm_default ? (
        <OutlineButton
          label={t('loans.default.confirm', { name: item.borrower_name })}
          tone="danger"
          disabled={busy}
          onPress={() => void act('confirm')}
          testID={`confirm-default-${item.loan_id}`}
        />
      ) : null}
      <StatusLine status={status} />
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    backgroundColor: c.white,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: c.border,
    padding: 14,
    gap: 4,
  },
  tileValue: { fontSize: 20, fontWeight: '700', color: c.ink },
  small: { fontSize: 13, color: c.muted },
  tiny: { fontSize: 12, color: c.muted },
  empty: { fontSize: 15, color: c.muted },
  card: {
    backgroundColor: c.white,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: c.border,
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 10,
  },
  ageRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  ageLabel: { width: 84, fontSize: 14, color: c.muted },
  track: { flex: 1, height: 10, borderRadius: 5, backgroundColor: c.line, overflow: 'hidden' },
  fill: { height: 10 },
  ageValue: { width: 96, textAlign: 'right', fontSize: 14, fontWeight: '600', color: c.ink },
  list: { backgroundColor: c.white, borderRadius: 16, borderWidth: 1, borderColor: c.border },
  row: { paddingHorizontal: 16, paddingVertical: 12, gap: 10 },
  rowLine: { borderTopWidth: 1, borderTopColor: c.line },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowText: { flex: 1, gap: 2 },
  name: { fontSize: 15, fontWeight: '600', color: c.ink },
});
