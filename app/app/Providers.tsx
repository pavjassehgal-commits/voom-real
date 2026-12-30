"use client";

import { useEffect, type ReactNode } from "react";
import { VoomProvider } from "@/lib/voom/store";
import { ModalProvider } from "@/lib/voom/modal";
import { FilmsProvider } from "@/components/voom/films/engine";
import { ModalHost } from "@/components/voom/ui/Modal";
import { ToastHost } from "@/components/voom/ui/ToastHost";
import { MotionRuntime } from "@/components/voom/motion/MotionRuntime";
import type { BusinessRecord } from "@/lib/voom/types";

import { createClient } from "@/utils/supabase/client";
import { watchAccountBoundary } from "@/lib/voom/account-boundary";
import { workflowCountStore } from "@/lib/voom/workflow-counts";

export function Providers({
  children,
  initialOwnerId,
  initialDisplayName,
  initialEmail,
  initialBusiness,
  films = false,
}: {
  children: ReactNode;
  initialOwnerId: string;
  initialDisplayName: string | null;
  initialEmail: string | null;
  initialBusiness: BusinessRecord | null;
  /** This owner's videos are films. Around the modals too, because the editors open there. */
  films?: boolean;
}) {
  useEffect(() => {
    if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) return;
    return watchAccountBoundary(
      createClient().auth, initialOwnerId,
      () => workflowCountStore.setOwner(null),
      href => window.location.assign(href),
    );
  }, [initialOwnerId]);

  return (
    <VoomProvider key={initialOwnerId} initialDisplayName={initialDisplayName} initialEmail={initialEmail} initialBusiness={initialBusiness}>
      <FilmsProvider films={films}><ModalProvider>
        {children}
        <ModalHost />
        <ToastHost />
        <MotionRuntime />
      </ModalProvider></FilmsProvider>
    </VoomProvider>
  );
}
