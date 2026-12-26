let handedOver: Element | null = null;

/**
 * A ref for a surface that takes focus while it is mounted and gives it back to the element that
 * opened it. Focus that has already moved elsewhere stays there. A surface that replaces this one
 * in the same commit inherits its opener, whose own focus is long gone by then.
 */
export function holdFocus(element: HTMLElement | null) {
  if (element === null) return;
  const opener = handedOver ?? document.activeElement;
  element.focus({ preventScroll: true });
  return () => {
    const focused = document.activeElement;
    if (focused !== document.body && !element.contains(focused)) return;
    handedOver = opener;
    queueMicrotask(() => {
      handedOver = null;
      if (document.activeElement !== document.body) return;
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    });
  };
}
