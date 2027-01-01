import { StyleSheet, View } from 'react-native';

import { t } from '../../i18n';
import { formatKes } from '../../lib/money';
import { formatDate, formatDayMonth } from '../../lib/nairobiTime';
import { borderWidth, colors, iconSize, size, space } from '../../theme';
import { Icon, IconWell, StatusPill, Text } from '../../ui';
import type { CashbookTransaction, Obligation, Payment, StatementEntry } from '../m2/m2Api';

/**
 * One list row: a title, a secondary detail line and an amount on the right. `alert` adds a
 * warning mark next to the amount (never colour alone, never red text). Use inside a Card.
 */
export function LineItem({
  title,
  detail,
  amount,
  tone = 'normal',
  testID,
}: {
  title: string;
  detail?: string;
  amount: string;
  tone?: 'normal' | 'alert' | 'good';
  testID?: string;
}) {
  return (
    <View style={styles.row} testID={testID} accessible accessibilityLabel={`${title}, ${amount}`}>
      <View style={styles.left}>
        <Text variant="bodyStrong">{title}</Text>
        {detail !== undefined ? (
          <Text variant="small" tone="secondary">
            {detail}
          </Text>
        ) : null}
      </View>
      {tone === 'alert' ? <Icon name="error-outline" size={iconSize.sm} color={colors.warning} /> : null}
      {amount === '' ? null : (
        <Text variant="bodyStrong" style={styles.figure}>
          {amount}
        </Text>
      )}
    </View>
  );
}

/**
 * One obligation: what it is and when it was due, then what is still owed (open) or how it was
 * settled (paid, waived), all from the server.
 */
export function ObligationRow({ item }: { item: Obligation }) {
  const open = item.status === 'open';
  const title = t(`obligation.${item.kind}`);
  const due = t('obligation.due', { date: formatDate(item.due_date) });
  // A member's first contribution carries no late fine until the server's date (D-UI-12).
  const detail =
    open && item.first_contribution && item.no_fine_until !== null
      ? `${due} · ${t('obligation.firstNoFine', { date: formatDate(item.no_fine_until) })}`
      : due;
  const status = t(`obligation.status.${item.status}`);
  const amount = open ? formatKes(item.balance_minor) : formatKes(item.amount_minor);
  return (
    <View
      style={styles.obligation}
      accessible
      accessibilityLabel={`${title}, ${detail}, ${open ? amount : `${amount}, ${status}`}`}
      testID={`obligation-${item.obligation_id}`}
    >
      <IconWell name={item.kind === 'fine' ? 'gavel' : 'savings'} />
      <View style={styles.left}>
        <Text variant="bodyStrong">{title}</Text>
        <Text variant="small" tone="secondary">
          {open ? detail : `${detail} · ${amount}`}
        </Text>
      </View>
      {open ? (
        <Text variant="bodyStrong" style={styles.figure}>
          {amount}
        </Text>
      ) : (
        <StatusPill tone={item.status === 'paid' ? 'success' : 'neutral'} label={status} />
      )}
    </View>
  );
}

export function PaymentRow({ item, name }: { item: Payment; name?: string }) {
  return (
    <LineItem
      title={name ?? t(`payment.source.${item.source}`)}
      detail={`${formatDayMonth(item.received_at)} · ${item.mpesa_receipt} · ${t(`payment.status.${item.status}`)}`}
      amount={formatKes(item.amount_minor)}
      tone={item.status === 'unallocated' ? 'alert' : 'normal'}
      testID={`payment-${item.payment_id}`}
    />
  );
}

const STATEMENT_ACCOUNTS = new Set([
  'member_savings',
  'fines_receivable',
  'loans_receivable',
  'interest_receivable',
]);

export function StatementRow({ item }: { item: StatementEntry }) {
  const account = STATEMENT_ACCOUNTS.has(item.account) ? item.account : 'other';
  return (
    <LineItem
      title={t(`statement.account.${account}` as 'statement.account.other')}
      detail={`${formatDayMonth(item.created_at)}${item.memo === '' ? '' : ` · ${item.memo}`}`}
      amount={formatKes(item.amount_minor)}
    />
  );
}

export function CashbookRow({ item }: { item: CashbookTransaction }) {
  return (
    <LineItem
      title={item.memo === '' ? item.kind : item.memo}
      detail={formatDayMonth(item.created_at)}
      amount={formatKes(item.cash_minor)}
    />
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
    minHeight: size.touch,
    paddingVertical: space.sm,
    borderBottomWidth: borderWidth.hairline,
    borderBottomColor: colors.border,
  },
  obligation: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: size.touch + space.xs,
    paddingVertical: space.xs,
  },
  left: { flex: 1, minWidth: 0, gap: space.xxs / 2 },
  figure: { fontVariant: ['tabular-nums'] },
});
