import { Icon } from "@/components/voom/icons";

/** Words that no longer suit the day a post goes out. It informs; the owner decides. */
export function TimingNote({ notes, className = "" }: { notes?: readonly string[]; className?: string }) {
  if (!notes?.length) return null;
  return (
    <div role="status" data-timing-note="" className={`flex items-start gap-2 rounded-[14px] border border-amber/40 bg-amber/10 px-3 py-2 text-sm text-text ${className}`}>
      <Icon name="info" size={15} className="mt-[3px] shrink-0 text-amber" />
      <div className="min-w-0"><p className="font-semibold">Check the words against the date</p>{notes.slice(0, 3).map((note) => <p key={note} className="break-words">{note}</p>)}</div>
    </div>
  );
}
