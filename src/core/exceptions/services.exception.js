import AppError from './AppErrors.js';

/**
 * Error cuando un servicio del que depende la API no está disponible (503): Redis, el microservicio de PDF
 */
export class ServiceUnavailableError extends AppError {
  constructor(message = 'Servicio no disponible', options = {}) {
    super(message, 503, options);
  }
}