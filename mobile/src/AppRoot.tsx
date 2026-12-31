import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { useEffect, useMemo } from 'react';

import { type AppServices, createAppServices } from './auth/appServices';
import { AppServicesProvider } from './auth/AppServicesContext';
import { SessionProvider } from './auth/SessionProvider';
import { StepUpProvider } from './auth/StepUpProvider';
import { useChamaUi } from './features/chamas/store';
import { t } from './i18n';
import { createOfflineCache, isPersisted, type OfflineCache } from './lib/offlineCache';
import { colors } from './theme';
import { Banner, Heading, HeroIcon, Screen, useFigurePrivacy } from './ui';

export function ConfigError({ message }: { message: string }) {
  return (
    <Screen testID="config-error" centered>
      <HeroIcon name="settings" />
      <Heading level="display">{t('config.error.title')}</Heading>
      <Banner tone="error" message={message} />
    </Screen>
  );
}

/** Cached reads only; writes are never retried silently and need connectivity. */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 30_000, gcTime: 24 * 3600_000 },
      mutations: { retry: false },
    },
  });
}

export function AppRoot({
  apiBaseUrl,
  create = createAppServices,
  offlineCache,
}: {
  apiBaseUrl: string;
  /** Injectable for tests. */
  create?: (apiBaseUrl: string) => AppServices;
  /** The offline read cache (item 13); injectable for tests. */
  offlineCache?: OfflineCache;
}) {
  const services = useMemo(() => create(apiBaseUrl), [apiBaseUrl, create]);
  const queryClient = useMemo(() => createQueryClient(), []);
  const cache = useMemo(() => offlineCache ?? createOfflineCache(), [offlineCache]);

  // Signing out (any reason) forgets everything read for the previous user, on the phone too.
  useEffect(
    () =>
      services.signedOut.subscribe(() => {
        queryClient.clear();
        void cache.clear();
        useChamaUi.getState().reset();
        useFigurePrivacy.getState().reset();
      }),
    [services, queryClient, cache],
  );

  // Offline read cache: load the last copy once, then save the allowlisted reads when they
  // change (debounced). Screens only render signed in, so nothing shows before an unlock.
  useEffect(() => {
    void cache.restore(queryClient);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || !isPersisted(event.query)) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => void cache.save(queryClient), 1_000);
    });
    return () => {
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
    };
  }, [queryClient, cache]);

  return (
    <QueryClientProvider client={queryClient}>
      <AppServicesProvider services={services}>
        <SessionProvider
          session={services.session}
          sessionApi={services.sessionApi}
          signedOut={services.signedOut}
          consentRequired={services.consentRequired}
          clock={services.clock}
        >
          <StepUpProvider
            tokens={services.session.tokens}
            api={services.stepUpApi}
            {...(services.devReadStepUpCode === undefined ? {} : { devReadCode: services.devReadStepUpCode })}
          >
            <Stack
              screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }}
            />
          </StepUpProvider>
        </SessionProvider>
      </AppServicesProvider>
    </QueryClientProvider>
  );
}
