import { Queue } from "bullmq";
import { redisQueueConnection } from "../../config/redisQueue.config.js";

export const emailQueue = new Queue("emailQueue", {
  connection: redisQueueConnection,
  // Cada job guarda el HTML del email (códigos 2FA, links de reset, datos de pacientes): no se conserva en Redis.
  // Los fallidos quedan una hora para poder revisarlos
  defaultJobOptions: {
    removeOnComplete: true,
    removeOnFail: { age: 3600 }
  }
});
