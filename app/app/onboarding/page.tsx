import { ThreeScreenOnboarding } from "@/components/voom/onboarding/ThreeScreenOnboarding";
import { isAiVisionConfigured } from "@/lib/ai";
import { loadSetupState } from "@/lib/voom/setup-actions";

export const maxDuration = 60;

export default async function OnboardingPage() {
  // An unavailable read throws into the existing error boundary, never an empty editable kit.
  const state = await loadSetupState();
  return <ThreeScreenOnboarding key={state.ownerId} ownerId={state.ownerId} completed={state.completed}
    initial={state.draft} initialPreviews={state.previews} hasYouTubeHistory={state.hasYouTubeHistory} visionEnabled={isAiVisionConfigured()} />;
}
