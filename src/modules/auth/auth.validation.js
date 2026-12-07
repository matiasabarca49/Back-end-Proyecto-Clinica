import { body } from 'express-validator';
import validate from '../../middlewares/validations.middleware.js';

// isString rechaza objetos y arrays: el email se usa como filtro de Mongo y un { $ne: null } traería a cualquier usuario
const emailRule = body('email')
  .exists().withMessage('El email es requerido')
  .notEmpty().withMessage('El email no puede estar vacío')
  .isString().withMessage('El email debe ser un texto')
  .trim()
  .toLowerCase() // los emails se guardan en minúsculas (UserDTO)
  .isEmail().withMessage('El email no es válido');

export const validateLogin = [
  emailRule,

  body('password')
    .exists().withMessage('La contraseña es requerida')
    .notEmpty().withMessage('La contraseña no puede estar vacía')
    .isString().withMessage('La contraseña debe ser un texto'),

  validate
];

export const validateLogin2fa = [
  emailRule,

  validate
];

export const validateVerify2fa = [
  body('userId')
    .exists().withMessage('El usuario es requerido')
    .isString().withMessage('El usuario debe ser un texto')
    .bail()
    .isMongoId().withMessage('El usuario no es válido'),

  body('code')
    .exists().withMessage('El código es requerido')
    .isString().withMessage('El código debe ser un texto')
    .bail()
    .matches(/^\d{6}$/).withMessage('El código debe tener 6 dígitos'),

  validate
];

export const validateForgotPassword = [
  emailRule,

  validate
];

export const validateResetPassword = [
  body('token')
    .exists().withMessage('El token es requerido')
    .notEmpty().withMessage('El token no puede estar vacío')
    .isString().withMessage('El token debe ser un texto'),

  body('password')
    .exists().withMessage('La contraseña es requerida')
    .notEmpty().withMessage('La contraseña no puede estar vacía')
    .isString().withMessage('La contraseña debe ser un texto')
    .bail()
    // Misma regla que al crear el usuario: 8 caracteres o más, mayúscula, minúscula, número y símbolo
    .isStrongPassword().withMessage('La contraseña debe tener al menos 8 caracteres, una mayúscula, una minúscula, un número y un símbolo'),

  validate
];

// Sin esto, un valor que no es texto llegaba a bcrypt, que lanza: 500 en vez de 400
export const validateChangePassword = [
  body('currentPassword')
    .exists().withMessage('La contraseña actual es requerida')
    .notEmpty().withMessage('La contraseña actual no puede estar vacía')
    .isString().withMessage('La contraseña actual debe ser un texto'),

  body('newPassword')
    .exists().withMessage('La contraseña nueva es requerida')
    .notEmpty().withMessage('La contraseña nueva no puede estar vacía')
    .isString().withMessage('La contraseña nueva debe ser un texto')
    .bail()
    // Misma regla que al crear el usuario: 8 caracteres o más, mayúscula, minúscula, número y símbolo
    .isStrongPassword().withMessage('La contraseña debe tener al menos 8 caracteres, una mayúscula, una minúscula, un número y un símbolo'),

  validate
];
