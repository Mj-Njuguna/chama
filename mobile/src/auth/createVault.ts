import { type BiometricUnlock, createBiometricUnlock } from './biometricKey';
import { type DeviceIdentityStore, KeyValueDeviceIdentityStore } from './deviceIdentity';
import { type InstallMarker, platformInstallMarker } from './firstRun';
import { createMonotonicClock, type MonotonicClock } from './monotonicClock';
import { secureStoreKV } from './secureStore';
import { SecureStoreVault } from './secureStoreVault';
import type { SecureVault } from './vault';

export type DeviceStorage = {
  readonly vault: SecureVault;
  readonly identity: DeviceIdentityStore;
  /** Idle re-lock clock (monotonic). */
  readonly clock: MonotonicClock;
  /** First launch after a (re)install (firstRun.ts). */
  readonly installMarker?: InstallMarker;
  /** Opt-in biometric unlock key (biometricKey.ts). */
  readonly biometric?: BiometricUnlock;
};

/** The app's vault, device identity and idle clock. */
export function createDeviceStorage(): DeviceStorage {
  return {
    vault: new SecureStoreVault(secureStoreKV),
    identity: new KeyValueDeviceIdentityStore(secureStoreKV),
    clock: createMonotonicClock(),
    installMarker: platformInstallMarker(secureStoreKV),
    biometric: createBiometricUnlock(secureStoreKV),
  };
}
