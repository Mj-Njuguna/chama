import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { uiPreferenceStorage } from '../lib/uiPreferences';

/** Storage name of the eye toggle's choice (a single boolean; nothing about the person). */
export const FIGURE_PRIVACY_STORE_NAME = 'chm.figure-privacy.v1';

type FigurePrivacy = {
  /** True when the person tapped the eye: hero figures are blurred everywhere in the app. */
  readonly hidden: boolean;
  /**
   * False until the saved choice has been read from the phone. Figures stay hidden until then,
   * so a saved "hidden" never flashes the real numbers on start.
   */
  readonly ready: boolean;
  toggle(): void;
  /** Back to visible (sign-out). */
  reset(): void;
};

/**
 * The eye toggle (D-UI-07): one app-wide UI preference, remembered on the phone and reset on
 * sign-out. It only changes what is drawn; it never touches the figures themselves.
 */
export const useFigurePrivacy = create<FigurePrivacy>()(
  persist(
    (set) => ({
      hidden: false,
      ready: false,
      toggle: () => set((s) => ({ hidden: !s.hidden })),
      reset: () => set({ hidden: false }),
    }),
    {
      name: FIGURE_PRIVACY_STORE_NAME,
      storage: createJSONStorage(() => uiPreferenceStorage),
      partialize: (s) => ({ hidden: s.hidden }),
      // Ready even when reading failed: the default is "visible", as on a fresh install.
      onRehydrateStorage: () => () => {
        useFigurePrivacy.setState({ ready: true });
      },
    },
  ),
);

/** True when hero figures must be drawn hidden (the person chose so, or the choice is not read yet). */
export function useFiguresHidden(): boolean {
  const hidden = useFigurePrivacy((s) => s.hidden);
  const ready = useFigurePrivacy((s) => s.ready);
  return hidden || !ready;
}
