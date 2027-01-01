import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { t } from '../../i18n';
import { space } from '../../theme';
import { Button, Card, IconWell, Text, Timeline, type TimelineStep } from '../../ui';
import { RulesScreen } from '../governance/ChamaDetails';
import { contributionRule } from '../governance/ruleText';
import type { Deps } from '../m2/deps';
import { useAuthedQuery } from '../shell/useAuthedQuery';

/**
 * The officials' Collection view before the chama's first contribution cycle: what happens next
 * and a way to check the rules. The server opens the cycle by itself, so this shows only the
 * contribution rule it holds; nothing here works out a date or an amount. The server opens no
 * cycle while the contribution is KES 0, so then the first step is to set one.
 */
export function NoCycleYet({ deps }: { deps: Deps }) {
  const rules = useAuthedQuery(['constitution', deps.chamaId], deps.m2.constitution, deps.callAuthed);
  const [rulesOpen, setRulesOpen] = useState(false);
  const noAmount = rules.data?.contribution_amount_minor === 0;
  const steps: TimelineStep[] = [
    noAmount
      ? {
          key: 'rules',
          title: t('collection.none.stepAmount'),
          detail: t('collection.none.stepAmountDetail'),
          status: 'current',
        }
      : {
          key: 'rules',
          title: t('collection.none.stepRules'),
          ...(rules.data !== undefined ? { detail: contributionRule(rules.data) } : {}),
          status: 'done',
        },
    {
      key: 'opens',
      title: t('collection.none.stepOpens'),
      detail: t('collection.none.stepOpensDetail'),
      status: noAmount ? 'pending' : 'current',
    },
    {
      key: 'pay',
      title: t('collection.none.stepPay'),
      detail: t('collection.none.stepPayDetail'),
      status: 'pending',
    },
  ];
  return (
    <Card testID="collection-no-cycle">
      <View style={styles.head}>
        <IconWell name="event-repeat" />
        <View style={styles.grow}>
          <Text variant="heading" accessibilityRole="header">
            {t('collection.none.title')}
          </Text>
        </View>
      </View>
      <Text tone="secondary">{t('collection.none.body')}</Text>
      <View style={styles.timeline}>
        <Timeline steps={steps} testID="collection-next" />
      </View>
      <Button
        variant="secondary"
        icon="description"
        label={t(noAmount ? 'collection.none.setAmount' : 'collection.none.rules')}
        onPress={() => setRulesOpen(true)}
        testID="collection-open-rules"
      />
      {rulesOpen ? <RulesScreen deps={deps} onClose={() => setRulesOpen(false)} /> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  grow: { flex: 1, minWidth: 0 },
  timeline: { paddingVertical: space.xs },
});
