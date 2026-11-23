/** An error that carries the HTTP status the API should answer with, plus optional extra JSON fields. */
export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: Record<string, unknown>) {
    super(message);
  }
}
