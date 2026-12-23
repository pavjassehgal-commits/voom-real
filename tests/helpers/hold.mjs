/** In-page helper: a real press-and-hold, long enough to confirm, then a lift (paid and destructive controls). */
export const HOLD_JS = `window.__hold = async (element) => {
  const box = element.getBoundingClientRect();
  const send = (target, type) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: 0, pointerType: "touch", clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }));
  send(element, "pointerdown");
  // Lift the moment the control reports the hold is over, as a person would.
  const deadline = performance.now() + 3000;
  await new Promise((resolve) => setTimeout(resolve, 50));
  while (element.isConnected && element.dataset.hold === "holding" && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 8));
  send(element.isConnected ? element : document.body, "pointerup");
  if (element.isConnected) element.click();
};`;
