import {AppError, ForbiddenError, InvalidCredentialsError, NotFoundError, ServiceUnavailableError, UnauthorizedError, ValidationError} from "../../core/exceptions/index.js";
import { generateTokens, verifyRefreshToken } from "../../core/services/jwt.service.js";
import { UsersService, UserDTO } from "../user/index.js";
import RedisRepository from "../../core/repositories/implementations/redis.repository.js";
import MongoRepository from "../../core/repositories/implementations/mongo.repository.js";
import { RefreshToken } from "./auth.model.js";
import { waitForRedis } from "../../config/redis.config.js";
import { withTransaction } from "../../config/mongoDB.config.js";
import { send2FACode, sendLoginSuccessNotification, sendPasswordResetEmail, sendPasswordUpdatedEmail } from "../../utils/email.helpers.js";
import { createhash, isValidPassword} from "../../utils/utils.js";
import logger from "../../core/logger/logger.js";
import { requiredEnvVars } from "../../config/env.config.js";
import jwt from "jsonwebtoken";
import { randomInt, randomUUID } from "crypto";

const { RESET_SECRET, RESET_EXPIRES } = requiredEnvVars;

const TWO_FACTOR_EXPIRATION = 5 * 60; // segundos
const TWO_FACTOR_MAX_ATTEMPTS = 3;

// Hash con el mismo costo que las contraseñas reales: el login compara contra él cuando el email no existe
const DUMMY_PASSWORD_HASH = createhash(randomUUID());

class AuthService {

    constructor() {
        this.usersService = new UsersService();
        this.sessionRepository = new RedisRepository();
        this.refreshTokenRepository = new MongoRepository(RefreshToken);
    }

    async login(credentials) {

        const user = await this.usersService.findByEmailWithPassword(credentials.email);

        // Si el email no existe se compara igual, contra un hash ficticio, para que el tiempo no lo revele
        const isPasswordValid = await isValidPassword(user?.password ?? DUMMY_PASSWORD_HASH, credentials.password);
        if (!user || !isPasswordValid) throw new InvalidCredentialsError('credenciales incorrectas');

        // Después de la contraseña: a quien no la conoce no se le revela que la cuenta fue dada de baja
        if (!user.active) throw new ForbiddenError('El usuario fue dado de baja');

        // Registra el refresh token en MongoDB y firma los tokens con su jti: si el registro falla, el login falla
        const tokens = await this.#issueTokens(user);
        const { _id, email, rol, name, lastName } = user;

        //Guardar usuario en redis que expira en 7 dias
        await this.sessionRepository.create({
            userId: _id.toString(),
            expiration: 7 * 24 * 60 * 60 // 7 días en segundos
        });
        
        // Actualizar la fecha de última conexión sin modificar timestamps
        await this.usersService.updateLastLogin(_id);

        //registrar inicio de session
        logger.info(`Inicio local exitoso | user: ${_id}`)

        return { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, user: { id: _id, email, rol, name, lastName}};
    }

    async login2factor(email) {
        const user = await this.usersService.findByEmailWithPassword(email);
        if (!user) throw new InvalidCredentialsError('credenciales incorrectas');

        // Antes de generar y enviar el código
        if (!user.active) throw new ForbiddenError('El usuario fue dado de baja');

        //
        /* const isPasswordValid = isValidPassword(user.password, credentials.password);
        if (!isPasswordValid) throw new Error('Credenciales incorrectas'); */

        // Código de 6 dígitos con un generador criptográfico; se guarda en Redis para que lo vean todas las instancias
        const code = String(randomInt(100000, 1000000));
        const key = user._id.toString();

        await this.sessionRepository.saveTwoFactorCode(key, code, TWO_FACTOR_EXPIRATION);

        // El código solo viaja en el email: si no se puede encolar, el usuario no tiene cómo usarlo
        try {
            await send2FACode(user.email, user.name, code);
        } catch (error) {
            // Se borra para no dejar un código que nadie recibió. Si Redis tampoco responde, vence solo
            try {
                await waitForRedis(this.sessionRepository.deleteTwoFactorCode(key));
            } catch (deleteError) {
                logger.warn({ message: "No se pudo borrar el código 2FA que no se envió", user: key, error: deleteError.message });
            }
            throw new ServiceUnavailableError('No se pudo enviar el código de verificación', { cause: error });
        }

        return { success: true, message: "Código de verificación enviado correctamente", key: key };
    }

