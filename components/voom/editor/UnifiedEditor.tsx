"use client";

import { ModalBody, ModalHead, ModalShell } from "@/components/voom/ui/Modal";
import { PostEditorModal } from "@/components/voom/modals/PostEditorModal";
import { SocialEditorModal } from "@/components/voom/modals/SocialEditorModal";
import { LinkedInEditorModal } from "@/components/voom/editor/LinkedInEditorModal";
import { useModal } from "@/lib/voom/modal";
import { editorSurfaceFrom } from "@/lib/voom/editor/channel-rules";

/**
 * Wave 2.3 — the one editor every entry point opens (Plan, Approvals,
 * Calendar, Library, content details, Create).
 *
 * The surface is resolved by the shared channel rules from what the entry
 * point knows (kind → editor flag → channel). Each surface keeps its own
 * server-enforced rules: Instagram saves then approves the exact saved
 * version; TikTok confirms each post in its sheet; YouTube saves and decides
 * in one version-checked request; LinkedIn approves exact saved text with a
 * consent tick. An unknown kind never falls back to a guessed editor.
 */
export function UnifiedEditor({ draftId, kind, editor, channel, onChanged }: {
  draftId: string;
  kind?: string | null;
  editor?: string | null;
  channel?: string | null;
  onChanged?: () => void;
}) {
  const surface = editorSurfaceFrom({ kind, editor, channel });
  if (surface === "post") return <PostEditorModal postId={draftId} onChanged={onChanged} />;
  if (surface === "social") return <SocialEditorModal draftId={draftId} onChanged={onChanged} />;
  if (surface === "linkedin") return <LinkedInEditorModal draftId={draftId} onChanged={onChanged} />;
  return <UnsupportedEditor />;
}

function UnsupportedEditor() {
  const { close } = useModal();
  return (
    <ModalShell wide maxWidth={520} escapeToClose={false}>
      <ModalHead title="Can't edit this here" sub="Nothing was changed." onClose={close} />
      <ModalBody>
        <p role="alert" className="text-sm text-text-2">Voom doesn&apos;t recognise this kind of post, so it won&apos;t guess which editor to use. Refresh and try again.</p>
      </ModalBody>
    </ModalShell>
  );
}
