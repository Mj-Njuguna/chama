import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Animated, Modal, ScrollView, StyleSheet, View } from 'react-native';

import { type MessageKey, t } from '../../i18n';
import { formatKes, minorToInput, parseKesInput } from '../../lib/money';
import { borderWidth, colors, iconSize, radius, size, space, useReducedMotion } from '../../theme';
import {
  Banner,
  Button,
  Card,
  Heading,
  Icon,
  SuccessMark,
  Text,
  TextField,
  Timeline,
  type TimelineStatus,
} from '../../ui';
import { writeFailure } from '../m2/deps';
import type { M2Api, StkRequest, StkStatus } from '../m2/m2Api';
import type { CallAuthed } from '../shell/useAuthedQuery';

/** How often the request status is read while M-Pesa is waiting for the member's PIN. */
export const POLL_MS = 4_000;
/** Stop polling after this; the server sweeps unanswered requests to `timeout` itself. */
export const MAX_WAIT_MS = 120_000;

type Phase =
  | { readonly kind: 'enter' }
  | { readonly kind: 'sending' }
  | { readonly kind: 'waiting'; readonly request: StkRequest }
  | {
      readonly kind: 'done';
      readonly status: Exclude<StkStatus, 'pending'>;
      readonly receipt: string | null;
      /** The amount on the server's STK request (never the typed figure). */
      readonly amountMinor: number;
    }
  | { readonly kind: 'gave_up' };

const RESULT_TEXT: Record<Exclude<StkStatus, 'pending'>, MessageKey> = {
  succeeded: 'pay.succeeded',
  failed: 'pay.failed',
  cancelled: 'pay.cancelled',
  timeout: 'pay.timeout',
};

/**
 * One-tap M-Pesa payment: the member confirms an amount (prefilled with what the server says is
 * still due), the server sends an STK request to their phone, and the app polls its status. The
 * app never decides a payment succeeded: only the server's status does.
 */
