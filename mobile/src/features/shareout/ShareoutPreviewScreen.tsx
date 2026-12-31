import { useState } from 'react';
import { Modal, ScrollView, StyleSheet, View } from 'react-native';

import { t } from '../../i18n';
import { formatKes } from '../../lib/money';
import { formatDayMonth, nairobiToday } from '../../lib/nairobiTime';
import { colors, space } from '../../theme';
import { Banner, Button, Card, Heading, MoneyHero, SectionTitle, Text, TextField } from '../../ui';
import { LineItem } from '../contributions/rows';
import { type Deps, writeFailure } from '../m2/deps';
import type { ShareoutPreview } from '../m2/m2Api';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Year-end shareout PREVIEW (officials): enter a period and a reserve percentage, see the profit,
 * the reserve, each member's profit share, deductions and payout. Read-only: nothing is posted.
 * Every number is the server's; the app only shows them.
 */
export function ShareoutPreviewScreen({
  deps,
  visible,
  onClose,
  nowMs = Date.now,
}: {
  deps: Deps;
  visible: boolean;
  onClose: () => void;
  nowMs?: () => number;
}) {
  const today = nairobiToday(nowMs());
  const [start, setStart] = useState(`${today.slice(0, 4)}-01-01`);
  const [end, setEnd] = useState(today);
  const [reserve, setReserve] = useState('0');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ShareoutPreview | null>(null);

  async function calculate(): Promise<void> {
    const percent = Number(reserve);
    if (!DATE.test(start) || !DATE.test(end) || !Number.isInteger(percent) || percent < 0 || percent > 100) {
      setError(t('shareout.invalid'));
      return;
    }
    setBusy(true);
    setError(null);
    const answer = await deps.callAuthed(deps.m2.shareoutPreview(start, end, percent));
    setBusy(false);
    if (answer.ok) {
      setResult(answer.data);
      return;
    }
    setResult(null);
    const text = writeFailure(answer, (e) => (e.code === 'validation_error' ? 'shareout.invalid' : null));
    if (text !== null) setError(text);
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <ScrollView contentContainerStyle={styles.screen} testID="shareout-preview">
        <Heading>{t('shareout.title')}</Heading>
        <Text tone="secondary">{t('shareout.explain')}</Text>
        <TextField
          label={t('shareout.start')}
          value={start}
          onChangeText={setStart}
          maxLength={10}
          testID="shareout-start"
        />
        <TextField
          label={t('shareout.end')}
          value={end}
          onChangeText={setEnd}
          maxLength={10}
          testID="shareout-end"
        />
        <TextField
          label={t('shareout.reserve')}
          value={reserve}
          onChangeText={setReserve}
          keyboardType="number-pad"
          maxLength={3}
          testID="shareout-reserve"
        />
        {error !== null ? <Banner tone="error" message={error} /> : null}
        <Button label={t('shareout.calculate')} busy={busy} onPress={() => void calculate()} />
        {result !== null ? <Result result={result} /> : null}
        <Button variant="quiet" label={t('common.close')} onPress={onClose} />
      </ScrollView>
    </Modal>
  );
}

function Result({ result }: { result: ShareoutPreview }) {
  return (
    <View style={styles.result} testID="shareout-result">
      {result.open_cycles.length > 0 ? (
        <Banner
          tone="warning"
          message={t('shareout.openCycles', {
            months: result.open_cycles.map((d) => formatDayMonth(d)).join(', '),
          })}
        />
      ) : null}
      {result.loss_minor > 0 ? (
        <Banner tone="warning" message={t('shareout.loss', { amount: formatKes(result.loss_minor) })} />
      ) : null}
      <MoneyHero
        label={t('shareout.totalPayout')}
        value={formatKes(result.total_payout_minor)}
        testID="shareout-total"
      />
      <SectionTitle>{t('shareout.totals')}</SectionTitle>
      <Card>
        <LineItem title={t('shareout.interestIncome')} amount={formatKes(result.interest_income_minor)} />
        <LineItem title={t('shareout.fineIncome')} amount={formatKes(result.fine_income_minor)} />
        <LineItem title={t('shareout.expenses')} amount={formatKes(-result.expenses_minor)} />
        <LineItem title={t('shareout.profit')} amount={formatKes(result.profit_minor)} />
        <LineItem
          title={t('shareout.reserveHeld')}
          detail={
            result.rounding_remainder_minor > 0
              ? t('shareout.remainder', { amount: formatKes(result.rounding_remainder_minor) })
              : undefined
          }
          amount={formatKes(result.reserve_minor)}
        />
        <LineItem title={t('shareout.distributed')} amount={formatKes(result.distributed_profit_minor)} />
        <LineItem title={t('shareout.cash')} amount={formatKes(result.cash_minor)} />
      </Card>
      <SectionTitle>{t('shareout.members')}</SectionTitle>
      <Card>
        {result.members.length === 0 ? <Text tone="secondary">{t('shareout.noMembers')}</Text> : null}
        {result.members.map((m) => {
          const owed = m.loan_principal_minor + m.loan_interest_minor + m.fines_minor;
          const parts = [
            t('shareout.memberSavings', { amount: formatKes(m.savings_minor) }),
            t('shareout.memberShare', { amount: formatKes(m.profit_share_minor) }),
            owed > 0 ? t('shareout.memberOwed', { amount: formatKes(owed) }) : '',
            m.uncovered_minor > 0
              ? t('shareout.memberUncovered', { amount: formatKes(m.uncovered_minor) })
              : '',
          ].filter((part) => part !== '');
          return (
            <LineItem
              key={m.member_id}
              title={m.name === '' ? t('shareout.unnamed') : m.name}
              detail={parts.join(' · ')}
              amount={formatKes(m.payout_minor)}
              tone={m.uncovered_minor > 0 ? 'alert' : 'normal'}
              testID={`shareout-member-${m.member_id}`}
            />
          );
        })}
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flexGrow: 1, padding: space.lg, gap: space.md, backgroundColor: colors.background },
  result: { gap: space.md },
});
