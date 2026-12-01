import { clearRateLimits, connectDB, disconnectDB } from "./helpers.tests.js";
import { closeRedis } from "../src/config/redis.config.js";
import { closeRedisQueue } from "../src/config/redisQueue.config.js";

beforeAll(async () => {
  await connectDB();
});

// Los tests corren en serie (--runInBand): así ningún archivo borra los contadores que otro está usando
beforeEach(async () => {
  await clearRateLimits();
});

afterAll(async () => {
  await disconnectDB();
  await closeRedis()
  await closeRedisQueue()
});


