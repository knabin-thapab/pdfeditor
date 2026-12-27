import { useEffect, useState } from 'react';

interface ViewportState {
  height: number;
  offsetTop: number;
  keyboardOpen: boolean;
  keyboardHeight: number;
}

/**
 * Tracks the real visible viewport on Android Chrome and iOS Safari
 * so full-screen editors and contextual toolbars sit cleanly right above
 * the software keyboard with zero layout clipping or discomfort.
 */
export function useVisualViewport(): ViewportState {
  const read = (): ViewportState => {
    if (typeof window === 'undefined') {
      return { height: 0, offsetTop: 0, keyboardOpen: false, keyboardHeight: 0 };
    }
    const vv = window.visualViewport;
    const layoutH = window.innerHeight;
    if (!vv) {
      return { height: layoutH, offsetTop: 0, keyboardOpen: false, keyboardHeight: 0 };
    }
    const keyboardHeight = Math.max(0, Math.round(layoutH - vv.height - vv.offsetTop));
    const active = document.activeElement;
    const isTextFocused =
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement ||
      (active instanceof HTMLElement && active.isContentEditable);

    // Threshold avoids false positives from Chrome URL bar collapse/expand (~56-100px)
    const keyboardOpen = keyboardHeight > 140 || (isTextFocused && keyboardHeight > 100);
    return {
      height: Math.round(vv.height),
      offsetTop: Math.round(vv.offsetTop),
      keyboardOpen,
      keyboardHeight,
    };
  };

  const [state, setState] = useState<ViewportState>(read);

  useEffect(() => {
    const vv = window.visualViewport;
    let raf = 0;

    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const next = read();
        setState(next);
        document.documentElement.style.setProperty('--vvh', `${next.height}px`);
        document.documentElement.classList.toggle('kb-open', next.keyboardOpen);
      });
    };

    update();
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    window.addEventListener('focusin', update);
    window.addEventListener('focusout', update);

    return () => {
      cancelAnimationFrame(raf);
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('focusin', update);
      window.removeEventListener('focusout', update);
      document.documentElement.classList.remove('kb-open');
    };
  }, []);

  return state;
}
