"use client";

import { useEffect, useState } from "react";
import { Btn } from "../ui/primitives";

/**
 * Closing a form never throws typing away without asking, the same question
 * the post editor asks. Give `requestClose` to every Close and Cancel, show
 * `notice` under the header, and pass `escapeToClose={!unsaved}` to the shell.
 */
export function useUnsavedClose({ unsaved, busy = false, close }: { unsaved: boolean; busy?: boolean; close: () => void }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!unsaved) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [unsaved]);
  return {
    requestClose() {
      if (busy) return;
      if (unsaved) setAsking(true);
      else close();
    },
    notice: asking && unsaved ? (
      <div role="alert" className="mx-4 mt-3.5 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber/35 bg-amber/10 px-3.5 py-2.5 text-sm text-text">
        <span>You have unsaved changes. Close and discard them?</span>
        <div className="flex flex-wrap gap-2">
          <Btn variant="ghost" size="sm" onClick={() => setAsking(false)}>Keep editing</Btn>
          <Btn variant="danger" size="sm" onClick={close}>Discard changes</Btn>
        </div>
      </div>
    ) : null,
  };
}
