/**
 * Archivo índice de excepciones
 * 
 * Este archivo exporta todas las excepciones en un solo lugar
 * para que sea más fácil importarlas
 */

import AppError from './AppErrors.js';

// Importar excepciones de validación
import {
  NotFoundError,
  ValidationError,
  DuplicateError,
  ConflictError,
  InvalidLinkError
} from './validations.exception.js';

// Importar excepciones de autenticación
import {
  UnauthorizedError,
  ForbiddenError,
  InvalidCredentialsError
} from './auth.exception.js';

// Importar excepciones de servicios
import {
  ServiceUnavailableError
} from './services.exception.js';

// Exportar todo junto
export {
  // Base
  AppError,
  
  // Validación
  NotFoundError,
  ValidationError,
  DuplicateError,
  ConflictError,
  InvalidLinkError,

  // Autenticación
  UnauthorizedError,
  ForbiddenError,
  InvalidCredentialsError,

  // Servicios
  ServiceUnavailableError
};

/**
 * CÓMO USAR ESTE ARCHIVO:
 * 
 * import {
 *   NotFoundError,
 *   ValidationError,
 *   ConflictError
 * } from  './exceptions';
 * 
 *
 */