    async verify2factor(userId, code) {

        // Primero se suma el intento y después se compara: si llegan varios a la vez, cuentan todos
        const pending = await this.sessionRepository.addTwoFactorAttempt(userId);

        if (!pending.code) {
            // No se pidió o venció: el intento creó la clave sin código ni vencimiento, se borra
            await this.sessionRepository.deleteTwoFactorCode(userId);
            throw new AppError('No hay un código pendiente para este usuario o ha expirado', 498);
        }

        // Al tercer intento fallido el código se invalida (también si llegaron más en paralelo)
        const isCorrect = pending.code === code;
        if (pending.attempts > TWO_FACTOR_MAX_ATTEMPTS || (!isCorrect && pending.attempts === TWO_FACTOR_MAX_ATTEMPTS)) {
            await this.sessionRepository.deleteTwoFactorCode(userId);
            throw new AppError('Demasiados intentos. Solicitá un nuevo código', 498);
        }

        if (!isCorrect) throw new AppError('Código de verificación incorrecto', 498);

        // Un solo uso: si dos requests llegan con el código correcto, entra solo la que logra borrarlo
        const consumed = await this.sessionRepository.deleteTwoFactorCode(userId);
        if (!consumed) throw new AppError('No hay un código pendiente para este usuario o ha expirado', 498);

        //Buscar usuario
        const user = await this.usersService.findByIdWithPassword(userId);
        if (!user) throw new NotFoundError("Usuario", userId);
        // Lo pueden haber dado de baja después de pedir el código
        if (!user.active) throw new ForbiddenError('El usuario fue dado de baja');
        
        // Registra el refresh token en MongoDB y firma los tokens con su jti: si el registro falla, el login falla
        const tokens = await this.#issueTokens(user);
        const { id, email, name, lastName, rol } = user;

        //Guardar usuario en redis que expira en 1h
        await this.sessionRepository.create({
            userId: id.toString(),
            expiration: 7 * 24 * 60 * 60 // 7 días en segundos
        });

        // Actualizar la fecha de última conexión sin modificar timestamps
        await this.usersService.updateLastLogin(id);

        sendLoginSuccessNotification(user.email, user.name)
              .catch(err => logger.error({
                    message: "Aviso de login exitoso falló",
                    error: err.message || err,
                    stack: err.stack
                })
        );

        //registrar inicio de session
        logger.info(`Inicio con código exitoso | user: ${id}`)

        return { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, user: {id, email, name, lastName, rol }};

    }

    async loginGoogle(user) {
        // user viene de findUserByEmail (passport), que incluye active: no hace falta otra consulta
        if (!user.active) throw new ForbiddenError('El usuario fue dado de baja');
        //Formatear para cambiar el ID por _ID
   
        // Registra el refresh token en MongoDB y firma los tokens con su jti: si el registro falla, el login falla
        const tokens = await this.#issueTokens(user);

        const {id, email, rol} = user

        //Guardar usuario en redis que expira en 7 dias
        await this.sessionRepository.create({
            userId: id.toString(),
            expiration: 7 * 24 * 60 * 60 // 7 días en segundos
        });

        // Actualizar la fecha de última conexión sin modificar timestamps
        await this.usersService.updateLastLogin(id);

        //registrar inicio de session
        logger.info(`Inicio con google exitoso | user: ${id}`)

        return { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, id, email, rol };
    }

    /**
     * Cierra la sesión del dispositivo: revoca su refresh token en MongoDB y borra la sesión en Redis
     *
     * @param {String} userId Id del usuario (del access token)
     * @param {String} refreshToken Refresh token de la cookie. Si falta o no es válido, solo se cierra la sesión en Redis
     * @returns {Boolean} true
     */
    async logout(userId, refreshToken) {
        // Primero MongoDB: con el token revocado ya no se renueva la sesión, aunque después falle Redis.
        // Sin un refresh token válido no hay nada que revocar (ej: la cookie ya venció)
        const credentials = verifyRefreshToken(refreshToken);
        if (credentials) {
            await this.refreshTokenRepository.updateByFilter(
                { jti: credentials.jti, userId, revokedAt: null },
                { revokedAt: new Date() }
            );
        }

        // Cierra la sesión en Redis: su próxima request recibe 401. Si Redis falla, el refresh ya quedó revocado
        try {
            await this.sessionRepository.delete(userId);
        } catch (error) {
            logger.warn({ message: "No se pudo cerrar en Redis la sesión del logout", error: error.message });
        }

        //registrar inicio de session
        logger.info(`usuario desconectado | user: ${userId}`)

        return true;
    }

