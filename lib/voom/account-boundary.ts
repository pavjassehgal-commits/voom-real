/** A different authenticated owner must never inherit an open workspace/editor. */
export function watchAccountBoundary(
  auth: { onAuthStateChange: (callback: (event: string, session: { user: { id: string } } | null) => void) => { data: { subscription: { unsubscribe: () => void } } } },
  expectedOwner: string,
  clearCounts: () => void,
  navigate: (href: string) => void,
) {
  let active = true;
  let leaving = false;
  const { data } = auth.onAuthStateChange((_event, session) => {
    if (!active || leaving || session?.user.id === expectedOwner) return;
    leaving = true;
    clearCounts();
    // A full navigation discards old-account page caches and open editors.
    // No content or mutation is copied to the next account.
    navigate(session ? "/app" : "/login");
  });
  return () => { active = false; data.subscription.unsubscribe(); };
}
