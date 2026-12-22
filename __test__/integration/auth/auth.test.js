import { jest } from '@jest/globals';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import app from '../../../src/app.js';
import { User } from '../../../src/modules/user/user.model.js';
import { isValidPassword } from '../../../src/utils/utils.js';
import { UsersService } from '../../../src/modules/user/index.js';
import AuthService from '../../../src/modules/auth/auth.service.js';
import { RefreshToken } from '../../../src/modules/auth/auth.model.js';
import { emailQueue } from '../../../src/core/queues/email.queue.js';
import { getRedisClient } from '../../../src/config/redis.config.js';
import { clearDB, createAdminSession, createAdminToken, createAdminUser } from '../../../__test__/helpers.tests.js';

// El código del 2FA solo viaja en el email: se lee del job encolado y se quita de la cola.
// Incluye 'failed': si hay un worker corriendo en el mismo Redis (ej: pnpm dev) puede tomar el job antes
const getSentCode = async (email) => {
  const jobs = await emailQueue.getJobs(['waiting', 'active', 'completed', 'failed', 'delayed']);
  const job = jobs
    .filter(j => j.data.to === email && j.data.subject.includes('código de verificación'))
    .sort((a, b) => b.timestamp - a.timestamp)[0];
  const code = job.data.subject.match(/\d{6}/)[0];
  await job.remove();
  return code;
};

describe('POST /api/sessions/login', () => {

  beforeEach(async () => {
    await clearDB();
  });

  it('registra la última conexión sin marcar al usuario como modificado', async () => {
    const admin = await createAdminUser();

    await request(app).post('/api/sessions/login').send({ email: 'admin@test.com', password: 'Admin123!' }).expect(200);

    const saved = await User.findById(admin._id).lean();
    expect(saved.lastLogintAt).toBeInstanceOf(Date);
    expect(saved.lastChange).toEqual(admin.lastChange);
  });

  it('el refresh token no sirve como access token', async () => {
    await createAdminUser();
    const login = await request(app).post('/api/sessions/login').send({ email: 'admin@test.com', password: 'Admin123!' }).expect(200);
    const refreshToken = login.headers['set-cookie'].find(c => c.startsWith('refreshToken=')).split(';')[0].split('=')[1];

    // Los dos se firman con la misma clave: el refresh dura 7 días y no debe abrir rutas como uno de acceso
    await request(app).get('/api/sessions/current').set('Cookie', `accessToken=${refreshToken}`).expect(401);
  });

  it('un refresh token sin type no renueva la sesión, aunque su jti esté registrado en MongoDB', async () => {
    const admin = await createAdminUser();

    // Firmado con la clave real pero sin type, como los emitidos antes de agregarlo
    const sinType = jwt.sign({}, process.env.SECRET_SESSIONS, { expiresIn: '7d', subject: admin._id.toString(), jwtid: 'jti-sin-type' });
    await RefreshToken.create({ jti: 'jti-sin-type', userId: admin._id, expiresAt: new Date(Date.now() + 60_000) });

    await request(app).post('/api/sessions/refresh-token').set('Cookie', `refreshToken=${sinType}`).expect(401);
  });
});

describe('Inyección NoSQL en el login', () => {

  beforeEach(async () => {
    await clearDB();
  });

  // El email se usa como filtro de Mongo: un objeto ({ $ne: null }) o un array encontraría a un usuario sin conocer su email
  const notStrings = [{ $ne: null }, ['admin@test.com']];

  it('/login rechaza un email que no es texto, aunque la contraseña sea válida', async () => {
    await createAdminUser();

    for (const email of notStrings) {
      const res = await request(app).post('/api/sessions/login').send({ email, password: 'Admin123!' }).expect(400);
      expect(res.headers['set-cookie']).toBeUndefined();
    }
  });

  it('/login-2fa rechaza un email que no es texto y no devuelve el id del usuario', async () => {
    await createAdminUser();

    for (const email of notStrings) {
      const res = await request(app).post('/api/sessions/login-2fa').send({ email }).expect(400);
      expect(res.body.data).toBeUndefined();
    }
  });
});

