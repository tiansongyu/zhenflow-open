export type RouterNavigationType = 'POP' | 'PUSH' | 'REPLACE';

/**
 * Decide whether the browser viewport should jump back to the top on a route change.
 * - Navigating to any `/media/:id` or `/watch/:itemId` always resets to top (even on POP)
 *   so users never land in the lower recommendation grid instead of the hero/player.
 * - Returning via browser Back/Forward (`POP`) to `/discover` yields to DiscoverPage's
 *   explicit sessionStorage scroll restoration.
 * - Same-pathname query updates stay at the current scroll offset.
 */
export function shouldResetScrollOnRouteChange(
  prevPathname: string | null,
  nextPathname: string,
  navigationType: RouterNavigationType,
): boolean {
  if (prevPathname === nextPathname) return false;
  if (nextPathname.startsWith('/media/') || nextPathname.startsWith('/watch/')) {
    return true;
  }
  if (navigationType === 'POP' && nextPathname === '/discover') {
    return false;
  }
  return true;
}

export function resetViewportScrollAndFocus(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  try {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
  } catch {
    window.scrollTo(0, 0);
  }
  document.documentElement.scrollTop = 0;
  document.body.scrollTop = 0;

  const active = document.activeElement;
  if (
    active instanceof HTMLElement &&
    active !== document.body &&
    active !== document.documentElement &&
    !active.closest('header')
  ) {
    active.blur();
  }
}