    /**
     * Revoca todos los refresh tokens vigentes del usuario (ej: al darlo de baja): ya no renueva la sesión en ningún dispositivo
     *
     * @param {String} userId Id del usuario
     * @param {Object} options Dentro de una transacción, { session }
     */
    async revokeAllByUser(userId, options = {}) {
        await this.refreshTokenRepository.updateManyByFilter(
            { userId, revokedAt: null },
            { revokedAt: new Date() },
            options
        );
    }

    async changePassword(currentPassword, newPassword, userSession, refreshToken){
        //Verificar que la password actual sea correcta
        const user = await this.usersService.findByIdWithPassword(userSession.id)
        const checkPassoword = await isValidPassword(user.password, currentPassword)
        if(!checkPassoword) throw new InvalidCredentialsError("Las contraseña actual, no es correcta")
        //verificar que la password nueva no sea igual a la anterior
        if(currentPassword === newPassword ) throw new InvalidCredentialsError("La contraseña debe ser distinta a la anterior")
        
        const { hashPassword, arrayPassword } = await this.#hashNewPassword(user, newPassword)

        const userUpdated = await this.usersService.updatePassword(userSession.id, hashPassword, arrayPassword)
        if (!userUpdated) throw new NotFoundError("Usuario", userSession.id);

        // Cierra las sesiones de los demás dispositivos: revoca sus refresh tokens y deja el de este.
        // No borra session:<id>, que es una por usuario: este dispositivo sigue adentro, y los demás
        // quedan afuera cuando vence su access token (30 min como máximo).
        // Sin un refresh token válido en la cookie se revocan todos, también el de este dispositivo
        const filter = { userId: userSession.id, revokedAt: null };
        const credentials = verifyRefreshToken(refreshToken);
        if (credentials) filter.jti = { $ne: credentials.jti };
        await this.refreshTokenRepository.updateManyByFilter(filter, { revokedAt: new Date() });

        // DTO de respuesta: no exponer el hash de la contraseña ni el historial
        return UserDTO.toResponse(userUpdated)
    }

    async forgotPassword(email) {
        // Si no existe o fue dado de baja no se envía nada: la respuesta es la misma para no revelar qué emails existen
        const user = await this.usersService.findByEmailWithPassword(email.toLowerCase())
        if (!user || !user.active) return

        const token = jwt.sign({ id: user._id }, RESET_SECRET, { expiresIn: RESET_EXPIRES })

        // Si la respuesta tardara solo cuando el email existe, el tiempo lo delataría: se encola sin esperar
        // al SMTP (lo envía el worker) ni a Redis (con Redis colgado, encolar tarda hasta el timeout)
        sendPasswordResetEmail(user.email, user.name, token, RESET_EXPIRES)
            // No se informa al usuario para no revelar que el email existe
            .catch(error => logger.error({ message: "No se pudo encolar el email de recuperación", user: user._id.toString(), error: error.message }))
    }

    async resetPassword(token, password) {
        let payload
        try {
            payload = jwt.verify(token, RESET_SECRET)
        } catch {
            throw new ValidationError("Token inválido o expirado")
        }
        // El id se usa en la consulta: si no es un string podría ser un operador de Mongo
        if (typeof payload.id !== "string") throw new ValidationError("Token inválido o expirado")

        // Inexistente o dado de baja responden igual que un token inválido: sin el id ni el motivo
        const user = await this.usersService.findByIdWithPassword(payload.id)
        if (!user || !user.active) throw new ValidationError("Token inválido o expirado")

        const { hashPassword, arrayPassword } = await this.#hashNewPassword(user, password)

        const userUpdated = await this.usersService.updatePassword(user._id, hashPassword, arrayPassword)
        if (!userUpdated) throw new ValidationError("Token inválido o expirado")

        // Si alguien tenía un refresh token suyo, deja de renovar la sesión: hay que entrar con la contraseña nueva
        await this.revokeAllByUser(user._id)
        // Su próxima request recibe 401. Si Redis falla, el refresh ya quedó revocado: el access vence en 30 min
        try {
            await waitForRedis(this.sessionRepository.delete(user._id))
        } catch (error) {
            logger.warn({ message: "No se pudo cerrar en Redis la sesión al resetear la contraseña", error: error.message })
        }

        sendPasswordUpdatedEmail(user.email, user.name)
            .catch(err => logger.error({
                message: "Email de confirmación de cambio de contraseña falló",
                error: err.message || err,
                stack: err.stack
            }))
    }

