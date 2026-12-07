import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import bcrypt from 'bcrypt'; //
import { User } from '../src/modules/user/user.model.js'; 
import jwt from 'jsonwebtoken';
import { getRedisClient } from '../src/config/redis.config';

let mongoServer;

// Se ejecuta ANTES de todos los tests
export const connectDB = async () => {
  // Replica set de un nodo: sin él, Mongo no admite transacciones (withTransaction)
  mongoServer = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });//Crea BD en MEMORIA
  const uri = mongoServer.getUri();// URI temporal
  await mongoose.connect(uri);// Conecta a la DB Temporal
  console.log('✅ MongoDB en memoria conectada para tests');
};

// Se ejecuta DESPUÉS de todos los tests
export const disconnectDB = async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await mongoServer.stop();

  console.log('✅ MongoDB en memoria desconectada');
};

// Limpia colecciones entre tests
// Borra los contadores de los rate limiters del entorno de test: viven en Redis y quedan entre tests y corridas
export const clearRateLimits = async () => {
  const redis = await getRedisClient();
  for await (const keys of redis.scanIterator({ MATCH: 'rl:test:*' })) {
    if (keys.length) await redis.del(keys);
  }
};

export const clearDB = async () => {
  const collections = mongoose.connection.collections;
  for (const key in collections) {
    await collections[key].deleteMany({});
  }
};


//Crear usuario admin para tests
export const createAdminUser = async () => {
  const hashedPassword = await bcrypt.hash('Admin123!', 10);
  
  const adminUser = await User.create({
    email: 'admin@test.com',
    password: hashedPassword,
    rol: 'admin',
    name: 'Admin',
    lastName: 'Test',
    status: 'active',
    lastLogintAt: null,
    mustChangePassword: true,
    passwordChangedAt: null,
    passwordHistory: [],
  });

  return adminUser;
};

/* 
  Creamos el token JWT para el usuario admin, que se usará en los tests de autenticación y autorización.
  La sesión activa en Redis se crea para simular un usuario logueado, lo que es necesario para probar rutas protegidas.
  Esto evita tener que pasar por el proceso de login en cada test, haciendo los tests más rápidos y enfocados en la funcionalidad específica que queremos probar.
*/
// Crear token JWT para el usuario admin
export const createAdminToken = (user) => {
  const secretKey = process.env.SECRET_SESSIONS
  const accessToken = jwt.sign(
    {id: user._id,
      email: user.email,
      rol: user.rol,
      type: 'access'
    },
    process.env.SECRET_SESSIONS,
    {expiresIn: '30m'}
  )
  return accessToken;
}

// Crear sesión activa en Redis para el usuario admin
export const createAdminSession = async (user) => {
  const redisClient = await getRedisClient();
  await redisClient.set(`session:${user._id}`, 'active', { EX: 3600 }); // Sesión activa por 1 hora
};
