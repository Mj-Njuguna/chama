import { t } from '../../i18n';
import { Button, Heading, ListGroup, ListRow, Pill, Screen } from '../../ui';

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
}: {
  name: string | null;
  phone: string;
  invitationCount: number;
  onInvitations: () => void;
  onChangeName: () => void;
  onSignOut: () => void;
  onClose: () => void;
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
      <Button variant="destructive" icon="logout" label={t('auth.logout')} onPress={onSignOut} />
    </Screen>
  );
}