    // Firma los tokens y registra el refresh token en MongoDB, la fuente de verdad del refresh.
    // Si el registro falla, no se devuelve ningún token
    async #issueTokens(user, options = {}) {
        const jti = randomUUID();
        const tokens = generateTokens(user, jti);
        await this.refreshTokenRepository.create({
            jti,
            userId: user._id || user.id,
            // El exp del propio refresh JWT: el registro vence junto con el token, sin repetir la duración
            expiresAt: new Date(jwt.decode(tokens.refreshToken).exp * 1000),
        }, options);
        return tokens;
    }

    // Rechaza una contraseña ya usada y devuelve su hash junto con el historial actualizado (guarda las últimas 5)
    async #hashNewPassword(user, newPassword) {
        // isValidPassword es asíncrono: some() no espera promesas, así que se comparan todas y después se mira el resultado
        const matches = await Promise.all(user.passwordHistory.map(oldPassword => isValidPassword(oldPassword, newPassword)));
        const isReused = matches.some(Boolean);
        if(isReused) throw new ValidationError("La contraseña ya se usó antes")

        let arrayPassword = user.passwordHistory
        if(arrayPassword.length >= 5){
            arrayPassword = arrayPassword.slice(1)
        }
        const hashPassword = createhash(newPassword)
        arrayPassword.push(hashPassword)

        return { hashPassword, arrayPassword }
    }

    /**
     * Renueva la sesión con un refresh token: lo valida contra MongoDB, lo revoca y emite un par nuevo (rotación)
     *
     * @param {String} userId Id del usuario (sub del refresh token)
     * @param {String} jti Id del refresh token (jti), con el que está registrado en MongoDB
     * @returns {Object} accessToken, refreshToken, id, email y rol
     * @throws {UnauthorizedError} Usuario inexistente o dado de baja, o token revocado, vencido o sin registro
     */
    async refreshSession(userId, jti) {
        // Mismo mensaje para cualquier rechazo, igual al del middleware del refresh: no se revela el motivo
        const rejectionMessage = 'Inactive or expired session';

        // Antes de tocar los tokens: un dado de baja no renueva la sesión. findById trata igual al inexistente
        // y al dado de baja, y no trae el hash de la contraseña
        let user;
        try {
            user = await this.usersService.findById(userId);
        } catch (error) {
            if (error instanceof NotFoundError) throw new UnauthorizedError(rejectionMessage);
            throw error;
        }

        // Revocar el usado y registrar el nuevo van juntos: si falla el registro, el token usado sigue vigente
        const tokens = await withTransaction(async (session) => {
            // Manda MongoDB, aunque Redis tenga la sesión: el token tiene que estar registrado, sin revocar ni vencer.
            // Valida y revoca en una sola operación: si llegan dos refresh con el mismo token, solo uno pasa
            const now = new Date();
            const revoked = await this.refreshTokenRepository.updateByFilter(
                { jti, userId, revokedAt: null, expiresAt: { $gt: now } },
                { revokedAt: now },
                { session }
            );
            if (!revoked) throw new UnauthorizedError(rejectionMessage);

            return await this.#issueTokens(user, { session });
        });

        // Recién validado contra MongoDB, volver a crear la sesión en Redis no revive una revocada: así un Redis
        // vacío se recupera con un refresh. Best effort: con Redis caído o colgado el refresh responde igual
        try {
            await waitForRedis(this.sessionRepository.create({ userId, expiration: 7 * 24 * 60 * 60 }));
        } catch (error) {
            logger.warn({ message: "No se pudo crear en Redis la sesión del refresh", error: error.message });
        }

        return { ...tokens, id: user.id, email: user.email, rol: user.rol };
    }

}

export default AuthService;
