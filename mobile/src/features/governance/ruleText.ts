import { t } from '../../i18n';
import { formatKes } from '../../lib/money';
import type { Constitution } from '../m2/m2Api';

function frequencyText(r: Constitution): string {
  if (r.contribution_frequency === 'days') {
    return r.cycle_days === 1
      ? t('details.rule.daily')
      : t('details.rule.everyDays', { count: r.cycle_days });
  }
  return t(r.contribution_frequency === 'weekly' ? 'details.rule.weekly' : 'details.rule.monthly');
}

/** The contribution rule in words, as the server holds it ("KES 1,000 every month"). */
export function contributionRule(r: Constitution): string {
  return `${formatKes(r.contribution_amount_minor)} ${frequencyText(r)}`;
}
