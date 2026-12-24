/**
 * What a customer reads when the last allowed try has failed. The ordinary
 * messages promise another try, which is no longer true: without this a stopped
 * post says "It will retry" forever. It never claims nothing was published,
 * because an unconfirmed answer can't prove that.
 */
export function stoppedMessage(message: string, attempts: number): string {
  const fact = message.replace(/\s*(?:It will retry|Voom will retry|Voom resumes it)\b[\s\S]*$/, "");
  return `${fact} Voom tried ${attempts} times and has stopped. Check the account, then open the post to try again.`;
}
