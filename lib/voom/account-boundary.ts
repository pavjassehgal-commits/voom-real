type BoundaryChannel = Pick<BroadcastChannel, "postMessage" | "close" | "addEventListener" | "removeEventListener">;
type OpenChannel = () => BoundaryChannel | null;

function openSignOutChannel(): BoundaryChannel | null {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") return null;
  try { return new BroadcastChannel("voom:account-boundary"); }
  catch { return null; } // Existing Supabase boundary detection remains available.
}

/** Full document navigation so signing out discards all client caches and open editors. */
export function navigateAcrossAccountBoundary(href: string) {
  if (typeof window !== "undefined") window.location.assign(href);
}

/** Notify other tabs only after server cookies/session have been signed out. */
export async function signOutAcrossTabs(
  signOut: () => Promise<void>, ownerId: string | null, navigate: (href: string) => void,
  openChannel: OpenChannel = openSignOutChannel,
) {
  await signOut();
  const channel = ownerId ? openChannel() : null;
  try { channel?.postMessage({ type: "SIGNED_OUT", ownerId }); }
  finally { channel?.close(); navigate("/login"); }
}

/** A different authenticated owner must never inherit an open workspace/editor. */
export function watchAccountBoundary(
  auth: { getSession?: () => Promise<{ data: { session: { user: { id: string } } | null }; error?: unknown }>; onAuthStateChange: (callback: (event: string, session: { user: { id: string } } | null) => void) => { data: { subscription: { unsubscribe: () => void } } } },
  expectedOwner: string,
  clearCounts: () => void,
  navigate: (href: string) => void,
  openChannel: OpenChannel = openSignOutChannel,
) {
  let active = true;
  let leaving = false;
  const leave = (session: { user: { id: string } } | null) => {
    if (!active || leaving || session?.user.id === expectedOwner) return;
    leaving = true;
    clearCounts();
    // A full navigation discards old-account page caches and open editors.
    // No content or mutation is copied to the next account.
    navigate(session ? "/app" : "/login");
  };
  const { data } = auth.onAuthStateChange((_event, session) => leave(session));
  const channel = openChannel();
  const signedOut = (event: MessageEvent) => {
    if (event.data?.type === "SIGNED_OUT" && event.data.ownerId === expectedOwner) leave(null);
  };
  channel?.addEventListener("message", signedOut);
  // Two windows side by side are both always visible, so signing in to another
  // account in one is only noticed here when the owner comes back to this one.
  const returned = () => {
    void auth.getSession?.().then(({ data: current, error }) => { if (!error) leave(current.session); }, () => undefined);
  };
  if (typeof window !== "undefined") window.addEventListener?.("focus", returned);
  return () => {
    active = false;
    if (typeof window !== "undefined") window.removeEventListener?.("focus", returned);
    channel?.removeEventListener("message", signedOut);
    channel?.close();
    data.subscription.unsubscribe();
  };
}
