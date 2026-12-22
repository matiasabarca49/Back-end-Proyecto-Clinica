import { jest } from '@jest/globals';
import { closeRedisQueue, redisQueueConnection, redisWorkerConnection } from '../../../src/config/redisQueue.config.js';

// Al apagar, quit() espera la respuesta de Redis: con Redis colgado no vuelve nunca, y el proceso
// (o el afterAll de Jest) quedaba esperando con las dos conexiones abiertas

describe('closeRedisQueue', () => {
  const waitUntilClosed = async (connection) => {
    if (connection.status !== 'end') await new Promise(resolve => connection.once('end', resolve));
  };

  it('con Redis colgado termina igual y cierra las dos conexiones', async () => {
    // El worker conecta recién cuando BullMQ crea el Worker (lazyConnect)
    await redisWorkerConnection.connect();
    if (redisQueueConnection.status !== 'ready') await new Promise(resolve => redisQueueConnection.once('ready', resolve));

    // Redis colgado: la conexión está abierta pero quit() no recibe respuesta
    jest.spyOn(redisQueueConnection, 'quit').mockReturnValue(new Promise(() => {}));

    await closeRedisQueue();

    await waitUntilClosed(redisQueueConnection);
    await waitUntilClosed(redisWorkerConnection);
    expect(redisQueueConnection.status).toBe('end');
    expect(redisWorkerConnection.status).toBe('end');
  });
});
