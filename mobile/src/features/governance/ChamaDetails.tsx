import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Modal, ScrollView, StyleSheet, View } from 'react-native';

import { type MessageKey, t } from '../../i18n';
import { initials } from '../../lib/initials';
import { formatKes } from '../../lib/money';
import { formatDayMonth } from '../../lib/nairobiTime';
import { colors, space } from '../../theme';
import {
  Avatar,
  Banner,
  Card,
  Heading,
  IconWell,
  type IconName,
  ListGroup,
  ListRow,
  SectionTitle,
  Text,
  Button as UiButton,
} from '../../ui';
import { isOfficial, type Member } from '../chamas/chamaApi';
import { LineItem } from '../contributions/rows';
import { type Deps, writeFailure } from '../m2/deps';
import type { Constitution, Device, PendingChange, SecurityEvent } from '../m2/m2Api';
import { QueryBlock } from '../m2/QueryBlock';
import { useAuthedQuery } from '../shell/useAuthedQuery';
import { InviteForm, MemberActions, RosterImport } from './MemberAdmin';
import { RulesEditor } from './RulesEditor';

type DetailsView = 'rules' | 'members' | 'devices' | 'security' | 'changes' | 'freeze';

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
  const [open, setOpen] = useState<DetailsView | null>(null);
  const official = isOfficial(deps.role);
  const views: [DetailsView, MessageKey, IconName][] = [
    ['rules', 'details.rules', 'description'],
    ['members', 'details.members', 'groups'],
    ['devices', 'details.devices', 'smartphone'],
    ...(official
      ? ([
          ['security', 'details.security', 'security'],
          ['changes', 'details.changes', 'pending-actions'],
          ['freeze', 'details.freeze', 'ac-unit'],
        ] as [DetailsView, MessageKey, IconName][])
      : []),
  ];
  return (
    <View style={styles.section}>
      <SectionTitle>{t('details.title')}</SectionTitle>
      <ListGroup testID="chama-details">
        {views.map(([view, label, icon], i) => (
          <ListRow
            key={view}
            leading={<IconWell name={icon} />}
            title={t(label)}
            onPress={() => setOpen(view)}
            last={i === views.length - 1}
          />
        ))}
      </ListGroup>
      {open !== null ? (
        <Modal visible animationType="slide" onRequestClose={() => setOpen(null)}>
          <ScrollView contentContainerStyle={styles.screen} testID={`details-${open}`}>
            <Heading>{t(views.find(([v]) => v === open)?.[1] ?? 'details.title')}</Heading>
            {open === 'rules' ? <Rules deps={deps} /> : null}
            {open === 'members' ? <Members deps={deps} /> : null}
            {open === 'devices' ? <Devices deps={deps} /> : null}
            {open === 'security' ? <SecurityLog deps={deps} /> : null}
            {open === 'changes' ? <Changes deps={deps} /> : null}
            {open === 'freeze' ? <Freeze deps={deps} /> : null}
            <UiButton variant="quiet" label={t('common.close')} onPress={() => setOpen(null)} />
          </ScrollView>
        </Modal>
      ) : null}
    </View>
  );
}

function percent(bp: number): string {
  return `${(bp / 100).toLocaleString('en-KE', { maximumFractionDigits: 2 })}%`;
}

/** The contribution rule in words, as the server holds it ("KES 1,000 every month"). */
export function contributionRule(r: Constitution): string {
  return `${formatKes(r.contribution_amount_minor)} ${t(r.contribution_frequency === 'weekly' ? 'details.rule.weekly' : 'details.rule.monthly')}`;
}