describe('POST /api/sessions/verify-2fa', () => {

  beforeEach(async () => {
    await clearDB();
  });

  // El login con código no pide contraseña: el código es lo único que protege la cuenta
  const requestCode = async () => {
    const res = await request(app).post('/api/sessions/login-2fa').send({ email: 'admin@test.com' }).expect(200);
    return { userId: res.body.data.userId, code: await getSentCode('admin@test.com') };
  };
  const verify = (userId, code) => request(app).post('/api/sessions/verify-2fa').send({ userId, code });
  const wrongCode = (code) => (code === '111111' ? '222222' : '111111');

  it('invalida el código al tercer intento incorrecto', async () => {
    await createAdminUser();
    const { userId, code } = await requestCode();

    await verify(userId, wrongCode(code)).expect(498);
    await verify(userId, wrongCode(code)).expect(498);
    const third = await verify(userId, wrongCode(code)).expect(498);
    expect(third.body.error.message).toBe('Demasiados intentos. Solicitá un nuevo código');

    await verify(userId, code).expect(498);
  });

  it('el código sirve para un solo inicio de sesión', async () => {
    await createAdminUser();
    const { userId, code } = await requestCode();

    await verify(userId, code).expect(200);
    await verify(userId, code).expect(498);
  });

  it('si no se puede encolar el código, responde 503 y no deja guardado un código que nadie recibió', async () => {
    const admin = await createAdminUser();
    jest.spyOn(emailQueue, 'add').mockRejectedValue(new Error('Redis no respondió en 500 ms'));
    try {
      await request(app).post('/api/sessions/login-2fa').send({ email: 'admin@test.com' }).expect(503);
    } finally {
      jest.restoreAllMocks();
    }

    const redisClient = await getRedisClient();
    expect(await redisClient.exists(`2fa:${admin._id}`)).toBe(0);
  });
});

describe('Límite de intentos de login', () => {

  beforeEach(async () => {
    await clearDB();
  });

  const login = (email, password) => request(app).post('/api/sessions/login').send({ email, password });

  it('responde 429 después de 30 intentos fallidos desde la misma IP, y los logins correctos no gastan cupo', async () => {
    await createAdminUser();

    for (let i = 0; i < 10; i++) await login('admin@test.com', 'Admin123!').expect(200);
    // Un email distinto por intento: así el que corta es el límite por IP y no el de cada cuenta
    for (let i = 0; i < 30; i++) await login(`nadie${i}@test.com`, 'Incorrecta123!').expect(401);

    const res = await login('admin@test.com', 'Admin123!').expect(429);
    expect(res.body.error).toBe('Demasiados intentos de inicio de sesión, intente más tarde');
  });

  it('bloquea la cuenta después de 5 contraseñas incorrectas, sin bloquear otras cuentas', async () => {
    const admin = await createAdminUser();
    await User.create({ name: 'Otro', lastName: 'Usuario', email: 'otro@test.com', password: admin.password, rol: 'employee' });

    for (let i = 0; i < 5; i++) await login('admin@test.com', 'Incorrecta123!').expect(401);

    const res = await login('admin@test.com', 'Admin123!').expect(429);
    expect(res.body.error).toBe('Demasiados intentos para esta cuenta, intente más tarde');

    await login('otro@test.com', 'Admin123!').expect(200);
  });

  it('limita a 3 los códigos de verificación por cuenta', async () => {
    await createAdminUser();
    const requestCode = () => request(app).post('/api/sessions/login-2fa').send({ email: 'admin@test.com' });

    for (let i = 0; i < 3; i++) await requestCode().expect(200);

    const res = await requestCode().expect(429);
    expect(res.body.error).toBe('Demasiados códigos solicitados, intente más tarde');
  });
});

