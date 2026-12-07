import {AppError, ForbiddenError, InvalidCredentialsError, NotFoundError, ValidationError} from "../../core/exceptions/index.js";
import { generateTokens } from "../../core/services/jwt.service.js";
import { UsersService, UserDTO } from "../user/index.js";
import RedisRepository from "../../core/repositories/implementations/redis.repository.js";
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
    }

    async login(credentials) {

        const user = await this.usersService.findByEmailWithPassword(credentials.email);

        // Si el email no existe se compara igual, contra un hash ficticio, para que el tiempo no lo revele
        const isPasswordValid = await isValidPassword(user?.password ?? DUMMY_PASSWORD_HASH, credentials.password);
        if (!user || !isPasswordValid) throw new InvalidCredentialsError('credenciales incorrectas');

        // Después de la contraseña: a quien no la conoce no se le revela que la cuenta fue dada de baja
        if (!user.active) throw new ForbiddenError('El usuario fue dado de baja');

        //Obtenemos los tokens. accessToken y refreshToken
        const tokens = generateTokens(user);
        const { _id, email, rol, name, lastName } = user;

        // Guardar el refresh token en Redis con una expiración de 7 días
        await this.sessionRepository.saveRefreshToken(_id.toString(), tokens.refreshToken, 7 * 24 * 60 * 60);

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

        // Enviar email con el código usando helper
        const sent = await send2FACode(
            user.email,
            user.name,
            code
        );

        if (!sent) {
            await this.sessionRepository.deleteTwoFactorCode(key);
            throw new AppError('No se pudo enviar el código de verificación', 500);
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
        
        // Generar token JWT
        const tokens = generateTokens(user);
        const { id, email, name, lastName, rol } = user;

        // Guardar el refresh token en Redis con una expiración de 7 días
        await this.sessionRepository.saveRefreshToken(id.toString(), tokens.refreshToken, 7 * 24 * 60 * 60);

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
   
        const tokens = generateTokens(user);

        const {id, email, rol} = user

        // Guardar el refresh token en Redis con una expiración de 7 días
        await this.sessionRepository.saveRefreshToken(id.toString(), tokens.refreshToken, 7 * 24 * 60 * 60);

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

    async logout(userId, refreshToken) {
        //Eliminar la sesión del usuario en Redis
        const deleted = await this.sessionRepository.delete(userId);
        if (!deleted) {
            throw new AppError('No se pudo eliminar la sesión o no existía', 500);
        }

        //Eliminar el refresh token del usuario en Redis
        const isDeleted = await this.sessionRepository.deleteRefreshToken(refreshToken);
        
        if(!isDeleted) throw new AppError("No se pudo eliminar el token de refresco", 500)

        //registrar inicio de session
        logger.info(`usuario desconectado | user: ${userId}`)

        return deleted;
    }

    async changePassword(currentPassword, newPassword, userSession){
        //Verificar que la password actual sea correcta
        const user = await this.usersService.findByIdWithPassword(userSession.id)
        const checkPassoword = await isValidPassword(user.password, currentPassword)
        if(!checkPassoword) throw new InvalidCredentialsError("Las contraseña actual, no es correcta")
        //verificar que la password nueva no sea igual a la anterior
        if(currentPassword === newPassword ) throw new InvalidCredentialsError("La contraseña debe ser distinta a la anterior")
        
        const { hashPassword, arrayPassword } = await this.#hashNewPassword(user, newPassword)

        const userUpdated = await this.usersService.updatePassword(userSession.id, hashPassword, arrayPassword)
        if (!userUpdated) throw new NotFoundError("Usuario", userSession.id);

        // DTO de respuesta: no exponer el hash de la contraseña ni el historial
        return UserDTO.toResponse(userUpdated)
    }

    async forgotPassword(email) {
        // Si no existe o fue dado de baja no se envía nada: la respuesta es la misma para no revelar qué emails existen
        const user = await this.usersService.findByEmailWithPassword(email.toLowerCase())
        if (!user || !user.active) return

        const token = jwt.sign({ id: user._id }, RESET_SECRET, { expiresIn: RESET_EXPIRES })

        // Se encola en vez de esperar al SMTP: si la respuesta tardara solo cuando el email existe, el tiempo lo delataría
        try {
            await sendPasswordResetEmail(user.email, user.name, token, RESET_EXPIRES)
        } catch (error) {
            // No se informa al usuario para no revelar que el email existe
            logger.error({ message: "No se pudo encolar el email de recuperación", user: user._id.toString(), error: error.message })
        }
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

        sendPasswordUpdatedEmail(user.email, user.name)
            .catch(err => logger.error({
                message: "Email de confirmación de cambio de contraseña falló",
                error: err.message || err,
                stack: err.stack
            }))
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

    async refreshSession(userId, refreshToken) {
        //Validar usuario
        const user = await this.usersService.findByIdWithPassword(userId);

        if (!user) throw new NotFoundError("Usuario", userId);
        // Antes de tocar los tokens: un dado de baja no renueva la sesión
        if (!user.active) throw new ForbiddenError('El usuario fue dado de baja');

        //Eliminar la token de refresco anterior en Redis
        const isDeleted = await this.sessionRepository.deleteRefreshToken(refreshToken);

        if(!isDeleted) throw new AppError("No se pudo eliminar el token de refresco anterior", 500)

        //Generar nuevos tokens
        const tokens = generateTokens(user);

        //Guardar el nuevo refresh token en Redis con una expiración de 7 días
        await this.sessionRepository.saveRefreshToken(userId, tokens.refreshToken, 7 * 24 * 60 * 60);

        // Actualizar la expiración de la sesión en Redis
        const isExpirationReset = await this.sessionRepository.resetExpiration(userId, 7 * 24 * 60 * 60);

        if(!isExpirationReset) throw new AppError("No se pudo actualizar la expiración de la sesión", 500)

        const { _id, email, rol } = user;
        return { ...tokens, id: _id, email, rol };
    }

}

export default AuthService;
