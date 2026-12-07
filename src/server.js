import './config/env.config.js'
import { setupSocket, closeSocket } from './config/socket.config.js';
import {closeRedis, getRedisClient} from './config/redis.config.js';
import { closeRedisQueue } from './config/redisQueue.config.js';
import MongoManager from './config/mongoDB.config.js';
import { initCronJobs } from './core/jobs/cronScheduler.js';
import { createServer } from 'node:http'
import app from './app.js';
import { healthService } from './modules/health/index.js';
//logger
import logger from "./core/logger/logger.js";
//performance
import { performance } from "node:perf_hooks";


const server = createServer(app)

//Workers
import { emailWorker } from "./core/queues/email.worker.js";

/**
 * Cierra las conexiones abiertas y termina el proceso.
 */
let shuttingDown = false;

// Loguea los cierres que fallaron, sin cortar los demás
const logFailures = (results) => results
    .filter(r => r.status === 'rejected')
    .forEach(r => logger.error({ message: "Error al cerrar una conexión", error: r.reason.message }));

async function shutdown(exitCode) {
    // Una segunda señal (ej: Ctrl+C dos veces) no arranca otro cierre
    if (shuttingDown) return;
    shuttingDown = true;

    // Si el proceso termina solo (sin llegar a los process.exit), sale igual con este código
    process.exitCode = exitCode;
    // Tope: si algún cierre se cuelga, se sale igual (Docker manda SIGKILL a los 10 s)
    setTimeout(() => process.exit(exitCode), 8000).unref();

    // En paralelo y con allSettled: si un cierre falla, los demás se hacen igual
    // 1. Deja de recibir trabajo y termina el que está en curso (requests, sockets, email que se está enviando)
    // El worker se cierra cuando terminó de inicializar: cerrarlo a mitad dejaba un error sin capturar (el proceso se caía)
    logFailures(await Promise.allSettled([closeSocket(), emailWorker.waitUntilReady().then(() => emailWorker.close())]));
    // 2. Recién ahí cierra las bases: las requests en curso las necesitaban
    logFailures(await Promise.allSettled([closeRedis(), closeRedisQueue(), MongoManager.disconnect()]));

    process.exit(exitCode);
}

// SIGTERM: docker stop / deploy. SIGINT: Ctrl+C. Apagado pedido, no un error: código 0
['SIGTERM', 'SIGINT'].forEach(signal => process.on(signal, () => {
    logger.warn(`${signal} recibido: apagando el servidor`);
    shutdown(0);
}));


async function startServer() {
    try {
        //Medir el tiempo en que arranca el servidor
        const start = performance.now();

        // Redis
        await getRedisClient();

        //Socket
        setupSocket(server)

        // Cron
        initCronJobs();

        // Mongo
        await MongoManager.connect();

        // Si llegó una señal mientras arrancaba, no empieza a recibir requests
        if (shuttingDown) return;

        const portSelected = process.env.PORT || 8080;

        server.listen(portSelected, () => {

            const end = performance.now();

            logger.info(`Servidor corriendo en puerto ${portSelected}`);
            console.log('-'.repeat(60));
            logger.info("[STATUS SERVER] Backend Clínica UP");
            console.log('-'.repeat(60))
            logger.info(`Servidor iniciado correctamente ${(end - start).toFixed(2)} ms`);
            console.log('━'.repeat(60));

            // Servicios externos: solo informa, no bloquea el arranque
            healthService.checkExternalServices();
        });


    } catch (error) {
        logger.error({
            message: "Error al iniciar el servidor",
            error: error.message,
            stack: error.stack
        });
        console.log('-'.repeat(50))
        logger.error("[STATUS SERVER] Backend Clínica DOWN");
        console.log('-'.repeat(50));

        await shutdown(1);
    }
}

startServer();

