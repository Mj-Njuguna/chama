import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

const ReducedMotion = createContext(false);

/**
 * One dark theme. Tokens are plain constants, so components read them directly; the provider
 * owns what depends on the phone's settings ("reduce motion").
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((on) => {
      if (active) setReduced(on);
    });
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => {
      active = false;
      sub.remove();
    };
  }, []);

  return <ReducedMotion.Provider value={reduced}>{children}</ReducedMotion.Provider>;
}

/** True when the phone asks for less motion: animate nothing, change state instantly. */
export function useReducedMotion(): boolean {
  return useContext(ReducedMotion);
}
