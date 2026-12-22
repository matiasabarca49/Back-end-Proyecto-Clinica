import { getRedisClient, waitForRedis } from "../../config/redis.config.js";

export default class CacheService {
    
    async set(key, value, ttlSeconds) {
        const redisInstance = await getRedisClient()
        // node-redis 5 toma las opciones como objeto: con 'EX', ttl sueltos la key quedaba sin vencimiento
        await waitForRedis(redisInstance.set(key, JSON.stringify(value), { EX: ttlSeconds }));
    }

    async get(key) {
        const redisInstance = await getRedisClient()
        // Con Redis colgado falla a los 500 ms: quien llama lo trata como cache vacío
        const data = await waitForRedis(redisInstance.get(key));
        if (!data) {
            return null;
        }

    return JSON.parse(data);
    }


    async del(key) {
        const redisInstance = await getRedisClient()
        await waitForRedis(redisInstance.del(key));
    }

}