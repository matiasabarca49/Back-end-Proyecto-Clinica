import { body, checkExact } from 'express-validator';
import validate from '../../middlewares/validations.middleware.js';
import { requiredEnvVars } from '../../config/env.config.js';

const { AI_MAX_INPUT_CHARS } = requiredEnvVars;

/**
 * Request
 */

export const validateChat = [
    // checkExact: solo se acepta message. model, system, role, tools o cualquier otro campo
    // se rechazan: el que pregunta no elige modelo ni instrucciones
    checkExact([
        body('message')
            // isString antes de trim: si no, trim convierte un número en texto y lo deja pasar
            .isString().withMessage('El mensaje debe ser texto')
            .bail()
            .trim()
            .notEmpty().withMessage('El mensaje no puede estar vacío')
            .bail()
            .isLength({ max: AI_MAX_INPUT_CHARS }).withMessage(`El mensaje no puede superar los ${AI_MAX_INPUT_CHARS} caracteres`),
    ], {
        locations: ['body'],
        message: (fields) => `Campos no permitidos: ${fields.map(({ path }) => path).join(', ')}`,
    }),

    validate
];

/**
 * TOOLS
 */

// Argumentos de las tools (ai.tools.js): el modelo puede mandar cualquier cosa,
// así que cada argumento se valida como una entrada de usuario

// Largo del texto de búsqueda: con 1 letra coinciden casi todos; 100 alcanza para un email
export const QUERY_MIN_CHARS = 2;
export const QUERY_MAX_CHARS = 100;
export const QUERY_ERROR = `query debe ser un texto de ${QUERY_MIN_CHARS} a ${QUERY_MAX_CHARS} caracteres`;

// 24 caracteres hexadecimales: mongoose también acepta cualquier texto de 12 caracteres como ObjectId
const OBJECT_ID = /^[0-9a-f]{24}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Igual que POST /api/patients: solo letras (las de isAlpha 'es-ES') y espacios, de 3 a 50 caracteres.
// Si no coincide, el modal se abriría con valores que el endpoint rechaza
const PERSON_NAME = /^[a-záéíñóúü ]+$/i;
export const PERSON_NAME_MIN_CHARS = 3;
export const PERSON_NAME_MAX_CHARS = 50;
export const PERSON_NAME_RULE = `de ${PERSON_NAME_MIN_CHARS} a ${PERSON_NAME_MAX_CHARS} letras (puede tener espacios)`;

/**
 * Texto de búsqueda
 * @param {unknown} value Argumento del modelo, sin validar
 * @returns {string|null} Texto con trim, o null si no es texto o queda fuera de rango
 */
export const readQuery = (value) => {
    const query = typeof value === 'string' ? value.trim() : '';
    return query.length >= QUERY_MIN_CHARS && query.length <= QUERY_MAX_CHARS ? query : null;
};

/**
 * Id de un documento de Mongo
 * @param {unknown} value Argumento del modelo, sin validar
 * @returns {boolean}
 */
export const isValidId = (value) => typeof value === 'string' && OBJECT_ID.test(value);

/**
 * Fecha YYYY-MM-DD que existe: el formato solo deja pasar 2026-02-30 (Date lo corre al 2 de marzo) y 2026-13-01 (Date inválida)
 * @param {unknown} value Argumento del modelo, sin validar
 * @returns {boolean}
 */
export const isValidDate = (value) => {
    if (typeof value !== 'string' || !DATE.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};

// Hora de 00:00 a 23:59, siempre con dos dígitos
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Hora de inicio de un turno
 * @param {unknown} value Argumento del modelo, sin validar
 * @returns {number|null} Minuto del día, el formato de los slots (10:30 → 630); null si no es una hora HH:MM
 */
export const readStartMinutes = (value) => {
    if (typeof value !== 'string' || !TIME.test(value)) return null;
    const parts = value.split(':');
    return Number(parts[0]) * 60 + Number(parts[1]);
};

/**
 * Nombre o apellido de una persona
 * @param {unknown} value Argumento del modelo, sin validar
 * @returns {string|null} Texto con trim, o null si no es texto, tiene otros caracteres o queda fuera de rango
 */
export const readPersonName = (value) => {
    const text = typeof value === 'string' ? value.trim() : '';
    const validLength = text.length >= PERSON_NAME_MIN_CHARS && text.length <= PERSON_NAME_MAX_CHARS;
    return validLength && PERSON_NAME.test(text) ? text : null;
};
