import dotenv from 'dotenv';
import logger from '../core/logger/logger.js';

dotenv.config({
    path: `.env.${process.env.NODE_ENV || 'development'}`
});

// Proveedores que tienen adapter en src/modules/ai/adapters: se suma uno acá al agregar su adapter
const AI_PROVIDERS = ['google'];

// Lee una variable numérica: si falta usa el valor por defecto; si es inválida devuelve null
const readPositiveInt = (name, defaultValue) => {
    const raw = process.env[name]?.trim();
    if (!raw) return defaultValue;

    const value = Number(raw);
    return Number.isInteger(value) && value > 0 ? value : null;
};

// Lee una zona horaria IANA (ej: America/Argentina/Buenos_Aires): si falta usa el valor por defecto; si es inválida devuelve null
const readTimeZone = (name, defaultValue) => {
    const raw = process.env[name]?.trim();
    if (!raw) return defaultValue;

    try {
        // Intl lanza RangeError con una zona que no conoce: así se detecta al arrancar y no en la primera pregunta
        new Intl.DateTimeFormat('en-CA', { timeZone: raw });
        return raw;
    } catch {
        return null;
    }
};

export const requiredEnvVars = {
    NODE_ENV: process.env.NODE_ENV?.trim() || 'development',
    DATABASE_URL: process.env.DATABASE_URL?.trim(),
    SECRET_SESSIONS: process.env.SECRET_SESSIONS?.trim(),
    RESET_SECRET: process.env.RESET_SECRET?.trim(),
    RESET_EXPIRES: process.env.RESET_EXPIRES?.trim() || "15m",
    ORIGIN_FRONTEND: process.env.ORIGIN_FRONTEND?.trim() || "http://localhost:5173",
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID?.trim(),
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET?.trim(),
    GOOGLE_CALLBACK_URL: process.env.GOOGLE_CALLBACK_URL?.trim(),
    EMAIL_USER: process.env.EMAIL_USER?.trim(), 
    EMAIL_PASS: process.env.EMAIL_PASS?.trim(),
    PORT: process.env.PORT?.trim(),
    PORT_REDIS: process.env.PORT_REDIS?.trim(),
    HOST_REDIS: process.env.HOST_REDIS?.trim(),
    PDF_SERVICE_URL: process.env.PDF_SERVICE_URL?.trim(),
    // Los contenedores corren en UTC: "hoy" se calcula en la zona de la clínica, no en la del proceso
    CLINIC_TIMEZONE: readTimeZone('CLINIC_TIMEZONE', 'America/Argentina/Buenos_Aires'),
    // Un proveedor desconocido queda en null: el chequeo de abajo lo informa y desactiva el módulo
    AI_PROVIDER: AI_PROVIDERS.includes(process.env.AI_PROVIDER?.trim()) ? process.env.AI_PROVIDER.trim() : null,
    AI_MODEL: process.env.AI_MODEL?.trim(),
    AI_API_KEY: process.env.AI_API_KEY?.trim(),
    AI_MAX_OUTPUT: readPositiveInt('AI_MAX_OUTPUT', 256),
    AI_MAX_INPUT_CHARS: readPositiveInt('AI_MAX_INPUT_CHARS', 500),
    // Llamadas al modelo por pregunta (pedir tools y responder): también fija la duración del candado.
    // 6: preparar un turno usa buscar paciente y doctor, ver horarios libres, prepararlo y responder, con una de margen
    AI_MAX_MODEL_CALLS: readPositiveInt('AI_MAX_MODEL_CALLS', 6),
    // Preguntas por usuario cada 24 h (aiChatLimit)
    AI_CHAT_DAILY_LIMIT: readPositiveInt('AI_CHAT_DAILY_LIMIT', 5),
    email: true,
    google: true,
    pdf: true,
    ai: true,
};


// Validar que las variables de entorno requeridas estén definidas y no estén vacías
const missing = Object.entries(requiredEnvVars)
    .filter(env => {
        const [, Value] = env;
        return !Value || Value.length === 0})
    .map(([key]) => key);


if (missing.length > 0) {
    logger.warn(`Variables de entorno faltantes o vacías:\n- ${missing.join(', \n- ')}`);
}

if( process.env.NODE_ENV !== "test" && !process.env.DATABASE_URL?.trim()){
    logger.error("Falta la variable de entorno DATABASE_URL");
    process.exit(1);
}

if( !process.env.SECRET_SESSIONS?.trim()){
    logger.error("Falta la variable de entorno SECRET_SESSIONS");
    process.exit(1);
}

// Firma los tokens de recuperación de contraseña: sin ella no hay secreto seguro con el que firmarlos
if( !process.env.RESET_SECRET?.trim()){
    logger.error("Falta la variable de entorno RESET_SECRET");
    process.exit(1);
}

if( !process.env.PORT_REDIS?.trim() || !process.env.HOST_REDIS?.trim()){
    logger.warn("Falta la variable de entorno PORT_REDIS o HOST_REDIS. Se utilizará la configuración por defecto para Redis. IP: 127.0.0.1, Puerto: 6379");
}

if(!process.env.ORIGIN_FRONTEND?.trim()){
    logger.warn("Falta la variable de entorno ORIGIN_FRONTEND. Se permitiŕa solo desde http://localhost:5173.");
}

if(!process.env.EMAIL_USER?.trim() || !process.env.EMAIL_PASS?.trim()){
    logger.warn("Envío de emails Desactivado")
    requiredEnvVars.email = false
}

if(!process.env.PORT?.trim()){
    logger.warn("Falta la variable de entorno PORT. Se utilizará el puerto por defecto 8080.");
}

if(!process.env.GOOGLE_CLIENT_ID?.trim() || !process.env.GOOGLE_CLIENT_SECRET?.trim() || !process.env.GOOGLE_CALLBACK_URL?.trim()){
    logger.warn("Autenticacion con GOOGLE Desactivada")
    requiredEnvVars.google = false
}

if(!process.env.PDF_SERVICE_URL?.trim()){
    logger.warn("Falta la variable de entorno PDF_SERVICE_URL. Generación de PDF Desactivada")
    requiredEnvVars.pdf = false
}

// Sin proveedor, modelo o clave no hay a quién llamar; con un límite inválido la cuota no es confiable
const invalidAIVars = Object.entries(requiredEnvVars)
    .filter(([key, value]) => key.startsWith('AI_') && !value)
    .map(([key]) => key);

if (invalidAIVars.length > 0) {
    logger.warn(`Módulo de IA Desactivado. Variables faltantes o inválidas: ${invalidAIVars.join(', ')}`);
    requiredEnvVars.ai = false;
}

// Hoy solo la usa el módulo de IA (fecha de hoy en el prompt y en las tools)
if (!requiredEnvVars.CLINIC_TIMEZONE) {
    logger.warn(`CLINIC_TIMEZONE inválida: ${JSON.stringify(process.env.CLINIC_TIMEZONE)}. Módulo de IA Desactivado`);
    requiredEnvVars.ai = false;
}
