import { getRedisClient } from "../../config/redis.config.js";
import jwt from 'jsonwebtoken';

const secretKey = process.env.SECRET_SESSIONS

/**
 * Generar token de acceso y refresh token
 * 
 * @param {Objeto} user Credenciales del usuario
 * @returns {Object} Con token de acceso y de refresco
 */
export const generateTokens = (user) => {
    const { email, rol } = user

    const accessToken = jwt.sign(
        { id: user._id || user.id, email, rol, type: 'access' },
        secretKey,
        { expiresIn: '30m' }
    );

    const refreshToken = jwt.sign(
        { id: user._id || user.id, type: 'refresh' },
        secretKey,
        { expiresIn: '7d' }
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
 * Verificar token de acceso
 * 
 * @param {String}  accessToken Token de acceso
 * @returns {Object | null}  Usuario si el token existe o null en caso de que no
 */
export async function verifyAccessToken(accessToken) {
    try {
        const credentials = jwt.verify(accessToken, secretKey);
        // El refresh token se firma con la misma clave: sin esto serviría como access token
        if (credentials.type !== 'access') return null;

        const redisClient = await getRedisClient();
        const isActive = await redisClient.get(`session:${credentials.id}`);

        if (!isActive) return null;

        return {
            id: credentials.id,
            email: credentials.email,
            rol: credentials.rol
        };
    } catch (error) {
        return null;
    }
}

/**
 * Verificar token de acceso
 * 
 * @param {String}  refreshToken Token de acceso
 * @returns {Object | null}  credenciales si el token existe o null en caso de que no
 */
export async function verifyRefreshToken(refreshToken) {
    try{
        const credentials = jwt.verify(refreshToken, secretKey)
        // Un access token no sirve para renovar la sesión
        if (credentials.type !== 'refresh') return null
             
        //Verificar si el refresh token es valido en redis
        const redisClient = await getRedisClient()
        const isValid = await redisClient.get(`refreshToken:${refreshToken}`);
        
        if(!isValid){
            return null
        }
        
        return {
            id: credentials.id,
        }
            
    }catch(error){
        return null
    }
    
}

