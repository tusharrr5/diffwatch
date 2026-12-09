// GitHub Actions workflow commands (`::warning::`, `::error::`, `::notice::`), with their message
// escaped. Takes: the command and a message that may hold text from the pull request (a file name, a
// GitHub error). Returns: one log line. Without the escaping, a line break in that text could start a
// second command of the PR author's choosing (security review L8).

export function workflowCommand(kind: 'warning' | 'error' | 'notice', message: string): string {
  // GitHub's own escaping for command data: % first, so the other escapes are not escaped twice.
  const data = message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  return `::${kind}::${data}`;
}
