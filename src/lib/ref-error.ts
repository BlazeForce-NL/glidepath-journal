/** Refused input or a conflict in the own lists. The API answers with `status`, MCP shows the message to the assistant. */
export class RefDataError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}
