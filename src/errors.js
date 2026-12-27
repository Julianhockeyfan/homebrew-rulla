export class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const invalid = (message) => new AppError(400, 'invalid', message);
export const notFound = (message) => new AppError(404, 'not_found', message);
export const adapterError = (message, code = 'adapter') => new AppError(502, code, message);
