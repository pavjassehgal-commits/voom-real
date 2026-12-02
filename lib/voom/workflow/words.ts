export type PlanWords = {
  id: string; version: number; fingerprint: string; title: string; caption: string; mediaBrief: string;
  description: string; script: string[]; channel: string; reviewed: boolean; hasMedia: boolean;
  pendingBatchIds?: string[];
  imageSupported: boolean; credits: number; remaining: number; entitled: boolean;
};
export type WordsForm = Pick<PlanWords, 'title' | 'caption' | 'mediaBrief'>;
export function wordsForm(value: WordsForm): WordsForm {
  return {title:value.title,caption:value.caption,mediaBrief:value.mediaBrief};
}
export function wordsChanged(form: WordsForm, saved: PlanWords): boolean {
  return form.title !== saved.title || form.caption !== saved.caption || form.mediaBrief !== saved.mediaBrief;
}
export function canMakePlanPicture(saved: PlanWords, form: WordsForm, baseVersion: number): boolean {
  return saved.reviewed && saved.version === baseVersion && !wordsChanged(form, saved)
    && saved.imageSupported && !saved.hasMedia && saved.entitled && saved.remaining >= saved.credits;
}
