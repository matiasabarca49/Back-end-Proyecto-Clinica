import SessionRepository from "../base/session.repository.js";
import { getRedisClient } from "../../../config/redis.config.js";

class RedisRepository extends SessionRepository {

    constructor() {
        super();
    }

    async create(session) {
        // Obtener la instancia del cliente Redis
        const redisClient = await getRedisClient();
        const {userId,  expiration } = session;
        const redisInstance = await redisClient.set(`session:${userId}`, 'true', { EX: expiration });
        return redisInstance;
    }

    async findById(sessionId) {
        const sessionData = await this.redisClient.get(`session:${sessionId}`);
        if (!sessionData) return null;
        const { userId, data } = JSON.parse(sessionData);
        return { sessionId, userId, data };
    }

    async resetExpiration(userId, expiration) {
        const redisClient = await getRedisClient();
        const result = await redisClient.expire(`session:${userId}`, expiration);
        return result === 1; // Devuelve true si la expiración se actualizó correctamente
    }

    async delete(sessionId) {
        const redisClient = await getRedisClient();
        const result = await redisClient.del(`session:${sessionId}`);
        return result > 0;
    }

    async deleteByUserId(userId) {
        const keys = await this.redisClient.keys('session:*');
        let deletedCount = 0;

        for (const key of keys) {
            const sessionData = await this.redisClient.get(key);
            if (sessionData) {
                const session = JSON.parse(sessionData);
                if (session.userId === userId) {
                    await this.redisClient.del(key);
                    deletedCount++;
                }
            }
        }

        return deletedCount;
    }

    async saveRefreshToken(userId, refreshToken, expiration) {
        const redisClient = await getRedisClient();
        const redisInstance = await redisClient.set(`refreshToken:${refreshToken}`, userId, { EX: expiration });
        return redisInstance;
    }

    async deleteRefreshToken(refreshToken){
        const redisClient = await getRedisClient();
        const result = await redisClient.del(`refreshToken:${refreshToken}`);
        return result > 0;
    }

    // Código del login con 2FA: uno por usuario; guardar uno nuevo pisa el anterior y reinicia los intentos
    async saveTwoFactorCode(userId, code, expiration) {
        const redisClient = await getRedisClient();
        await redisClient.multi()
            .hSet(`2fa:${userId}`, { code, attempts: 0 })
            .expire(`2fa:${userId}`, expiration)
            .exec();
    }

    // Suma un intento y lee el código en una sola operación atómica: los intentos en paralelo cuentan todos
    async addTwoFactorAttempt(userId) {
        const redisClient = await getRedisClient();
        const [attempts, code] = await redisClient.multi()
            .hIncrBy(`2fa:${userId}`, 'attempts', 1)
            .hGet(`2fa:${userId}`, 'code')
            .exec();
        return { attempts, code };
    }

    async deleteTwoFactorCode(userId) {
        const redisClient = await getRedisClient();
        const result = await redisClient.del(`2fa:${userId}`);
        return result > 0;
    }

    // Guarda la clave solo si no existe, con vencimiento. Devuelve true si la guardó (atómico entre instancias)
    async setIfNotExists(key, value, ttlSeconds) {
        const redisClient = await getRedisClient();
        const result = await redisClient.set(key, value, {
            condition: 'NX',
            expiration: { type: 'EX', value: ttlSeconds },
        });
        return result === 'OK';
    }

    async deleteKey(key) {
        const redisClient = await getRedisClient();
        await redisClient.del(key);
    }

    // Ejecuta un script Lua: Redis lo corre como un solo comando, sin intercalar otros
    async runScript(script, keys) {
        const redisClient = await getRedisClient();
        return await redisClient.eval(script, { keys: keys });
    }

    // Lee una clave. Devuelve null si no existe o ya venció
    async getKey(key) {
        const redisClient = await getRedisClient();
        return redisClient.get(key);
    }

    // Guarda o pisa una clave con vencimiento: cada guardado reinicia el TTL, no lo suma
    async setKey(key, value, ttlSeconds) {
        const redisClient = await getRedisClient();
        await redisClient.set(key, value, { EX: ttlSeconds });
    }
}

export default RedisRepository;