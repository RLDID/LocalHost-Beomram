export class ForecastValidationError extends Error {
  constructor(message, code = 'INVALID_INPUT') {
    super(message);
    this.name = 'ForecastValidationError';
    this.code = code;
  }
}

export class ForecastConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ForecastConflictError';
    this.code = 'CONFLICT';
  }
}

export class ForecastStorageError extends Error {
  constructor(cause) {
    super('Forecast storage is unavailable.', { cause });
    this.name = 'ForecastStorageError';
    this.code = 'SERVICE_UNAVAILABLE';
  }
}
