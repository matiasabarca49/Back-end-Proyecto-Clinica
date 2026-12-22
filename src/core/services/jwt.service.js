import { getRedisClient, waitForRedis } from "../../config/redis.config.js";
import jwt from 'jsonwebtoken';
import logger from "../logger/logger.js";
import { UsersService } from "../../modules/user/index.js";

const secretKey = process.env.SECRET_SESSIONS

/**
 * Generar token de acceso y refresh token
 * 
 * @param {Objeto} user Credenciales del usuario
 * @param {String} jti Id del refresh token, el mismo que se registra en MongoDB
 * @returns {Object} Con token de acceso y de refresco
 */
export const generateTokens = (user, jti) => {
    const { email, rol } = user

    const accessToken = jwt.sign(
        { id: user._id || user.id, email, rol, type: 'access' },
        secretKey,
        { expiresIn: '30m' }
    );

    // sub: id del usuario. jti: id del token, con el que se valida y se revoca en MongoDB
    const refreshToken = jwt.sign(
        { type: 'refresh' },
        secretKey,
        { expiresIn: '7d', subject: String(user._id || user.id), jwtid: jti }
    );

    return { accessToken, refreshToken };
};

// Firma válida de un access token, aunque haya vencido hace menos de 7 días (lo que dura el refresh):
// mientras el front pueda refrescar, tiene que llegar a io.use y recibir TOKEN_EXPIRED. No consulta Redis
export function isSignedAccessToken(accessToken) {
    try {
        return jwt.verify(accessToken, secretKey, { clockTolerance: 7 * 24 * 60 * 60 }).type === 'access';
    } catch {
        return false;
    }
}

/**
 * Verificar token de acceso: firma, vencimiento, que sea de acceso y que la sesión siga abierta
 * 
 * @param {String}  accessToken Token de acceso
 * @returns {Object | null}  Usuario del token, o null si el token no es válido o la sesión no está abierta
 */
export async function verifyAccessToken(accessToken) {
    let credentials;
    try {
        credentials = jwt.verify(accessToken, secretKey);
    } catch {
        return null;
    }
    // El refresh token se firma con la misma clave: sin esto serviría como access token
    if (credentials.type !== 'access') return null;

    const isActive = await hasActiveSession(credentials.id);
    if (!isActive) return null;

    return {
        id: credentials.id,
        email: credentials.email,
        rol: credentials.rol
    };
}

/**
 * Indica si la sesión del usuario sigue abierta.
 * Manda Redis: con la clave la sesión está abierta; sin la clave el usuario salió.
 * Solo si Redis falla (caído o sin responder) se consulta MongoDB, que dice si el usuario sigue activo.
 * No escribe en Redis: si volviera a crear la sesión, cuando Redis vuelve reviviría la de un usuario que salió
 *
 * @param {String} userId Id del usuario (el id del token)
 * @returns {Promise<Boolean>}
 */
async function hasActiveSession(userId) {
    try {
        const redisClient = await getRedisClient();
        // Con Redis colgado, la request no espera más de 500 ms antes de pasar a MongoDB
        const session = await waitForRedis(redisClient.get(`session:${userId}`));
        return session !== null;
    } catch (error) {
        logger.warn({ message: "Redis no respondió al verificar la sesión: se consulta MongoDB", error: error.message });
    }

    try {
        // Se crea acá y no al cargar el módulo: user/index.js importa routers que importan este archivo
        const usersService = new UsersService();
        return await usersService.isActive(userId);
    } catch (error) {
        logger.error({ message: "No se pudo verificar la sesión en MongoDB", error: error.message });
        return false;
    }
}

/**
 * Verificar el refresh token: firma, vencimiento y que sea de refresco.
 * Solo el JWT: si sigue vigente lo decide MongoDB, en AuthService.refreshSession
 *
 * @param {String} refreshToken Token de refresco
 * @returns {Object | null} id del usuario y jti del token, o null si el token no es válido
 */
export function verifyRefreshToken(refreshToken) {
    try {
        const credentials = jwt.verify(refreshToken, secretKey);
        // Un access token no sirve para renovar la sesión, ni un refresh emitido antes de registrar el jti en MongoDB
        if (credentials.type !== 'refresh' || !credentials.jti) return null;

        return { id: credentials.sub, jti: credentials.jti };
    } catch {
        return null;
    }
}

