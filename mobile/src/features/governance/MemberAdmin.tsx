import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Body, Button, Segmented, TextField } from '../../components/ui';
import { type MessageKey, t } from '../../i18n';
import { normalizePhone } from '../../lib/phone';
import { space } from '../../theme';
import { Button as UiButton } from '../../ui';
import { c } from '../app/theme';
import type { Member } from '../chamas/chamaApi';
import { LineItem } from '../contributions/rows';
import { type Deps, writeFailure } from '../m2/deps';
import type { ChamaRole, RosterResult } from '../m2/m2Api';

const ROLES: readonly ChamaRole[] = ['member', 'secretary', 'treasurer', 'chair'];
export const ROLE_LABEL: Record<ChamaRole, MessageKey> = {
  chair: 'details.role.chair',
  treasurer: 'details.role.treasurer',
  secretary: 'details.role.secretary',
  member: 'details.role.member',
};
const ROSTER_ERROR: Record<string, MessageKey> = {
  invalid_name: 'members.rosterError.invalid_name',
  invalid_phone: 'members.rosterError.invalid_phone',
  invalid_role: 'members.rosterError.invalid_role',
  duplicate_in_file: 'members.rosterError.duplicate_in_file',
  already_member: 'members.rosterError.already_member',
};

type Message = { text: string; ok: boolean } | null;

/** Answers that mean "not allowed": role rules, the last chair, validation. */
const REFUSALS = new Set(['state_conflict', 'validation_error', 'permission_denied']);

function Note({ message }: { message: Message }) {
  if (message === null) return null;
  return (
    <Text style={message.ok ? styles.ok : styles.bad} accessibilityLiveRegion="polite">
      {message.text}
    </Text>
  );
}

/**
 * One member's admin actions (officials): change the role (chair only) and remove. Both need a
 * fresh code from the server's step-up; the server also refuses what the role may not do.
 */
export function MemberActions({ deps, member }: { deps: Deps; member: Member }) {
  const queryClient = useQueryClient();
  const [role, setRole] = useState<ChamaRole>(member.role as ChamaRole);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);

  async function run(call: Parameters<Deps['runWithStepUp']>[0], done: MessageKey): Promise<void> {
    setBusy(true);
    setMessage(null);
    const result = await deps.runWithStepUp(call as never, { reason: 'members.reasonStepUp' });
    setBusy(false);
    if (result.ok) {
      setMessage({ text: t(done), ok: true });
      void queryClient.invalidateQueries({ queryKey: ['members', deps.chamaId] });
      return;
    }
    const text = writeFailure(result, (e) => (REFUSALS.has(e.code) ? 'members.refused' : null));
    if (text !== null) setMessage({ text, ok: false });
  }

  return (
    <View style={styles.actions} testID={`member-actions-${member.membership_id}`}>
      {deps.role === 'chair' ? (
        <>
          <Segmented
            options={ROLES.map((key) => ({ key, label: t(ROLE_LABEL[key]) }))}
            value={role}
            onChange={setRole}
          />
          {role !== member.role ? (
            <UiButton
              variant="secondary"
              label={t('members.saveRole')}
              disabled={busy}
              onPress={() => void run(deps.m2.changeRole(member.membership_id, role), 'members.roleChanged')}
            />
          ) : null}
        </>
      ) : null}
      {confirmRemove ? (
        <>
          <Body tone="muted">{t('members.removeSure', { name: member.name })}</Body>
          <UiButton
            variant="destructive"
            label={t('members.removeConfirm')}
            disabled={busy}
            onPress={() => void run(deps.m2.removeMember(member.membership_id), 'members.removed')}
          />
          <UiButton
            variant="quiet"
            label={t('details.freeze.cancel')}
            onPress={() => setConfirmRemove(false)}
          />
        </>
      ) : (
        <UiButton variant="quiet" label={t('members.remove')} onPress={() => setConfirmRemove(true)} />
      )}
      <Note message={message} />
    </View>
  );
}

