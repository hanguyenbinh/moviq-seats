/** Thrown by stubs that a later Implement task fills (tasks.md header, RED rule). */
export class NotImplementedError extends Error {
  constructor(what: string) {
    super(`not implemented: ${what}`);
    this.name = 'NotImplementedError';
  }
}
