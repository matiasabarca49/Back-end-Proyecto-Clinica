/* 
=======================
IOREDIS (para la cola de tareas) se maneja en un archivo separado 'redisQueue.config.js' para mantener la separación de responsabilidades y evitar conflictos con el cliente Redis principal utilizado para caché y sesiones.
=======================
*/
import Redis from "ioredis";
import logger from "../core/logger/logger.js";
import { waitForRedis } from "./redis.config.js";

// Worker: BullMQ exige maxRetriesPerRequest: null (sus comandos bloqueantes esperan a Redis indefinidamente).
// lazyConnect: conecta recién al crear el Worker; los procesos y tests que solo importan la cola no la abren
export const redisWorkerConnection = new Redis({
  host: process.env.HOST_REDIS || "127.0.0.1",
  port: process.env.PORT_REDIS || 6379,
  maxRetriesPerRequest: null,
  lazyConnect: true
});

// Cola: con Redis caído, add() falla al instante en vez de dejar la request colgada (igual que disableOfflineQueue en redis.config.js)
export const redisQueueConnection = new Redis({
  host: process.env.HOST_REDIS || "127.0.0.1",
  port: process.env.PORT_REDIS || 6379,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1
});

// Sin listener, ioredis imprime cada error de conexión como "Unhandled error event" con el stack, fuera del logger
redisWorkerConnection.on("error", (error) => {
  logger.error({ message: "Error en la conexión Redis del worker de colas", error: error.message });
});
redisQueueConnection.on("error", (error) => {
  logger.error({ message: "Error en la conexión Redis de la cola", error: error.message });
});

// Cierra las conexiones de colas. Sin esto el proceso queda vivo (ej: Jest no termina al correr un solo archivo)
export const closeRedisQueue = async () => {
  // En paralelo: si una no responde, la otra se cierra igual
  await Promise.all([redisQueueConnection, redisWorkerConnection].map(async (connection) => {
    if (connection.status === "end") return;
    if (connection.status !== "ready") return connection.disconnect();
    // quit() espera la respuesta de Redis: con Redis colgado no vuelve nunca, así que se corta la conexión
    try {
      await waitForRedis(connection.quit());
    } catch {
      connection.disconnect();
    }
  }));
  logger.info("Redis de colas cerrado");
};