/** Invite one member by phone (officials, fresh code). Only the chair may invite officials. */
export function InviteForm({ deps }: { deps: Deps }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<ChamaRole>('member');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);

  async function send(): Promise<void> {
    const normalized = normalizePhone(phone);
    if (name.trim() === '' || !normalized.ok) {
      setMessage({ text: t('members.inviteInvalid'), ok: false });
      return;
    }
    setBusy(true);
    setMessage(null);
    const result = await deps.runWithStepUp(
      deps.m2.invite({ name: name.trim(), phone: normalized.e164, role }),
      { reason: 'members.reasonStepUp' },
    );
    setBusy(false);
    if (result.ok) {
      setMessage({ text: t('members.invited', { code: result.data.member_code }), ok: true });
      setName('');
      setPhone('');
      void queryClient.invalidateQueries({ queryKey: ['members', deps.chamaId] });
      return;
    }
    const text = writeFailure(result, (e) => (REFUSALS.has(e.code) ? 'members.refused' : null));
    if (text !== null) setMessage({ text, ok: false });
  }

  const roles = deps.role === 'chair' ? ROLES : (['member'] as const);
  return (
    <View style={styles.form} testID="invite-form">
      <Text style={styles.heading}>{t('members.invite')}</Text>
      <TextField
        label={t('members.name')}
        value={name}
        onChangeText={setName}
        maxLength={80}
        testID="invite-name"
      />
      <TextField
        label={t('members.phone')}
        value={phone}
        onChangeText={setPhone}
        keyboardType="phone-pad"
        testID="invite-phone"
      />
      {roles.length > 1 ? (
        <Segmented
          options={roles.map((key) => ({ key, label: t(ROLE_LABEL[key]) }))}
          value={role}
          onChange={setRole}
        />
      ) : null}
      <Button label={t('members.sendInvite')} busy={busy} onPress={() => void send()} />
      <Note message={message} />
      <Text style={styles.note}>{t('members.inviteNote')}</Text>
    </View>
  );
}

/**
 * Import a roster pasted as CSV (name, phone, optional role). "Check" shows every row and what is
 * wrong without saving; "Import" saves the valid rows. Both need a fresh code.
 */
export function RosterImport({ deps }: { deps: Deps }) {
  const queryClient = useQueryClient();
  const [csv, setCsv] = useState('');
  const [result, setResult] = useState<RosterResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);

  async function send(commit: boolean): Promise<void> {
    if (csv.trim() === '') {
      setMessage({ text: t('members.rosterEmpty'), ok: false });
      return;
    }
    setBusy(true);
    setMessage(null);
    const answer = await deps.runWithStepUp(deps.m2.importRoster(csv, commit), {
      reason: 'members.reasonStepUp',
    });
    setBusy(false);
    if (answer.ok) {
      setResult(answer.data);
      if (commit) {
        setMessage({ text: t('members.rosterImported', { count: answer.data.invited }), ok: true });
        void queryClient.invalidateQueries({ queryKey: ['members', deps.chamaId] });
      }
      return;
    }
    const text = writeFailure(answer, (e) => (e.code === 'validation_error' ? 'members.rosterFormat' : null));
    if (text !== null) setMessage({ text, ok: false });
  }

  return (
    <View style={styles.form} testID="roster-import">
      <Text style={styles.heading}>{t('members.roster')}</Text>
      <Body tone="muted">{t('members.rosterExplain')}</Body>
      <TextField label={t('members.rosterCsv')} value={csv} onChangeText={setCsv} testID="roster-csv" />
      <UiButton
        variant="secondary"
        label={t('members.rosterCheck')}
        disabled={busy}
        onPress={() => void send(false)}
      />
      {result !== null ? (
        <>
          <Text style={styles.note}>
            {t('members.rosterSummary', { valid: result.valid, invalid: result.invalid })}
          </Text>
          {result.rows.map((r) => (
            <LineItem
              key={r.row}
              title={r.name === '' ? t('members.rosterRow', { row: r.row }) : r.name}
              detail={r.error === null ? r.phone : t(ROSTER_ERROR[r.error] ?? 'members.refused')}
              amount=""
              tone={r.error === null ? 'normal' : 'alert'}
            />
          ))}
          {result.valid > 0 ? (
            <Button
              label={t('members.rosterImport', { count: result.valid })}
              busy={busy}
              onPress={() => void send(true)}
            />
          ) : null}
        </>
      ) : null}
      <Note message={message} />
    </View>
  );
}

const styles = StyleSheet.create({
  actions: { gap: space.xs, paddingBottom: space.sm },
  form: { gap: space.sm, paddingTop: space.md },
  heading: { fontSize: 15, fontWeight: '600', color: c.ink },
  ok: { fontSize: 14, color: c.green },
  bad: { fontSize: 14, color: c.alertText },
  note: { fontSize: 13, color: c.muted },
});
