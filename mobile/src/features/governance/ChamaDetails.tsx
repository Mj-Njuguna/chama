import { useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text } from 'react-native';

import { Body, LinkButton, Title } from '../../components/ui';
import { type MessageKey, t } from '../../i18n';
import { formatKes } from '../../lib/money';
import { formatDayMonth } from '../../lib/nairobiTime';
import { space } from '../../theme';
import { Button as UiButton } from '../../ui';
import { Card, SectionLabel } from '../app/kit';
import { c } from '../app/theme';
import { isOfficial, type Member } from '../chamas/chamaApi';
import { LineItem } from '../contributions/rows';
import type { Deps } from '../m2/deps';
import type { Constitution, Device, PendingChange, SecurityEvent } from '../m2/m2Api';
import { QueryBlock } from '../m2/QueryBlock';
import { useAuthedQuery } from '../shell/useAuthedQuery';

type View = 'rules' | 'members' | 'devices' | 'security' | 'changes';

const ROLE_LABEL: Record<string, MessageKey> = {
  chair: 'details.role.chair',
  treasurer: 'details.role.treasurer',
  secretary: 'details.role.secretary',
  member: 'details.role.member',
};

/**
 * Chama details (M4-09, read-only): the rules, the members, my devices, and for officials the
 * security log and the pending cooling-off changes. Nothing here changes anything; editing rules,
 * roles and members comes later (behind the PIN or a fresh code on the server).
 */
export function ChamaDetailsCard({ deps }: { deps: Deps }) {
  const [open, setOpen] = useState<View | null>(null);
  const official = isOfficial(deps.role);
  const views: [View, MessageKey][] = [
    ['rules', 'details.rules'],
    ['members', 'details.members'],
    ['devices', 'details.devices'],
    ...(official
      ? ([
          ['security', 'details.security'],
          ['changes', 'details.changes'],
        ] as [View, MessageKey][])
      : []),
  ];
  return (
    <Card testID="chama-details">
      <SectionLabel>{t('details.title')}</SectionLabel>
      {views.map(([view, label]) => (
        <UiButton key={view} variant="quiet" label={t(label)} onPress={() => setOpen(view)} />
      ))}
      {open !== null ? (
        <Modal visible animationType="slide" onRequestClose={() => setOpen(null)}>
          <ScrollView contentContainerStyle={styles.screen} testID={`details-${open}`}>
            <Title>{t(views.find(([v]) => v === open)?.[1] ?? 'details.title')}</Title>
            {open === 'rules' ? <Rules deps={deps} /> : null}
            {open === 'members' ? <Members deps={deps} /> : null}
            {open === 'devices' ? <Devices deps={deps} /> : null}
            {open === 'security' ? <SecurityLog deps={deps} /> : null}
            {open === 'changes' ? <Changes deps={deps} /> : null}
            <LinkButton label={t('common.close')} onPress={() => setOpen(null)} />
          </ScrollView>
        </Modal>
      ) : null}
    </Card>
  );
}

function percent(bp: number): string {
  return `${(bp / 100).toLocaleString('en-KE', { maximumFractionDigits: 2 })}%`;
}

export function ruleLines(r: Constitution): [string, string][] {
  const penalty =
    r.penalty_type === 'none'
      ? t('details.rule.noPenalty')
      : r.penalty_type === 'flat'
        ? formatKes(r.penalty_flat_minor)
        : percent(r.penalty_rate_bp);
  return [
    [
      t('details.rule.contribution'),
      `${formatKes(r.contribution_amount_minor)} ${t(r.contribution_frequency === 'weekly' ? 'details.rule.weekly' : 'details.rule.monthly')}`,
    ],
    [t('details.rule.dueDay'), String(r.due_day)],
    [t('details.rule.grace'), t('details.rule.days', { count: r.grace_days })],
    [t('details.rule.penalty'), penalty],
    [t('details.rule.loanMultiplier'), `${Number(r.loan_multiplier)}×`],
    [
      t('details.rule.interest'),
      `${percent(r.interest_rate_bp)} ${t(r.interest_method === 'reducing' ? 'details.rule.reducing' : 'details.rule.flat')}`,
    ],
    [t('details.rule.maxMonths'), String(r.max_loan_months)],
    [t('details.rule.maxLoans'), String(r.max_active_loans)],
    [
      t('details.rule.reserve'),
      r.lending_reserve_type === 'percent'
        ? percent(r.lending_reserve_rate_bp)
        : formatKes(r.lending_reserve_minor),
    ],
    [t('details.rule.arrears'), t(r.block_if_arrears ? 'details.yes' : 'details.no')],
    [
      t('details.rule.version'),
      t('details.rule.versionValue', { version: r.version, date: formatDayMonth(r.updated_at) }),
    ],
  ];
}

