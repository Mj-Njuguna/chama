import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { ApiError } from '../../api/errors';
import type { RunWithStepUp } from '../../auth/StepUpProvider';
import type { AuthedResult } from '../../auth/tokenManager';
import { type MessageKey, t } from '../../i18n';
import { c } from '../app/theme';
import type { ChamaApi } from '../chamas/chamaApi';
import { ChamaSwitcher } from '../chamas/ChamaSwitcher';
import { CreateChamaScreen } from '../chamas/CreateChamaScreen';
import { useChamaUi } from '../chamas/store';
import { ContributionsTab } from '../contributions/ContributionsTab';
import { GovernanceTab } from '../governance/GovernanceTab';
import { HomeScreen } from '../home/HomeScreen';
import { type InvitationActions, InvitationsScreen } from '../invitations/InvitationsScreen';
import type { LoansApi } from '../loans/api';
import { LoansTab } from '../loans/LoansTab';
import type { Deps } from '../m2/deps';
import type { M2Api } from '../m2/m2Api';
import { NameScreen } from '../onboarding/NameScreen';
import type { Me } from '../onboarding/onboardingApi';
import { PayModal } from '../payments/PayModal';
import { ProfileScreen } from '../profile/ProfileScreen';
import { NoData, StaleNotice } from './QueryStates';
import { type Overlay, shellRoute } from './shellRoute';
import { type CallAuthed, useAuthedQuery } from './useAuthedQuery';

export type Tab = 'home' | 'ledger' | 'loans' | 'governance';

const TABS: readonly { key: Tab; label: MessageKey }[] = [
  { key: 'home', label: 'tabs.home' },
  { key: 'ledger', label: 'tabs.ledger' },
  { key: 'loans', label: 'tabs.loans' },
  { key: 'governance', label: 'tabs.governance' },
];

/** Plain message for a failed write; `null` means it worked. */
function writeError(
  result: { ok: boolean } & Partial<{ error: ApiError; offline: true; signedOut: unknown }>,
): string | null {
  if (result.ok) return null;
  if (result.offline === true) return t('common.needsConnection');
  if (result.signedOut !== undefined) return null; // the session provider shows the login screen
  if (result.error?.code === 'rate_limited') return t('chamas.create.rateLimited');
  if (result.error?.code === 'chama_not_available') return t('chamas.switcher.notAvailable');
  return t('common.failed');
}

const CHANGE_NAME_TITLE: MessageKey = 'name.title.change';

/** Message for a failed invitation answer; `null` when the session provider takes over. */
function invitationError(
  result: { ok: boolean } & Partial<{ error: ApiError; offline: true; signedOut: unknown }>,
): MessageKey | null {
  if (result.offline === true) return 'common.needsConnection';
  if (result.signedOut !== undefined) return null;
  if (result.error?.code === 'chama_not_available') return 'invitations.gone';
  return 'invitations.failed';
}

/** Up to two initials for the profile button; a neutral mark when there is no name yet. */
export function initials(name: string | null): string {
  const parts = (name ?? '')
    .trim()
    .split(/\s+/)
    .filter((part) => part.length > 0);
  if (parts.length === 0) return '•';
  return parts
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('');
}

/**
 * Signed-in app: chama picker and the four tabs of the role-based shell. The active chama is the
 * server's (GET /me, switch-chama); Zustand only mirrors it for the UI.
 */
