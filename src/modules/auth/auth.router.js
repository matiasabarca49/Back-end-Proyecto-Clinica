import express from 'express';
import { currentUser, disconnectUser, loginUser,verify2FA,loginUser2fa, changePassword, refreshToken, forgotPassword, resetPassword } from './auth.controller.js';
import { authRefreshToken, authToken} from '../../middlewares/auth.middlewares.js';
import { changePasswordLimit, forgotPasswordAccountLimit, forgotPasswordLimit, loginAccountLimit, loginLimit, refreshTokenLimit, resetPasswordLimit, twoFactorCodeLimit, twoFactorDailyLimit, twoFactorIpLimit } from '../../middlewares/rateLimit.middleware.js';
import { validateChangePassword, validateForgotPassword, validateLogin, validateLogin2fa, validateResetPassword, validateVerify2fa } from './auth.validation.js';

const { Router } = express;
const router = new Router();

/**
 * @route GET /api/session/current
 * @desc Obtener información del usuario autenticado
 * @access Privado (requiere token de acceso)
 * @middleware authToken: Verifica el token de acceso en la cookie y valida la sesión en Redis (si Redis falla, consulta el usuario en MongoDB)
 * @returns {Object} Información del usuario autenticado o mensaje de error si no está autenticado
*/
router.get("/current", authToken, currentUser);

/**
 * @route GET /api/session/disconnect
 * @desc Cerrar sesión del usuario autenticado
 * @access Privado (requiere token de acceso)
 * @middleware authToken: Verifica el token de acceso en la cookie y valida la sesión en Redis (si Redis falla, consulta el usuario en MongoDB)
 * @returns {Object} Mensaje de éxito o error
*/
router.get("/disconnect", authToken, disconnectUser);

/**
 * Inicio de sesión del usuario
 * 
 * @route POST /api/session/login
 * @desc Inicio con usuario y contraseña, genera tokens de acceso y refresco
 * @access Público
 * @Limit loginLimit 30 intentos fallidos cada 15 min por IP; loginAccountLimit 5 por cuenta
 * @returns {Object} Objeto con tokens de acceso y refresco, o mensaje de error si las credenciales son inválidas
*/
router.post("/login", loginLimit, validateLogin, loginAccountLimit, loginUser);

/**
 * @route POST /api/session/login-2fa
 * @desc  Inicio de sesión con código de verificación. Se envia el código al correo del usuario.
 * @access Público
 * @Limit loginLimit 30 intentos fallidos y twoFactorIpLimit 30 pedidos cada 15 min por IP; por cuenta, twoFactorCodeLimit 3 códigos cada 15 min y twoFactorDailyLimit 20 por día
*/
router.post("/login-2fa", loginLimit, twoFactorIpLimit, validateLogin2fa, twoFactorCodeLimit, twoFactorDailyLimit, loginUser2fa);

/**
 * @route POST /api/session/verify-2fa
 * @desc  Segundo paso de verificación, genera tokens de acceso y refresco
 * @Limit loginLimit 30 intentos fallidos cada 15 min por IP
 * @access Público
*/
router.post("/verify-2fa", loginLimit, validateVerify2fa, verify2FA);

/**
 * Regeneración de token de acceso usando el refresh token
 * 
 * @route POST /api/session/refresh-token
 * @desc  Este endpoint permite regenerar un token de acceso válido utilizando un refresh token. El refresh token debe ser enviado en la cookie de la solicitud. Produce rotación de tokens, invalidando el refresh token anterior y generando uno nuevo. Se actualizan las cookies de sesión con los nuevos tokens.
 * @access Público
 * @Limit refreshTokenLimit 100 solicitudes cada 15 min
 * @middleware authRefreshToken: Verifica la firma y el vencimiento del refresh token de la cookie. El service lo valida contra MongoDB (registrado, sin revocar ni vencer), así que funciona aunque Redis esté caído.
*/
router.post("/refresh-token", authRefreshToken, refreshTokenLimit, refreshToken);

/**
 * @route POST /api/session/forgot-password
 * @Limit forgotPasswordLimit 5 solicitudes por hora por IP; forgotPasswordAccountLimit 3 por hora por cuenta
 * @access Público
 * @middleware validateForgotPassword
*/
router.post("/forgot-password", forgotPasswordLimit, validateForgotPassword, forgotPasswordAccountLimit, forgotPassword);

/**
 * @route POST /api/session/reset-password
 * @Limit resetPasswordLimit 5 intentos fallidos por hora
 * @access Público
 * @middleware validateResetPassword
*/
router.post("/reset-password", resetPasswordLimit, validateResetPassword, resetPassword);

/**
 * @route POST /api/session/change-password
 * @desc  Permite al usuario cambiar su contraseña actual con la session activa. Se requiere que el usuario esté autenticado y tenga un token de acceso válido en la cookie. La nueva contraseña se valida y se actualiza en la base de datos.
 * @access Privado (requiere token de acceso)
 * @Limit changePasswordLimit 5 intentos fallidos por hora por usuario
 * @middleware authToken: Verifica el token de acceso en la cookie y valida la sesión en Redis
*/
// Valida antes del limiter: un body mal armado o una contraseña débil (400) no gasta intentos; solo cuenta la actual incorrecta (401)
router.patch("/change-password", authToken, validateChangePassword, changePasswordLimit, changePassword)


export default router;
