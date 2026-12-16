import RedisRepository from '../../core/repositories/implementations/redis.repository.js';
import { requiredEnvVars } from '../../config/env.config.js';
import { AppError, ConflictError } from '../../core/exceptions/index.js';
import { MODEL_CALL_TIMEOUT_MS } from './ai.gateway.js';
import logger from '../../core/logger/logger.js';

const redisRepository = new RedisRepository();

// Tiene que durar más que la pregunta más larga: todas las llamadas al proveedor hasta su timeout,
// más 30 s para las tools, Redis y la red. Se borra sola: si el servidor se cae en el medio, el admin no queda bloqueado
const LOCK_TTL_SECONDS = requiredEnvVars.AI_MAX_MODEL_CALLS * (MODEL_CALL_TIMEOUT_MS / 1000) + 30;

// 30 min sin actividad: cada guardado reinicia el vencimiento
const CONVERSATION_TTL_SECONDS = 30 * 60;

// El entorno va en la clave porque los tests y el servidor de desarrollo usan el mismo Redis local
const lockKey = (userId) => `ai:lock:${requiredEnvVars.NODE_ENV}:${userId}`;
const conversationKey = (userId) => `ai:conv:${requiredEnvVars.NODE_ENV}:${userId}`;

// Redis no responde: el módulo de IA no sigue sin candado ni sin historial
const serviceUnavailable = () => new AppError('El servicio de IA no está disponible, intente más tarde', 503);

/**
 * Poner la marca de "pregunta en curso" del usuario
 * @param {string} userId Id del usuario autenticado
 * Lanza 409 si ya tiene una pregunta en curso y 503 si Redis no responde (no deja pasar)
 */
export const acquireLock = async (userId) => {
    let acquired;
    try {
        acquired = await redisRepository.setIfNotExists(lockKey(userId), '1', LOCK_TTL_SECONDS);
    } catch {
        throw serviceUnavailable();
    }
    if (!acquired) throw new ConflictError('Ya hay una pregunta en curso, espere la respuesta');
};

/**
 * Sacar la marca de "pregunta en curso" del usuario
 * @param {string} userId Id del usuario autenticado
 * Si Redis falla, solo avisa: la marca se borra sola y la respuesta ya obtenida no se pierde
 */
export const releaseLock = async (userId) => {
    try {
        await redisRepository.deleteKey(lockKey(userId));
    } catch (error) {
        logger.warn({ message: 'No se pudo liberar el candado de IA', userId, error: error.message });
    }
};

/**
 * Leer la conversación del usuario
 * @param {string} userId Id del usuario autenticado
 * @returns {Promise<import('./ai.gateway.js').AIMessage[]>} Mensajes guardados (solo user y assistant con texto); [] si no hay o ya venció
 * Lanza 503 si Redis no responde
 */
export const loadConversation = async (userId) => {
    let data;
    try {
        data = await redisRepository.getKey(conversationKey(userId));
    } catch {
        throw serviceUnavailable();
    }
    return data ? JSON.parse(data) : [];
};

/**
 * Guardar la conversación completa del usuario
 * @param {string} userId Id del usuario autenticado
 * @param {import('./ai.gateway.js').AIMessage[]} messages Historial con la última pregunta y la respuesta final (sin pedidos ni resultados de tools)
 * Pisa la clave y reinicia el vencimiento. Lanza 503 si Redis no responde
 */
export const saveConversation = async (userId, messages) => {
    try {
        await redisRepository.setKey(conversationKey(userId), JSON.stringify(messages), CONVERSATION_TTL_SECONDS);
    } catch {
        throw serviceUnavailable();
    }
};

/**
 * Borrar la conversación del usuario (nueva consulta)
 * @param {string} userId Id del usuario autenticado
 * Lanza 503 si Redis no responde
 */
export const deleteConversation = async (userId) => {
    try {
        await redisRepository.deleteKey(conversationKey(userId));
    } catch {
        throw serviceUnavailable();
    }
};
