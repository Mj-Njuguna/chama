import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { LinkButton } from '../../components/ui';
import { t } from '../../i18n';
import { c } from '../app/theme';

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
    <SafeAreaView style={styles.screen} testID="profile">
      <ScrollView contentContainerStyle={styles.content}>
        <Text accessibilityRole="header" style={styles.title}>
          {t('profile.title')}
        </Text>
        <View style={styles.group}>
          <View style={styles.row} accessible>
            <Text style={styles.label}>{t('profile.name')}</Text>
            <Text style={styles.value}>{name ?? '—'}</Text>
          </View>
          <View style={[styles.row, styles.rowLast]} accessible>
            <Text style={styles.label}>{t('profile.phone')}</Text>
            <Text style={styles.value}>{phone}</Text>
          </View>
        </View>
        <LinkButton label={t('profile.changeName')} onPress={onChangeName} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${t('profile.invitations')}, ${
            invitationCount === 0
              ? t('profile.noInvitations')
              : t('invitations.count', { count: invitationCount })
          }`}
          onPress={onInvitations}
          style={styles.navRow}
          testID="profile-invitations"
        >
          <Text style={styles.navLabel}>{t('profile.invitations')}</Text>
          {invitationCount > 0 ? (
            <View style={styles.pill}>
              <Text style={styles.pillText}>{t('invitations.count', { count: invitationCount })}</Text>
            </View>
          ) : (
            <Text style={styles.value}>{t('profile.noInvitations')}</Text>
          )}
        </Pressable>
        <LinkButton label={t('auth.logout')} onPress={onSignOut} />
      </ScrollView>
      <View style={styles.footer}>
        <LinkButton label={t('common.back')} onPress={onClose} />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.white },
  content: { paddingHorizontal: 24, paddingTop: 40, paddingBottom: 16, gap: 16 },
  title: { fontSize: 26, fontWeight: '700', color: c.ink },
  group: { borderWidth: 1, borderColor: c.border, borderRadius: 14 },
  row: { paddingHorizontal: 16, paddingVertical: 14, borderBottomWidth: 1, borderColor: c.border, gap: 2 },
  rowLast: { borderBottomWidth: 0 },
  label: { fontSize: 13, color: c.muted },
  value: { fontSize: 16, color: c.ink },
  navRow: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: 14,
  },
  navLabel: { fontSize: 16, fontWeight: '600', color: c.ink },
  pill: { backgroundColor: c.tealSoft, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  pillText: { fontSize: 13, fontWeight: '700', color: c.teal },
  footer: {
    paddingHorizontal: 24,
    paddingTop: 8,
    paddingBottom: 16,
    borderTopWidth: 1,
    borderColor: c.border,
  },
});
