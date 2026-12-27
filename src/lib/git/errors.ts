/** Pull refused: the remote changed files that have uncommitted edits here. */
export class UncommittedChangesError extends Error {
  constructor(readonly paths: string[]) {
    super(`Commit your changes to ${paths.join(', ')} before pulling.`);
    this.name = 'UncommittedChangesError';
  }
}
