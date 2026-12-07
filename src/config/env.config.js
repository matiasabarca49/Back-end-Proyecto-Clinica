import dotenv from 'dotenv';
import logger from '../core/logger/logger.js';

dotenv.config({
    path: `.env.${process.env.NODE_ENV || 'development'}`
}); 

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
    email: true,
    google: true,
    pdf: true,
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