export function ruleLines(r: Constitution): [string, string][] {
  const penalty =
    r.penalty_type === 'none'
      ? t('details.rule.noPenalty')
      : r.penalty_type === 'flat'
        ? formatKes(r.penalty_flat_minor)
        : percent(r.penalty_rate_bp);
  return [
    [t('details.rule.contribution'), contributionRule(r)],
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

/** The chama rules on a screen of their own (from the Collection view before the first cycle). */
export function RulesScreen({ deps, onClose }: { deps: Deps; onClose: () => void }) {
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <ScrollView contentContainerStyle={styles.screen} testID="details-rules">
        <Heading>{t('details.rules')}</Heading>
        <Rules deps={deps} />
        <UiButton variant="quiet" label={t('common.close')} onPress={onClose} />
      </ScrollView>
    </Modal>
  );
}

function Rules({ deps }: { deps: Deps }) {
  const query = useAuthedQuery(['constitution', deps.chamaId], deps.m2.constitution, deps.callAuthed);
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  return (
    <QueryBlock query={query}>
      {(rules) =>
        editing ? (
          <RulesEditor
            deps={deps}
            rules={rules}
            onDone={() => {
              setEditing(false);
              setSaved(true);
            }}
          />
        ) : (
          <>
            {saved ? <Banner tone="success" message={t('rules.saved')} /> : null}
            <Card>
              {ruleLines(rules).map(([label, value]) => (
                <LineItem key={label} title={label} amount={value} />
              ))}
            </Card>
            {isOfficial(deps.role) ? (
              <UiButton variant="secondary" label={t('rules.edit')} onPress={() => setEditing(true)} />
            ) : null}
          </>
        )
      }
    </QueryBlock>
  );
}

function Members({ deps }: { deps: Deps }) {
  const query = useAuthedQuery(['members', deps.chamaId], deps.chamaApi.members, deps.callAuthed);
  const official = isOfficial(deps.role);
  const [managing, setManaging] = useState<string | null>(null);
  return (
    <>
      <QueryBlock query={query} isEmpty={(d) => d.members.length === 0} emptyText={t('details.none')}>
        {(data) => (
          <Card>
            {[...data.members]
              .sort((a: Member, b: Member) => a.name.localeCompare(b.name))
              .map((m: Member) => {
                const detail = [
                  t(ROLE_LABEL[m.role] ?? 'details.role.member'),
                  m.member_code,
                  m.status === 'active' ? '' : m.status,
                ]
                  .filter((part) => part !== '')
                  .join(' · ');
                return (
                  <View key={m.membership_id} style={styles.member}>
                    <View style={styles.memberRow} accessible accessibilityLabel={`${m.name}, ${detail}`}>
                      <Avatar initials={initials(m.name)} />
                      <View style={styles.grow}>
                        <Text variant="bodyStrong">{m.name}</Text>
                        <Text variant="small" tone="secondary">
                          {detail}
                        </Text>
                      </View>
                    </View>
                    {official && m.user_id !== deps.myUserId ? (
                      managing === m.membership_id ? (
                        <MemberActions deps={deps} member={m} />
                      ) : (
                        <UiButton
                          variant="quiet"
                          label={t('members.manage')}
                          onPress={() => setManaging(m.membership_id)}
                        />
                      )
                    ) : null}
                  </View>
                );
              })}
          </Card>
        )}
      </QueryBlock>
      {official ? (
        <>
          <InviteForm deps={deps} />
          <RosterImport deps={deps} />
        </>
      ) : null}
    </>
  );
}

function Devices({ deps }: { deps: Deps }) {
  const query = useAuthedQuery(['devices'], deps.m2.devices, deps.callAuthed);
  return (
    <QueryBlock query={query} isEmpty={(d) => d.devices.length === 0} emptyText={t('details.none')}>
      {(data) => (
        <Card>
          {data.devices.map((d: Device) => (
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
          ))}
        </Card>
      )}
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
      {(data) => (
        <Card>
          {data.events.map((e: SecurityEvent) => (
            <LineItem key={e.id} title={humanize(e.kind)} detail={formatDayMonth(e.occurred_at)} amount="" />
          ))}
        </Card>
      )}
    </QueryBlock>
  );
}

function Changes({ deps }: { deps: Deps }) {
  const query = useAuthedQuery(['changes', deps.chamaId], deps.m2.pendingChanges, deps.callAuthed);
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  // Stopping a change needs no PIN on purpose: it must always be easy (the server agrees).
  async function stop(change: PendingChange): Promise<void> {
    setMessage(null);
    const result = await deps.callAuthed(deps.m2.cancelChange(change.id));
    if (result.ok) {
      setMessage({ text: t('details.change.stopped'), ok: true });
      void queryClient.invalidateQueries({ queryKey: ['changes', deps.chamaId] });
      return;
    }
    const text = writeFailure(result);
    if (text !== null) setMessage({ text, ok: false });
  }

  return (
    <>
      <Text tone="secondary">{t('details.changesExplain')}</Text>
      <QueryBlock query={query} isEmpty={(d) => d.changes.length === 0} emptyText={t('details.noChanges')}>
        {(data) =>
          data.changes.map((ch: PendingChange) => (
            <Card key={ch.id}>
              <LineItem
                title={t('details.change.paymentDetails')}
                detail={t('details.change.effective', { date: formatDayMonth(ch.effective_at) })}
                amount=""
              />
              <UiButton
                variant="destructive"
                label={t('details.change.stop')}
                onPress={() => void stop(ch)}
              />
            </Card>
          ))
        }
      </QueryBlock>
      {message !== null ? <Banner tone={message.ok ? 'success' : 'error'} message={message.text} /> : null}
    </>
  );
}

/** "This wasn't me": freeze the chama until an operator reviews it. No PIN: it must be easy. */
function Freeze({ deps }: { deps: Deps }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  async function freeze(): Promise<void> {
    setBusy(true);
    const result = await deps.callAuthed(deps.m2.freezeChama);
    setBusy(false);
    if (result.ok) {
      setMessage({ text: t('details.freeze.done'), ok: true });
      return;
    }
    const text = writeFailure(result);
    if (text !== null) setMessage({ text, ok: false });
  }

  return (
    <>
      <Text>{t('details.freeze.explain')}</Text>
      {message !== null ? (
        <Banner tone={message.ok ? 'success' : 'error'} message={message.text} />
      ) : confirming ? (
        <>
          <Text tone="secondary">{t('details.freeze.sure')}</Text>
          <UiButton
            variant="destructive"
            label={t('details.freeze.confirm')}
            disabled={busy}
            onPress={() => void freeze()}
          />
          <UiButton variant="quiet" label={t('details.freeze.cancel')} onPress={() => setConfirming(false)} />
        </>
      ) : (
        <UiButton
          variant="destructive"
          label={t('details.freeze.button')}
          onPress={() => setConfirming(true)}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flexGrow: 1, padding: space.lg, gap: space.md, backgroundColor: colors.background },
  section: { gap: space.sm },
  member: { gap: space.xxs, paddingVertical: space.xs },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  grow: { flex: 1, minWidth: 0 },
});
