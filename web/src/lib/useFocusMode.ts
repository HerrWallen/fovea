import { SetStateAction, useCallback, useRef, useState } from 'react';

interface UseFocusModeOptions {
  autoTypewriterInFocus: boolean;
}

/**
 * Hanterar fokusläge och skrivmaskinsrullning, och slår automatiskt på/återställer
 * skrivmaskinsrullning vid inträde och utträde ur fokusläge när `autoTypewriterInFocus` är aktiv.
 */
export function useFocusMode({ autoTypewriterInFocus }: UseFocusModeOptions) {
  const [focusMode, setFocusModeRaw] = useState(false);
  const [typewriterMode, setTypewriterModeRaw] = useState(false);

  const focusModeRef = useRef(false);
  const typewriterModeRef = useRef(false);
  const autoTypewriterRef = useRef(autoTypewriterInFocus);
  autoTypewriterRef.current = autoTypewriterInFocus;

  const preFocusTypewriterRef = useRef<boolean | null>(null);

  const setTypewriterMode = useCallback((next: SetStateAction<boolean>) => {
    const prev = typewriterModeRef.current;
    const resolved = typeof next === 'function' ? next(prev) : next;
    typewriterModeRef.current = resolved;
    setTypewriterModeRaw(resolved);
  }, []);

  const setFocusMode = useCallback((next: SetStateAction<boolean>) => {
    const prev = focusModeRef.current;
    const resolved = typeof next === 'function' ? next(prev) : next;
    if (resolved === prev) return;

    focusModeRef.current = resolved;
    setFocusModeRaw(resolved);

    if (resolved) {
      if (autoTypewriterRef.current) {
        const previousTypewriter = typewriterModeRef.current;
        preFocusTypewriterRef.current = previousTypewriter;
        if (!previousTypewriter) {
          typewriterModeRef.current = true;
          setTypewriterModeRaw(true);
        }
      } else {
        preFocusTypewriterRef.current = null;
      }
      return;
    }

    if (preFocusTypewriterRef.current !== null) {
      const restoreTo = preFocusTypewriterRef.current;
      preFocusTypewriterRef.current = null;
      if (typewriterModeRef.current !== restoreTo) {
        typewriterModeRef.current = restoreTo;
        setTypewriterModeRaw(restoreTo);
      }
    }
  }, []);

  return {
    focusMode,
    setFocusMode,
    typewriterMode,
    setTypewriterMode,
  };
}
