import { useEffect } from 'react';

/**
 * Tracks the real visible viewport on Android Chrome and iOS Safari
 * so full-screen editors and contextual toolbars sit cleanly right above
 * the software keyboard with zero layout clipping or discomfort.
 */
export function useVisualViewport(): void {
  useEffect(() => {
    const vv = window.visualViewport;
    let raf = 0;
    let lastHeight = -1;
    let lastKbOpen = false;

    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const layoutH = window.innerHeight;
        const visibleH = vv && vv.height > 100 ? Math.round(vv.height) : layoutH;
        const offsetTop = vv ? Math.round(vv.offsetTop) : 0;
        const keyboardHeight = Math.max(0, layoutH - visibleH - offsetTop);
        const active = document.activeElement;
        const isTextFocused =
          active instanceof HTMLInputElement ||
          active instanceof HTMLTextAreaElement ||
          (active instanceof HTMLElement && active.isContentEditable);

        const keyboardOpen = keyboardHeight > 140 || (isTextFocused && keyboardHeight > 100);

        // Write CSS vars directly to avoid re-rendering the entire app tree while scrolling
        if (visibleH > 100 && Math.abs(visibleH - lastHeight) >= 1) {
          lastHeight = visibleH;
          document.documentElement.style.setProperty('--vvh', `${visibleH}px`);
        }
        if (keyboardOpen !== lastKbOpen) {
          lastKbOpen = keyboardOpen;
          document.documentElement.classList.toggle('kb-open', keyboardOpen);
        }
      });
    };

    update();
    vv?.addEventListener('resize', update);
    window.addEventListener('resize', update);
    window.addEventListener('focusin', update);
    window.addEventListener('focusout', update);

    return () => {
      cancelAnimationFrame(raf);
      vv?.removeEventListener('resize', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('focusin', update);
      window.removeEventListener('focusout', update);
      document.documentElement.classList.remove('kb-open');
    };
  }, []);
}