export function PayModal({
  visible,
  m2,
  callAuthed,
  prefillMinor,
  onClose,
  pollMs = POLL_MS,
  maxWaitMs = MAX_WAIT_MS,
}: {
  visible: boolean;
  m2: M2Api;
  callAuthed: CallAuthed;
  /** The server's figure for what is still due this cycle; null leaves the field empty. Mount the
   * modal only while it is open so every opening starts from this figure. */
  prefillMinor: number | null;
  onClose: () => void;
  pollMs?: number;
  maxWaitMs?: number;
}) {
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState(prefillMinor === null ? '' : minorToInput(prefillMinor));
  const [amountError, setAmountError] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'enter' });
  const startedAt = useRef(0);

  const waitingId = phase.kind === 'waiting' ? phase.request.stk_request_id : null;
  useEffect(() => {
    if (waitingId === null) return undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (stopped) return;
      if (Date.now() - startedAt.current >= maxWaitMs) {
        setPhase({ kind: 'gave_up' });
        return;
      }
      const result = await callAuthed(m2.stkStatus(waitingId));
      if (stopped) return;
      if (result.ok && result.data.status !== 'pending') {
        setPhase({
          kind: 'done',
          status: result.data.status,
          receipt: result.data.mpesa_receipt,
          amountMinor: result.data.amount_minor,
        });
        void queryClient.invalidateQueries();
        return;
      }
      // Pending, offline or a server hiccup: keep waiting until the deadline.
      timer = setTimeout(() => void tick(), pollMs);
    };
    timer = setTimeout(() => void tick(), pollMs);
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [waitingId, callAuthed, m2, pollMs, maxWaitMs, queryClient]);

  async function submit(): Promise<void> {
    const minor = parseKesInput(amount);
    if (minor === null) {
      setAmountError(t('pay.amountInvalid'));
      return;
    }
    setAmountError(undefined);
    setError(null);
    setPhase({ kind: 'sending' });
    const result = await callAuthed(m2.createStk(minor));
    if (result.ok) {
      startedAt.current = Date.now();
      const request = result.data;
      setPhase(
        request.status === 'pending'
          ? { kind: 'waiting', request }
          : {
              kind: 'done',
              status: request.status,
              receipt: request.mpesa_receipt,
              amountMinor: request.amount_minor,
            },
      );
      return;
    }
    setPhase({ kind: 'enter' });
    setError(
      writeFailure(result, (e) => {
        if (e.code === 'state_conflict' && e.reason === 'payments_not_linked') return 'pay.notLinked';
        if (e.code === 'validation_error') return 'pay.amountInvalid';
        return 'pay.error';
      }),
    );
  }

  let content;
  if (phase.kind === 'waiting' || phase.kind === 'sending') {
    // The steps follow the app's own progress only (request sent, now waiting); whether the
    // payment went through is always the server's status.
    const sent: TimelineStatus = phase.kind === 'waiting' ? 'done' : 'current';
    const pin: TimelineStatus = phase.kind === 'waiting' ? 'current' : 'pending';
    content = (
      <View style={styles.stack} testID="pay-waiting">
        <PhonePulse />
        <View style={styles.center} accessible accessibilityLiveRegion="polite">
          <Heading align="center">{t(phase.kind === 'sending' ? 'pay.waiting' : 'pay.checkPhone')}</Heading>
          {phase.kind === 'waiting' ? (
            <Text tone="secondary" align="center" style={styles.figure}>
              {formatKes(phase.request.amount_minor)}
            </Text>
          ) : null}
        </View>
        <Card>
          <Timeline
            testID="pay-steps"
            steps={[
              { key: 'sent', title: t('pay.step.sent'), status: sent },
              { key: 'pin', title: t('pay.step.pin'), status: pin },
              { key: 'confirm', title: t('pay.step.confirm'), status: 'pending' },
            ]}
          />
        </Card>
        <Text variant="small" tone="secondary" align="center">
          {t('pay.noPrompt')}
        </Text>
        <Button variant="secondary" label={t('common.close')} onPress={onClose} />
      </View>
    );
  } else if (phase.kind === 'done' && phase.status === 'succeeded') {
    content = (
      <View style={styles.stack} testID="pay-result-succeeded">
        <SuccessMark />
        <View style={styles.center} accessible accessibilityLiveRegion="polite">
          <Heading align="center">{t(RESULT_TEXT.succeeded)}</Heading>
          <Text variant="hero" align="center">
            {formatKes(phase.amountMinor)}
          </Text>
        </View>
        {phase.receipt !== null ? (
          <Card>
            <View style={styles.receipt}>
              <Icon name="receipt-long" size={iconSize.sm} color={colors.textSecondary} />
              <Text variant="bodyStrong" style={styles.figure}>
                {t('pay.receipt', { receipt: phase.receipt })}
              </Text>
            </View>
          </Card>
        ) : null}
        <Text variant="small" tone="secondary" align="center">
          {t('pay.updatedNote')}
        </Text>
        <Button label={t('pay.done')} onPress={onClose} />
      </View>
    );
  } else if (phase.kind === 'done' || phase.kind === 'gave_up') {
    const status = phase.kind === 'done' ? phase.status : 'timeout';
    content = (
      <View style={styles.stack} testID={`pay-result-${status}`}>
        <Banner tone={status === 'timeout' ? 'info' : 'error'} message={t(RESULT_TEXT[status])} />
        {status === 'timeout' ? (
          <Button label={t('pay.done')} onPress={onClose} />
        ) : (
          <>
            <Button label={t('pay.again')} onPress={() => setPhase({ kind: 'enter' })} />
            <Button variant="quiet" label={t('common.close')} onPress={onClose} />
          </>
        )}
      </View>
    );
  } else {
    content = (
      <View style={styles.stack}>
        <TextField
          label={t('pay.amount')}
          value={amount}
          onChangeText={setAmount}
          keyboardType="number-pad"
          hint={t('pay.amountHint')}
          testID="pay-amount"
          {...(amountError === undefined ? {} : { error: amountError })}
        />
        {error !== null ? <Banner tone="error" message={error} testID="pay-error" /> : null}
        <Button icon="phone-android" label={t('pay.submit')} onPress={() => void submit()} />
        <Button variant="quiet" label={t('common.cancel')} onPress={onClose} />
      </View>
    );
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <ScrollView contentContainerStyle={styles.screen} testID="pay-modal">
        <Heading>{t('pay.title')}</Heading>
        {content}
      </ScrollView>
    </Modal>
  );
}

/**
 * A phone in a soft circle with two rings that spread slowly while M-Pesa waits for the PIN.
 * Decorative; static when the phone asks for reduced motion.
 */
function PhonePulse() {
  const reduced = useReducedMotion();
  const [pulse] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (reduced) return undefined;
    const loop = Animated.loop(Animated.timing(pulse, { toValue: 1, duration: 1600, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [pulse, reduced]);
  const ring = (offset: number) => {
    const phase = Animated.modulo(Animated.add(pulse, offset), 1);
    return {
      opacity: phase.interpolate({ inputRange: [0, 1], outputRange: [0.8, 0] }),
      transform: [{ scale: phase.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1.5] }) }],
    };
  };
  return (
    <View style={styles.pulse} importantForAccessibility="no-hide-descendants">
      {reduced ? null : (
        <>
          <Animated.View style={[styles.ring, ring(0)]} />
          <Animated.View style={[styles.ring, ring(0.5)]} />
        </>
      )}
      <View style={styles.disc}>
        <Icon name="phone-android" size={iconSize.lg} color={colors.textPrimary} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flexGrow: 1, padding: space.lg, gap: space.md, backgroundColor: colors.background },
  stack: { gap: space.md },
  center: { alignItems: 'center', gap: space.xxs },
  figure: { fontVariant: ['tabular-nums'] },
  receipt: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  pulse: {
    width: size.mark,
    height: size.mark,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ring: {
    position: 'absolute',
    width: size.markDisc,
    height: size.markDisc,
    borderRadius: radius.pill,
    borderWidth: borderWidth.strong,
    borderColor: colors.textSecondary,
  },
  disc: {
    width: size.markDisc,
    height: size.markDisc,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