describe('POST /api/sessions/forgot-password', () => {

  beforeEach(async () => {
    await clearDB();
  });

  it('encola el email con el link de recuperación en vez de enviarlo en la request', async () => {
    // Enviado por SMTP dentro de la request, la respuesta tardaba solo si el email existía
    await createAdminUser();

    await request(app).post('/api/sessions/forgot-password').send({ email: 'admin@test.com' }).expect(200);

    // Incluye 'failed': si hay un worker corriendo en el mismo Redis (ej: pnpm dev) puede tomar el job antes
    const jobs = await emailQueue.getJobs(['waiting', 'active', 'completed', 'failed', 'delayed']);
    const job = jobs.find(j => j.data.to === 'admin@test.com' && j.data.html.includes('/reset-password?token='));
    expect(job).toBeDefined();
    await job.remove();
  });

  it('con Redis colgado responde sin esperar a la cola: el tiempo no delata que el email existe', async () => {
    await createAdminUser();
    jest.spyOn(emailQueue, 'add').mockReturnValue(new Promise(() => {}));
    try {
      const start = Date.now();
      await request(app).post('/api/sessions/forgot-password').send({ email: 'admin@test.com' }).expect(200);
      // Encolar espera a Redis hasta 500 ms (waitForRedis): si la respuesta lo esperara, tardaría al menos eso
      expect(Date.now() - start).toBeLessThan(500);
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('responde 429 en la sexta solicitud de la hora, aunque todas respondan 200', async () => {
    // Siempre responde 200 para no revelar qué emails existen: el límite tiene que contar también esas respuestas
    // Un email distinto por pedido: así el que corta es el límite por IP y no el de cada cuenta
    const forgot = (i) => request(app).post('/api/sessions/forgot-password').send({ email: `noexiste${i}@test.com` });

    for (let i = 0; i < 5; i++) await forgot(i).expect(200);

    const res = await forgot(5).expect(429);
    expect(res.body.error).toBe('Demasiadas solicitudes de recuperación de contraseña, intente más tarde');
  });
});

describe('PATCH /api/sessions/change-password', () => {

  beforeEach(async () => {
    await clearDB();
  });

  it('cambia la contraseña sin devolver el hash ni el historial', async () => {
    // createAdminUser crea el usuario con la contraseña 'Admin123!' y el historial vacío
    const admin = await createAdminUser();
    const accessToken = createAdminToken(admin);
    await createAdminSession(admin);

    const response = await request(app)
      .patch('/api/sessions/change-password')
      .set('Cookie', `accessToken=${accessToken}`)
      .send({ currentPassword: 'Admin123!', newPassword: 'NuevaClave123!' })
      .expect(200);

    expect(response.body.data).not.toHaveProperty('password');
    expect(response.body.data).not.toHaveProperty('passwordHistory');

    const saved = await User.findById(admin._id).lean();
    expect(await isValidPassword(saved.password, 'NuevaClave123!')).toBe(true);
    expect(saved.passwordHistory).toHaveLength(1);
    expect(saved.mustChangePassword).toBe(false);
  });

  it('no cambia la contraseña si la actual es incorrecta', async () => {
    // Con una sesión abierta ajena (cookie robada, equipo sin cerrar) no alcanza: hay que saber la contraseña actual
    const admin = await createAdminUser();
    const accessToken = createAdminToken(admin);
    await createAdminSession(admin);

    await request(app)
      .patch('/api/sessions/change-password')
      .set('Cookie', `accessToken=${accessToken}`)
      .send({ currentPassword: 'Incorrecta123!', newPassword: 'NuevaClave123!' })
      .expect(401);

    const saved = await User.findById(admin._id).lean();
    expect(saved.password).toBe(admin.password);
  });

  it('rechaza una contraseña nueva débil o que no es texto, sin cambiar la actual', async () => {
    const admin = await createAdminUser();
    const accessToken = createAdminToken(admin);
    await createAdminSession(admin);
    const change = (body) => request(app).patch('/api/sessions/change-password').set('Cookie', `accessToken=${accessToken}`).send(body);

    // Antes de la validación, un objeto llegaba a bcrypt y daba 500
    await change({ currentPassword: { $ne: 1 }, newPassword: 'NuevaClave123!' }).expect(400);
    // Débil: aunque la contraseña actual sea correcta, no se guarda
    await change({ currentPassword: 'Admin123!', newPassword: 'debil' }).expect(400);

    const saved = await User.findById(admin._id).lean();
    expect(saved.password).toBe(admin.password);
  });

  it('este dispositivo sigue con la sesión y los demás ya no la renuevan', async () => {
    await createAdminUser();
    const login = () => request(app).post('/api/sessions/login').send({ email: 'admin@test.com', password: 'Admin123!' }).expect(200);
    const getRefreshCookie = (res) => res.headers['set-cookie'].find(c => c.startsWith('refreshToken=')).split(';')[0];
    const refresh = (refreshCookie) => request(app).post('/api/sessions/refresh-token').set('Cookie', refreshCookie);
    const thisDevice = await login();
    const otherDevice = await login();

    await request(app)
      .patch('/api/sessions/change-password')
      .set('Cookie', thisDevice.headers['set-cookie'])
      .send({ currentPassword: 'Admin123!', newPassword: 'NuevaClave123!' })
      .expect(200);

    await refresh(getRefreshCookie(thisDevice)).expect(200);
    await refresh(getRefreshCookie(otherDevice)).expect(401);
  });
});


describe('POST /api/sessions/reset-password', () => {

  // El token llega por email: se firma igual que en forgotPassword
  const resetToken = (user) => jwt.sign({ id: user._id.toString() }, process.env.RESET_SECRET, { expiresIn: '15m' });
  const reset = (token, password) => request(app).post('/api/sessions/reset-password').send({ token, password });

  beforeEach(async () => {
    await clearDB();
  });

  it('guarda la nueva contraseña sin tocar el rol y rechaza una ya usada o débil', async () => {
    // createAdminUser crea el usuario con la contraseña 'Admin123!'; el historial la incluye, como al crear un usuario
    const admin = await createAdminUser();
    await User.updateOne({ _id: admin._id }, { passwordHistory: [admin.password] });

    const reused = await reset(resetToken(admin), 'Admin123!').expect(400);
    expect(reused.body.error.message).toBe('La contraseña ya se usó antes');
    // Débil: con un token válido, igual no se guarda
    await reset(resetToken(admin), 'debil').expect(400);

    await reset(resetToken(admin), 'NuevaClave123!').expect(200);

    const saved = await User.findById(admin._id).lean();
    expect(saved.rol).toBe('admin');
    expect(await isValidPassword(saved.password, 'NuevaClave123!')).toBe(true);
    expect(saved.passwordHistory).toHaveLength(2);
    expect(saved.mustChangePassword).toBe(false);
  });

  it('no cambia la contraseña de un usuario dado de baja', async () => {
    const admin = await createAdminUser();
    await User.updateOne({ _id: admin._id }, { active: false });

    const res = await reset(resetToken(admin), 'NuevaClave123!').expect(400);
    expect(res.body.error.message).toBe('Token inválido o expirado');

    const saved = await User.findById(admin._id).lean();
    expect(saved.password).toBe(admin.password);
  });

  it('revoca los refresh tokens y cierra la sesión: la sesión abierta antes del reseteo ya no se renueva', async () => {
    const admin = await createAdminUser();
    const login = await request(app).post('/api/sessions/login').send({ email: 'admin@test.com', password: 'Admin123!' }).expect(200);
    const refreshCookie = login.headers['set-cookie'].find(c => c.startsWith('refreshToken=')).split(';')[0];

    await reset(resetToken(admin), 'NuevaClave123!').expect(200);

    expect(await RefreshToken.countDocuments({ userId: admin._id, revokedAt: null })).toBe(0);
    const redisClient = await getRedisClient();
    expect(await redisClient.exists(`session:${admin._id}`)).toBe(0);
    await request(app).post('/api/sessions/refresh-token').set('Cookie', refreshCookie).expect(401);
  });
});


describe('Login de un usuario dado de baja', () => {

  beforeEach(async () => {
    await clearDB();
  });

  it('no inicia sesión con email y contraseña, y con contraseña incorrecta no revela que fue dado de baja', async () => {
    // createAdminUser crea el usuario con la contraseña 'Admin123!'
    const admin = await createAdminUser();
    const login = (password) => request(app).post('/api/sessions/login').send({ email: 'admin@test.com', password });

    await login('Admin123!').expect(200);

    await User.updateOne({ _id: admin._id }, { active: false });
    const res = await login('Admin123!').expect(403);
    expect(res.body.error.message).toBe('El usuario fue dado de baja');
    await login('Incorrecta123!').expect(401);
  });

  it('no envía el código de verificación del login con 2FA', async () => {
    const admin = await createAdminUser();
    await User.updateOne({ _id: admin._id }, { active: false });

    const res = await request(app).post('/api/sessions/login-2fa').send({ email: 'admin@test.com' }).expect(403);
    expect(res.body.error.message).toBe('El usuario fue dado de baja');
  });

  it('no inicia sesión con Google, y un usuario activo sí', async () => {
    const admin = await createAdminUser();
    // Mismo camino que passport: busca por email y le pasa ese usuario a loginGoogle
    const googleLogin = async () => new AuthService().loginGoogle(await new UsersService().findUserByEmail('admin@test.com'));

    await expect(googleLogin()).resolves.toHaveProperty('accessToken');

    await User.updateOne({ _id: admin._id }, { active: false });
    await expect(googleLogin()).rejects.toThrow('El usuario fue dado de baja');
  });

  it('no completa el login con 2FA si lo dieron de baja después de pedir el código', async () => {
    const admin = await createAdminUser();

    const pending = await request(app).post('/api/sessions/login-2fa').send({ email: 'admin@test.com' }).expect(200);

    const code = await getSentCode('admin@test.com');

    await User.updateOne({ _id: admin._id }, { active: false });

    const res = await request(app)
      .post('/api/sessions/verify-2fa')
      .send({ userId: pending.body.data.userId, code })
      .expect(403);
    expect(res.body.error.message).toBe('El usuario fue dado de baja');
  });

  it('no renueva la sesión con un refresh token emitido antes de la baja', async () => {
    const admin = await createAdminUser();

    const login = await request(app).post('/api/sessions/login').send({ email: 'admin@test.com', password: 'Admin123!' }).expect(200);
    const cookies = login.headers['set-cookie'];

    await User.updateOne({ _id: admin._id }, { active: false });

    const res = await request(app).post('/api/sessions/refresh-token').set('Cookie', cookies).expect(401);
    expect(res.body.error.message).toBe('Inactive or expired session');
  });
});


describe('Sesión con Redis caído', () => {

  let redisClient;
  let admin;
  let cookie;

  // GET /api/users exige el rol admin: si req.user no sale igual del token, responde 403
  const listUsers = () => request(app).get('/api/users').set('Cookie', cookie);

  // El get de session:<id> devuelve lo que devuelva answer. El resto de los comandos sigue yendo a Redis
  const mockSessionGet = (answer) => {
    const get = redisClient.get.bind(redisClient);
    jest.spyOn(redisClient, 'get').mockImplementation((key) => key.startsWith('session:') ? answer() : get(key));
  };

  // Redis caído para la sesión: rechaza al instante, como con disableOfflineQueue y la conexión cortada
  const failRedis = () => mockSessionGet(() => Promise.reject(new Error('The client is offline')));

  beforeEach(async () => {
    await clearDB();
    redisClient = await getRedisClient();
    admin = await createAdminUser();
    cookie = `accessToken=${createAdminToken(admin)}`;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('con Redis respondiendo manda la sesión: con la clave pasa, y sin la clave (salió) recibe 401 aunque siga activo', async () => {
    await createAdminSession(admin);
    await listUsers().expect(200);

    await redisClient.del(`session:${admin._id}`);
    await listUsers().expect(401);
  });

  it('un usuario activo pasa leyendo MongoDB, sin volver a crear la sesión en Redis', async () => {
    failRedis();

    await listUsers().expect(200);

    // Si la creara, cuando Redis vuelve reviviría la sesión de un usuario que salió
    expect(await redisClient.exists(`session:${admin._id}`)).toBe(0);
  });

  it('con Redis colgado, un usuario activo pasa leyendo MongoDB en vez de quedar esperando', async () => {
    // Colgado: la conexión sigue abierta pero no responde nunca, ni al rate limiter ni a la sesión
    const neverAnswers = () => new Promise(() => {});
    jest.spyOn(redisClient, 'sendCommand').mockImplementation(neverAnswers);
    mockSessionGet(neverAnswers);

    await listUsers().expect(200);
  });

  it('con Redis colgado y 1000 comandos sin respuesta, los nuevos fallan al instante en vez de acumularse', async () => {
    // BLPOP sobre una lista vacía deja la conexión sin responder, como un Redis colgado
    const blockedKey = `test:blocked:${Date.now()}`;
    const blocking = redisClient.blPop(blockedKey, 0);
    const pending = Array.from({ length: 999 }, () => redisClient.get(blockedKey));

    try {
      await expect(redisClient.get(blockedKey)).rejects.toThrow('The queue is full');
    } finally {
      // Otra conexión desbloquea la lista: los comandos pendientes reciben su respuesta
      const otherClient = redisClient.duplicate();
      await otherClient.connect();
      await otherClient.lPush(blockedKey, 'x');
      await otherClient.close();
      await Promise.all([blocking, ...pending]);
    }
  });

  it('dado de baja con la sesión todavía en Redis (no se pudo borrar), /current responde 404 sin el id', async () => {
    await createAdminSession(admin);
    await User.updateOne({ _id: admin._id }, { active: false });

    const response = await request(app).get('/api/sessions/current').set('Cookie', cookie).expect(404);

    expect(response.body.error.message).toBe('No se pudo obtener el usuario');
  });

  it('un usuario dado de baja y uno inexistente reciben el mismo 401', async () => {
    failRedis();

    await User.updateOne({ _id: admin._id }, { active: false });
    const inactive = await listUsers().expect(401);

    cookie = `accessToken=${createAdminToken({ ...admin.toObject(), _id: new mongoose.Types.ObjectId() })}`;
    const missing = await listUsers().expect(401);

    expect(missing.body).toEqual(inactive.body);
  });
});

describe('Refresh token con MongoDB como fuente de verdad', () => {

  let redisClient;
  let admin;

  const login = () => request(app).post('/api/sessions/login').send({ email: 'admin@test.com', password: 'Admin123!' }).expect(200);
  // "refreshToken=<jwt>" de la respuesta, listo para mandar como cookie
  const getCookie = (res, name) => res.headers['set-cookie'].find(c => c.startsWith(`${name}=`)).split(';')[0];
  const getJti = (refreshCookie) => jwt.decode(refreshCookie.split('=')[1]).jti;
  const refresh = (refreshCookie) => request(app).post('/api/sessions/refresh-token').set('Cookie', refreshCookie);

  // Todos los comandos que usan el rate limiter y la sesión devuelven lo que devuelva answer
  const breakRedis = (answer) => {
    for (const command of ['sendCommand', 'get', 'set', 'del']) jest.spyOn(redisClient, command).mockImplementation(answer);
  };
  const redisDown = () => Promise.reject(new Error('The client is offline'));
  const redisHung = () => new Promise(() => {});

  beforeEach(async () => {
    await clearDB();
    redisClient = await getRedisClient();
    admin = await createAdminUser();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('el login registra el jti del refresh token en MongoDB, vigente por 7 días', async () => {
    const refreshCookie = getCookie(await login(), 'refreshToken');

    const saved = await RefreshToken.findOne({ jti: getJti(refreshCookie) }).lean();
    expect(saved.userId).toEqual(admin._id);
    expect(saved.revokedAt).toBeNull();
    expect(saved.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000);
  });

  it('con Redis sano, el refresh rota: revoca el token usado, registra el nuevo, y el usado ya no sirve', async () => {
    const oldCookie = getCookie(await login(), 'refreshToken');

    const newCookie = getCookie(await refresh(oldCookie).expect(200), 'refreshToken');

    expect((await RefreshToken.findOne({ jti: getJti(oldCookie) }).lean()).revokedAt).toBeInstanceOf(Date);
    expect((await RefreshToken.findOne({ jti: getJti(newCookie) }).lean()).revokedAt).toBeNull();
    await refresh(oldCookie).expect(401);
  });

  it('dos refresh simultáneos con el mismo token: uno renueva y el otro recibe 401', async () => {
    const refreshCookie = getCookie(await login(), 'refreshToken');

    const responses = await Promise.all([refresh(refreshCookie), refresh(refreshCookie)]);

    expect(responses.map(res => res.status).sort()).toEqual([200, 401]);
    // Solo queda vigente el token que emitió el refresh que ganó
    expect(await RefreshToken.countDocuments({ userId: admin._id, revokedAt: null })).toBe(1);
  });

  it('con Redis caído o colgado, el refresh funciona solo con MongoDB', async () => {
    const firstCookie = getCookie(await login(), 'refreshToken');

    breakRedis(redisDown);
    const secondCookie = getCookie(await refresh(firstCookie).expect(200), 'refreshToken');

    jest.restoreAllMocks();
    breakRedis(redisHung);
    await refresh(secondCookie).expect(200);
  });

  it('con Redis vacío, el refresh funciona y vuelve a crear la sesión: el access token nuevo pasa', async () => {
    const refreshCookie = getCookie(await login(), 'refreshToken');
    await redisClient.del(`session:${admin._id}`);

    const res = await refresh(refreshCookie).expect(200);

    expect(await redisClient.exists(`session:${admin._id}`)).toBe(1);
    await request(app).get('/api/sessions/current').set('Cookie', getCookie(res, 'accessToken')).expect(200);
  });

  it('un refresh token revocado, vencido o sin registro recibe el mismo 401, aunque Redis tenga la sesión', async () => {
    const revokedCookie = getCookie(await login(), 'refreshToken');
    await RefreshToken.updateOne({ jti: getJti(revokedCookie) }, { revokedAt: new Date() });

    const expiredCookie = getCookie(await login(), 'refreshToken');
    // Vencido en la base pero todavía sin borrar por el índice TTL
    await RefreshToken.updateOne({ jti: getJti(expiredCookie) }, { expiresAt: new Date(Date.now() - 1000) });

    const unregistered = jwt.sign({ type: 'refresh' }, process.env.SECRET_SESSIONS, { expiresIn: '7d', subject: admin._id.toString(), jwtid: 'jti-sin-registro' });

    expect(await redisClient.exists(`session:${admin._id}`)).toBe(1);
    const revoked = await refresh(revokedCookie).expect(401);
    const expired = await refresh(expiredCookie).expect(401);
    const missing = await refresh(`refreshToken=${unregistered}`).expect(401);
    expect(expired.body).toEqual(revoked.body);
    expect(missing.body).toEqual(revoked.body);
  });

  it('el logout revoca en MongoDB y cierra la sesión en Redis: después el refresh da 401, también si Redis estaba caído', async () => {
    const res = await login();
    const cookies = res.headers['set-cookie'];

    await request(app).get('/api/sessions/disconnect').set('Cookie', cookies).expect(200);

    expect((await RefreshToken.findOne({ jti: getJti(getCookie(res, 'refreshToken')) }).lean()).revokedAt).toBeInstanceOf(Date);
    expect(await redisClient.exists(`session:${admin._id}`)).toBe(0);
    await refresh(getCookie(res, 'refreshToken')).expect(401);

    const otherRes = await login();
    breakRedis(redisDown);
    await request(app).get('/api/sessions/disconnect').set('Cookie', otherRes.headers['set-cookie']).expect(200);
    jest.restoreAllMocks();

    await refresh(getCookie(otherRes, 'refreshToken')).expect(401);
  });

  it('con Redis caído, el login y el 2FA siguen rechazando', async () => {
    breakRedis(redisDown);

    await request(app).post('/api/sessions/login').send({ email: 'admin@test.com', password: 'Admin123!' }).expect(500);
    await request(app).post('/api/sessions/login-2fa').send({ email: 'admin@test.com', password: 'Admin123!' }).expect(500);
    await request(app).post('/api/sessions/verify-2fa').send({ userId: admin._id.toString(), code: '123456' }).expect(500);
  });
});
