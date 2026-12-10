import { StyleSheet, View } from 'react-native';

import { t } from '../../i18n';
import { space } from '../../theme';
import { Banner, Button, Card, Heading, ListGroup, ListRow, Pill, Screen, Text, Toggle } from '../../ui';
import type { BiometricSetting } from './useBiometricSetting';

/**
 * The signed-in person: name and phone, pending invitations and sign out. Reached from the
 * header (or from "Start a chama" before any chama exists).
 */
export function ProfileScreen({
  name,
  phone,
  invitationCount,
  onInvitations,
  onChangeName,
  onSignOut,
  onClose,
  biometric = null,
}: {
  name: string | null;
  phone: string;
  invitationCount: number;
  onInvitations: () => void;
  onChangeName: () => void;
  onSignOut: () => void;
  onClose: () => void;
  /** Fingerprint and face unlock; `null` hides it (no strong biometrics on this phone). */
  biometric?: BiometricSetting | null;
}) {
  return (
    <Screen testID="profile" footer={<Button variant="quiet" label={t('common.back')} onPress={onClose} />}>
      <Heading level="display">{t('profile.title')}</Heading>
      <ListGroup>
        <ListRow icon="person-outline" title={name ?? '—'} subtitle={t('profile.name')} />
        <ListRow icon="phone" title={phone} subtitle={t('profile.phone')} last />
      </ListGroup>
      <ListGroup>
        <ListRow icon="edit" title={t('profile.changeName')} onPress={onChangeName} />
        <ListRow
          icon="mail-outline"
          title={t('profile.invitations')}
          label={`${t('profile.invitations')}, ${
            invitationCount === 0
              ? t('profile.noInvitations')
              : t('invitations.count', { count: invitationCount })
          }`}
          trailing={
            invitationCount > 0 ? (
              <Pill label={t('invitations.count', { count: invitationCount })} />
            ) : (
              t('profile.noInvitations')
            )
          }
          onPress={onInvitations}
          testID="profile-invitations"
          last
        />
      </ListGroup>
      {biometric === null ? null : (
        <Card testID="profile-biometric">
          <View style={styles.row}>
            <View style={styles.flex}>
              <Text variant="bodyStrong">{t('profile.biometric')}</Text>
              <Text variant="small" tone="secondary">
                {t('profile.biometric.hint')}
              </Text>
            </View>
            <Toggle
              label={t('profile.biometric')}
              value={biometric.enabled}
              onValueChange={biometric.onChange}
              disabled={biometric.busy}
              testID="profile-biometric-switch"
            />
          </View>
          {biometric.error === null ? null : <Banner tone="error" message={biometric.error} />}
        </Card>
      )}
      <Button variant="destructive" icon="logout" label={t('auth.logout')} onPress={onSignOut} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  flex: { flex: 1 },
});