function Rules({ deps }: { deps: Deps }) {
  const query = useAuthedQuery(['constitution', deps.chamaId], deps.m2.constitution, deps.callAuthed);
  return (
    <QueryBlock query={query}>
      {(rules) =>
        ruleLines(rules).map(([label, value]) => <LineItem key={label} title={label} amount={value} />)
      }
    </QueryBlock>
  );
}

function Members({ deps }: { deps: Deps }) {
  const query = useAuthedQuery(['members', deps.chamaId], deps.chamaApi.members, deps.callAuthed);
  return (
    <QueryBlock query={query} isEmpty={(d) => d.members.length === 0} emptyText={t('details.none')}>
      {(data) =>
        [...data.members]
          .sort((a: Member, b: Member) => a.name.localeCompare(b.name))
          .map((m: Member) => (
            <LineItem
              key={m.membership_id}
              title={m.name}
              detail={[
                t(ROLE_LABEL[m.role] ?? 'details.role.member'),
                m.member_code,
                m.status === 'active' ? '' : m.status,
              ]
                .filter((part) => part !== '')
                .join(' · ')}
              amount=""
            />
          ))
      }
    </QueryBlock>
  );
}

function Devices({ deps }: { deps: Deps }) {
  const query = useAuthedQuery(['devices'], deps.m2.devices, deps.callAuthed);
  return (
    <QueryBlock query={query} isEmpty={(d) => d.devices.length === 0} emptyText={t('details.none')}>
      {(data) =>
        data.devices.map((d: Device) => (
          <LineItem
            key={d.id}
            title={d.name === '' ? d.platform : d.name}
            detail={[
              t('details.device.lastSeen', { date: formatDayMonth(d.last_seen_at) }),
              d.current ? t('details.device.thisPhone') : '',
            ]
              .filter((part) => part !== '')
              .join(' · ')}
            amount=""
          />
        ))
      }
    </QueryBlock>
  );
}

function humanize(kind: string): string {
  const words = kind.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function SecurityLog({ deps }: { deps: Deps }) {
  const query = useAuthedQuery(['security-events', deps.chamaId], deps.m2.securityEvents, deps.callAuthed);
  return (
    <QueryBlock query={query} isEmpty={(d) => d.events.length === 0} emptyText={t('details.none')}>
      {(data) =>
        data.events.map((e: SecurityEvent) => (
          <LineItem key={e.id} title={humanize(e.kind)} detail={formatDayMonth(e.occurred_at)} amount="" />
        ))
      }
    </QueryBlock>
  );
}

function Changes({ deps }: { deps: Deps }) {
  const query = useAuthedQuery(['changes', deps.chamaId], deps.m2.pendingChanges, deps.callAuthed);
  return (
    <>
      <Body tone="muted">{t('details.changesExplain')}</Body>
      <QueryBlock query={query} isEmpty={(d) => d.changes.length === 0} emptyText={t('details.noChanges')}>
        {(data) =>
          data.changes.map((ch: PendingChange) => (
            <LineItem
              key={ch.id}
              title={t('details.change.paymentDetails')}
              detail={t('details.change.effective', { date: formatDayMonth(ch.effective_at) })}
              amount=""
            />
          ))
        }
      </QueryBlock>
      <Text style={styles.note}>{t('details.changesManage')}</Text>
    </>
  );
}

const styles = StyleSheet.create({
  screen: { padding: space.lg, gap: space.sm, backgroundColor: c.white },
  note: { fontSize: 13, color: c.muted },
});
