import { query } from 'express-validator';
import validate from '../../middlewares/validations.middleware.js';

// Paginación de los listados. sort ordena por un campo fijo de cada listado: solo 1 (ascendente) o -1 (descendente).
// Sin esto, un sort inválido ({ $ne: 1 }, "abc", 2) llegaba a Mongo y daba 500
// maxLimit: por defecto 100; turnos usa más porque el calendario trae la semana entera de un doctor
export const validatePagination = (maxLimit = 100) => [
  // isString antes de cada regla: un parámetro repetido (?sort=1&sort=-1) llega como array
  query('sort')
    .optional()
    .isString().withMessage('El orden debe ser 1 o -1')
    .bail()
    .isIn(['1', '-1']).withMessage('El orden debe ser 1 o -1'),

  // Tope: sin él, ?limit=100000 trae toda la colección en una sola consulta
  query('limit')
    .optional()
    .isString().withMessage(`El límite debe estar entre 1 y ${maxLimit}`)
    .bail()
    .isInt({ min: 1, max: maxLimit }).withMessage(`El límite debe estar entre 1 y ${maxLimit}`),

  // Tope: con limit 100 alcanza para recorrer un millón de documentos
  query('page')
    .optional()
    .isString().withMessage('La página debe estar entre 1 y 10000')
    .bail()
    .isInt({ min: 1, max: 10000 }).withMessage('La página debe estar entre 1 y 10000'),

  validate
];
