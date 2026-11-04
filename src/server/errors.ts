export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const notFound = (message = "Not found") => new AppError(404, "not_found", message);
export const unauthorized = () => new AppError(401, "unauthorized", "Sign in to continue");
export const conflict = (code: string, message: string) => new AppError(409, code, message);
export const badRequest = (message: string, details?: Record<string, unknown>) =>
  new AppError(400, "bad_request", message, details);
