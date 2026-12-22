import {rateLimit} from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { getRedisClient, waitForRedis } from '../config/redis.config.js';
import { requiredEnvVars } from '../config/env.config.js';

const { NODE_ENV, AI_CHAT_DAILY_LIMIT } = requiredEnvVars;

// Contadores en Redis: los comparten las dos instancias y sobreviven a los reinicios.
// El entorno va en el prefijo porque los tests y el servidor de desarrollo usan el mismo Redis local
const createStore = (name) => new RedisStore({
  prefix: `rl:${NODE_ENV}:${name}:`,
  // Con Redis colgado, en 500 ms el comando falla como con Redis caído (sin esto, toda request quedaba esperando)
  sendCommand: async (...args) => {
    const redisClient = await getRedisClient();
    return waitForRedis(redisClient.sendCommand(args));
  },
});

// onlyFailed: solo cuentan las respuestas con status >= 400; las exitosas no gastan cupo.
// passOnStoreError: si Redis falla, deja pasar en vez de responder 500 (por defecto cierra).
// keyGenerator: qué se cuenta (por defecto, la IP del cliente)
const createLimit = (name, windowMs, limit, message, { onlyFailed = false, passOnStoreError = false, keyGenerator } = {}) => rateLimit({
  windowMs,
  limit,
  skipSuccessfulRequests: onlyFailed,
  passOnStoreError,
  keyGenerator,
  store: createStore(name),
  message:{ success: false, error: message, statusCode: 429},
  legacyHeaders: false,
  standardHeaders: "draft-8"
  }
)

export const generalLimit = createLimit(
  'general',
  15 * 60 * 1000, 
  3000,
  "Demasiadas peticiones, intente más tarde",
  // Freno contra inundaciones, no control de seguridad: si cae Redis no tiene que tirar abajo toda la API (ni /api/health)
  { passOnStoreError: true });

// Techo por IP: a cada cuenta la protegen loginAccountLimit y twoFactorCodeLimit
export const loginLimit = createLimit(
  'login',
  15 * 60 * 1000,
  30,
  "Demasiados intentos de inicio de sesión, intente más tarde",
  { onlyFailed: true }
);

// Los límites por email van en el router DESPUÉS del validador: así la clave es el email ya validado,
// sin espacios y en minúsculas (Juan@x.com y juan@x.com cuentan como la misma cuenta)

// Por cuenta: frena los intentos contra un email aunque vengan de muchas IPs.
// Cuenta también los emails que no existen, así que el 429 no revela si la cuenta existe
export const loginAccountLimit = createLimit(
  'login-account',
  15 * 60 * 1000,
  5,
  "Demasiados intentos para esta cuenta, intente más tarde",
  { onlyFailed: true, keyGenerator: (req) => req.body.email }
);

// Códigos del login con 2FA por cuenta: cada código admite 3 intentos,
// así que limita los intentos acumulados aunque el atacante pida códigos nuevos
export const twoFactorCodeLimit = createLimit(
  '2fa-code',
  15 * 60 * 1000,
  3,
  "Demasiados códigos solicitados, intente más tarde",
  { keyGenerator: (req) => req.body.email }
);

// Tope diario por cuenta: el de 15 min permite hasta 9 intentos por ventana; esto deja el techo
// en 20 códigos (60 intentos) por día y acota un ataque sostenido durante meses
export const twoFactorDailyLimit = createLimit(
  '2fa-code-daily',
  24 * 60 * 60 * 1000,
  20,
  "Demasiados códigos solicitados, intente más tarde",
  { keyGenerator: (req) => req.body.email }
);

// Por IP, cuenta todos: pedir un código responde 200 y no gasta el cupo de loginLimit.
// Sin esto, una sola IP podría pedir códigos para cientos de cuentas y llenar la cola de emails
export const twoFactorIpLimit = createLimit(
  '2fa-ip',
  15 * 60 * 1000,
  30,
  "Demasiados códigos solicitados, intente más tarde"
);

export const resetPasswordLimit = createLimit(
  'reset-password',
  60 * 60 * 1000,
  5,
  "Demasiados intentos de recuperación de contraseña, intente más tarde",
  { onlyFailed: true }
);

// Por usuario (va después de authToken): un empleado que se equivoca no bloquea a los demás
export const changePasswordLimit = createLimit(
  'change-password',
  60 * 60 * 1000,
  5,
  "Demasiados intentos de cambio de contraseña, intente más tarde",
  { onlyFailed: true, keyGenerator: (req) => req.user.id }
);

// Cuenta todas las solicitudes: forgot-password siempre responde 200 para no revelar si el email existe
export const forgotPasswordLimit = createLimit(
  'forgot-password',
  60 * 60 * 1000,
  5,
  "Demasiadas solicitudes de recuperación de contraseña, intente más tarde"
);

// Por email: sin esto, desde varias IPs se le puede llenar la casilla de mails de recuperación a alguien
export const forgotPasswordAccountLimit = createLimit(
  'forgot-password-account',
  60 * 60 * 1000,
  3,
  "Demasiadas solicitudes de recuperación de contraseña, intente más tarde",
  { keyGenerator: (req) => req.body.email }
);

// passOnStoreError: con Redis caído el refresh tiene que llegar a MongoDB. No abre un hueco: exige un refresh JWT firmado
export const refreshTokenLimit = createLimit(
  'refresh-token',
  15 * 60 * 1000,
  100,
  "Demasiadas renovaciones de sesión, intente más tarde",
  { passOnStoreError: true }
)

// Por IP: los endpoints públicos del link de confirmación de turnos no tienen sesión
export const confirmationLimit = createLimit(
  'appointment-confirmation',
  15 * 60 * 1000,
  30,
  "Demasiados intentos, intente más tarde",
  // El link vive en MongoDB: si cae Redis, que siga funcionando. Adivinar un token (32 bytes aleatorios) no es viable
  { passOnStoreError: true }
);

// Por usuario (va después de authToken): cada pregunta a la IA tiene costo en el proveedor.
// Cuenta preguntas, no llamadas al modelo (una pregunta puede hacer hasta AI_MAX_MODEL_CALLS)
export const aiChatLimit = createLimit(
  'ai-chat',
  24 * 60 * 60 * 1000,
  AI_CHAT_DAILY_LIMIT,
  "Alcanzó el límite de preguntas a la IA por hoy, intente mañana",
  { keyGenerator: (req) => req.user.id }
);