export function SignedInApp({
  api,
  m2,
  loans,
  callAuthed,
  runWithStepUp,
  onLogout,
  setName,
}: {
  api: ChamaApi;
  m2: M2Api;
  loans: LoansApi;
  callAuthed: CallAuthed;
  runWithStepUp: RunWithStepUp;
  onLogout: (scope: 'this_device' | 'everywhere') => Promise<void>;
  /** PATCH /me with a new display name (the profile's "Change name"). */
  setName: (displayName: string) => Promise<AuthedResult<Me>>;
}) {
  const queryClient = useQueryClient();
  const me = useAuthedQuery(['me'], api.me, callAuthed);
  const activeChamaId = useChamaUi((s) => s.activeChamaId);
  const setActiveChama = useChamaUi((s) => s.setActiveChama);
  const [tab, setTab] = useState<Tab>('home');
  const [overlay, setOverlay] = useState<Overlay>('none');
  // Pending invitations are shown once after sign-in; then they stay reachable from the profile.
  const [invitesSeen, setInvitesSeen] = useState(false);
  // Prefill for the M-Pesa modal; `undefined` means the modal is closed.
  const [payPrefill, setPayPrefill] = useState<number | null | undefined>(undefined);

  const serverActive = me.data?.active_chama_id ?? null;
  useEffect(() => {
    if (me.data !== undefined) setActiveChama(serverActive);
  }, [me.data, serverActive, setActiveChama]);

  async function switchTo(chamaId: string): Promise<string | null> {
    const result = await callAuthed(api.switchTo(chamaId));
    const error = writeError(result);
    if (result.ok) {
      setActiveChama(result.data.active_chama_id);
      setTab('home');
      setOverlay('none');
      await queryClient.invalidateQueries({ queryKey: ['me'] });
    }
    return error;
  }

  async function create(name: string): Promise<string | null> {
    const result = await callAuthed(api.create(name));
    const error = writeError(result);
    if (result.ok) {
      setActiveChama(result.data.active_chama_id);
      setTab('governance');
      setOverlay('none');
      await queryClient.invalidateQueries({ queryKey: ['me'] });
    }
    return error;
  }

  if (me.data === undefined) {
    return <NoData loading={me.isPending} error={me.error} onRetry={() => void me.refetch()} />;
  }
  const memberships = me.data.memberships.filter((m) => m.status === 'active');
  const pending = me.data.memberships.filter((m) => m.status === 'invited');
  const current = memberships.find((m) => m.chama_id === activeChamaId);

  const invitationActions: InvitationActions = {
    async accept(chamaId, scheduledStkOptIn) {
      const result = await callAuthed(api.acceptInvitation(chamaId, scheduledStkOptIn));
      if (!result.ok) {
        if (result.status === 404) void me.refetch();
        return invitationError(result);
      }
      setInvitesSeen(true);
      // Land on the chama's home screen (switchTo picks the Home tab and closes overlays).
      return (await switchTo(chamaId)) === null ? null : 'invitations.failed';
    },
    async decline(chamaId) {
      const result = await callAuthed(api.declineInvitation(chamaId));
      if (!result.ok) {
        if (result.status === 404) void me.refetch();
        return invitationError(result);
      }
      if (pending.length <= 1) {
        // That was the last one: continue to normal routing.
        setInvitesSeen(true);
        setOverlay('none');
      }
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      return null;
    },
  };
  const openProfile = () => setOverlay('profile');

  const route = shellRoute({
    overlay,
    pendingInvites: pending.length,
    invitesSeen,
    activeChamas: memberships.length,
    hasCurrent: current !== undefined,
  });

  if (route === 'invitations') {
    const fromProfile = overlay === 'invitations';
    return (
      <InvitationsScreen
        invites={pending}
        loading={me.isFetching && pending.length === 0}
        loadFailed={
          me.error === null ? null : me.error.failure === 'offline' ? 'common.offlineEmpty' : 'common.failed'
        }
        onRetry={() => void me.refetch()}
        actions={invitationActions}
        onClose={() => {
          setInvitesSeen(true);
          setOverlay(fromProfile ? 'profile' : 'none');
        }}
        closeLabel={fromProfile ? 'common.back' : 'invitations.later'}
      />
    );
  }

  if (route === 'profile') {
    return (
      <ProfileScreen
        name={me.data.user.display_name}
        phone={me.data.user.phone}
        invitationCount={pending.length}
        onInvitations={() => setOverlay('invitations')}
        onChangeName={() => setOverlay('changeName')}
        onSignOut={() => void onLogout('this_device')}
        onClose={() => setOverlay('none')}
      />
    );
  }

  if (route === 'changeName') {
    return (
      <NameScreen
        title={CHANGE_NAME_TITLE}
        suggested={me.data.user.display_name}
        setName={setName}
        onMe={() => {
          void queryClient.invalidateQueries({ queryKey: ['me'] });
          setOverlay('profile');
        }}
        onCancel={() => setOverlay('profile')}
      />
    );
  }

  if (route === 'create') {
    return (
      <CreateChamaScreen
        onCreate={create}
        onProfile={openProfile}
        {...(memberships.length === 0 ? {} : { onCancel: () => setOverlay('none') })}
      />
    );
  }

  if (route === 'switcher' || current === undefined) {
    return (
      <ChamaSwitcher
        memberships={memberships}
        activeChamaId={current === undefined ? null : current.chama_id}
        onSwitch={switchTo}
        onCreate={() => setOverlay('create')}
        {...(current === undefined ? {} : { onClose: () => setOverlay('none') })}
      />
    );
  }

  const deps: Deps = {
    chamaApi: api,
    m2,
    callAuthed,
    runWithStepUp,
    chamaId: current.chama_id,
    role: current.role,
    myUserId: me.data.user.id,
  };

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']} testID="signed-in">
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chamas.switcher.open', { name: current.chama_name })}
          onPress={() => setOverlay('switcher')}
          style={styles.chamaButton}
          testID="open-switcher"
        >
          <Text style={styles.chamaName} numberOfLines={1}>
            {current.chama_name}
          </Text>
          <Text style={styles.role}>{t(`role.${current.role}`)}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            pending.length > 0 ? t('profile.openWithInvites', { count: pending.length }) : t('profile.open')
          }
          onPress={openProfile}
          style={styles.profileButton}
          testID="open-profile"
        >
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{initials(me.data.user.display_name)}</Text>
          </View>
          {pending.length > 0 ? <View style={styles.dot} /> : null}
        </Pressable>
      </View>
      <StaleNotice error={me.error} />
      <View style={styles.body}>
        {tab === 'home' ? (
          <HomeScreen
            api={api}
            m2={m2}
            callAuthed={callAuthed}
            chamaId={current.chama_id}
            onPay={(prefill) => setPayPrefill(prefill)}
          />
        ) : null}
        {tab === 'ledger' ? <ContributionsTab key={current.chama_id} deps={deps} /> : null}
        {tab === 'governance' ? <GovernanceTab key={current.chama_id} deps={deps} /> : null}
        {tab === 'loans' ? <LoansTab key={current.chama_id} deps={{ ...deps, loans }} /> : null}
        {payPrefill !== undefined ? (
          <PayModal
            visible
            m2={m2}
            callAuthed={callAuthed}
            prefillMinor={payPrefill ?? null}
            onClose={() => setPayPrefill(undefined)}
          />
        ) : null}
      </View>
      <SafeAreaView edges={['bottom']} style={styles.tabBar}>
        <View style={styles.tabRow} accessibilityRole="tablist">
          {TABS.map((item) => {
            const on = item.key === tab;
            return (
              <Pressable
                key={item.key}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                accessibilityLabel={t(item.label)}
                onPress={() => setTab(item.key)}
                style={styles.tab}
                testID={`tab-${item.key}`}
              >
                <Text style={[styles.tabText, on && styles.tabTextOn]} numberOfLines={2}>
                  {t(item.label)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </SafeAreaView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.surface },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 8,
    backgroundColor: c.white,
    borderBottomWidth: 1,
    borderBottomColor: c.border,
  },
  chamaButton: { flex: 1, minHeight: 48, justifyContent: 'center' },
  profileButton: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: c.tealSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 14, fontWeight: '700', color: c.teal },
  dot: {
    position: 'absolute',
    top: 8,
    right: 6,
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: c.alertDot,
    borderWidth: 2,
    borderColor: c.white,
  },
  chamaName: { fontSize: 18, fontWeight: '700', color: c.ink },
  role: { fontSize: 13, color: c.muted },
  body: { flex: 1 },
  tabBar: { backgroundColor: c.white, borderTopWidth: 1, borderTopColor: c.border },
  tabRow: { flexDirection: 'row', minHeight: 56 },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4, paddingVertical: 8 },
  tabText: { fontSize: 12, color: c.tabIdle, textAlign: 'center', fontWeight: '500' },
  tabTextOn: { color: c.teal, fontWeight: '700' },
});
