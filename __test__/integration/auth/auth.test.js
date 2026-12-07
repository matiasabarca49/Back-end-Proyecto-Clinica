import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../../../src/app.js';
import { User } from '../../../src/modules/user/user.model.js';
import { isValidPassword } from '../../../src/utils/utils.js';
import { UsersService } from '../../../src/modules/user/index.js';
import AuthService from '../../../src/modules/auth/auth.service.js';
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

  it('un refresh token sin type no renueva la sesión, aunque esté guardado en Redis', async () => {
    const admin = await createAdminUser();
    await request(app).post('/api/sessions/login').send({ email: 'admin@test.com', password: 'Admin123!' }).expect(200);

    // Firmado con la clave real pero sin type, como los emitidos antes de agregarlo
    const sinType = jwt.sign({ id: admin._id.toString() }, process.env.SECRET_SESSIONS, { expiresIn: '7d' });
    await (await getRedisClient()).set(`refreshToken:${sinType}`, admin._id.toString(), { EX: 60 });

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

    const res = await request(app).post('/api/sessions/refresh-token').set('Cookie', cookies).expect(403);
    expect(res.body.error.message).toBe('El usuario fue dado de baja');
  });
});
