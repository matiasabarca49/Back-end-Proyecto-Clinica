
/* 
    * Archivo: redis.config.js
    * Descripción: Configuración y manejo de la conexión a Redis.
    * 
    * Características:
    * Se implementa un patrón singleton para asegurar que solo haya una instancia del cliente Redis en toda la aplicación.
    * Se manejan eventos de error para detectar problemas de conexión y se implementa una función para cerrar la conexión de manera segura.
*/

import { createClient } from 'redis';
import logger from '../core/logger/logger.js';

// Variable global para almacenar la única instancia del cliente.
let redisClientInstance = null; 
// Conexión en curso: las llamadas simultáneas la esperan en vez de abrir otro cliente
let connecting = null;

/**
 * Función asíncrona que conecta a Redis o devuelve la instancia existente.
 * @returns {Promise<object>} El cliente Redis conectado.
 */
export async function getRedisClient() {
    if (redisClientInstance && redisClientInstance.isOpen) {
        return redisClientInstance;
    }
    connecting ??= connectRedis().finally(() => { connecting = null; });
    return connecting;
}

/**
 * Espera un comando de Redis como máximo 500 ms: si no responde, rechaza como si Redis estuviera caído.
 * Con Redis colgado (conexión abierta pero sin responder) el comando no falla nunca, y el timeout
 * del cliente no sirve: solo cubre la espera para escribir el comando, no la respuesta.
 * El comando sigue pendiente en el cliente hasta que Redis responda o se corte la conexión: solo se deja de esperar
 *
 * @param {Promise} command Comando de Redis en curso
 * @returns {Promise} La respuesta del comando
 */
export async function waitForRedis(command) {
    const timeoutMs = 500;
    let timer;
    const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Redis no respondió en ${timeoutMs} ms`)), timeoutMs);
    });

    try {
        return await Promise.race([command, timeout]);
    } finally {
        clearTimeout(timer);
    }
}

async function connectRedis() {

    // Pasa a true con la primera conexión: desde ahí, si Redis se cae, se reintenta siempre en segundo plano
    let connected = false;

    //Usamos la función importada 'createClient'
    const client = createClient({
        // Con Redis caído los comandos fallan al instante en vez de quedar encolados (la request quedaba colgada)
        disableOfflineQueue: true,
        // Con Redis colgado, los comandos que ya no se esperan (waitForRedis) siguen en la cola hasta que Redis responda:
        // con el tope, la memoria no crece sin límite y los comandos nuevos fallan al instante, como con Redis caído
        commandsQueueMaxLength: 1000,
        socket: {
            host: process.env.HOST_REDIS || '127.0.0.1',
            port: process.env.PORT_REDIS || 6379,
            connectTimeout: 5000,
            // Al arrancar se rinde tras 3 reintentos y connect() falla; una vez conectado, no se rinde nunca
            reconnectStrategy: (retries, cause) => (!connected && retries >= 3) ? cause : Math.min(retries * 100, 2000)
        }
    });

    client.on('error', (err) => {
        logger.error({
            message: "Error en el cliente Redis",
            error: err.message,
            stack: err.stack
        });
    });

    client.on("reconnecting", () => {
        logger.warn("Reconectando Redis...");
    });

    client.on("ready", () => {
        connected = true;
        logger.info("Redis conectado");
    });

    try {
        await client.connect();
        redisClientInstance = client; // Almacena la instancia conectada
        return redisClientInstance;

    } catch (error) {
        logger.error({
            message: "No se puedo conectar a Redis",
            error: error.message,
            stack: error.stack
        });
        // El cliente que falló todavía no es redisClientInstance: closeRedis no lo cerraría.
        // Si se rindió la estrategia de reconexión ya está cerrado, y destroy() lanzaría
        if (client.isOpen) client.destroy();

        // En el arranque, server.js corta el proceso; en runtime, la request falla con error
        throw error;
    }
}

export const closeRedis = async () => {
  if (redisClientInstance) {
    // close() espera los comandos en curso sin mandarle QUIT a Redis: quit() quedaba colgado si Redis estaba caído
    await redisClientInstance.close();
    redisClientInstance = null;
    logger.info("Redis cerrado");
  }
  else{
    logger.error("No se pudo cerrar Redis. Verifica que esté activo.");
  }
};



