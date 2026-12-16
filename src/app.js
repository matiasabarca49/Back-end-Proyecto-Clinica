import express from 'express';

const app = express();

//Parsear los datos que viene en formato JSON
app.use(express.json());
//recibir datos complejos del navegador
app.use(express.urlencoded({extended: true}));

//Obtener la ruta actual
import path from 'path';
import { fileURLToPath } from 'url';
// Obtener el __dirname equivalente en módulos ES
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

//Archivos estaticos
app.use(express.static(__dirname + '/public'))

//passport google 
import passport from 'passport';
import "./config/passport.config.js";
app.use(passport.initialize());

//Cors
import cors from 'cors'
app.use(cors({
    optionsSuccessStatus: 200,
    credentials: true,
    origin: requiredEnvVars.ORIGIN_FRONTEND
}))

//Utilizacion de Cookies
import cookieParser from 'cookie-parser';
app.use(cookieParser())

//Confiar en el proxy (si se despliega detrás de uno)
app.set('trust proxy', 1);

//Limitar el número de peticiones a la API
import { generalLimit } from './middlewares/rateLimit.middleware.js';
app.use(generalLimit);

//Metricas
app.use(metricsMiddleware);

//Logger de Rutas
import httpLogger from "./middlewares/httpLogger.middleware.js";
app.use(httpLogger);


/**
 * ROUTES
*/
//rutas datos
import { userRouter } from './modules/user/index.js';
import { patientRouter } from './modules/patient/index.js';
import { doctorRouter } from './modules/doctor/index.js';
import { appointmentRouter } from './modules/appointment/index.js';
import { authRouter, googleAuthRouter } from './modules/auth/index.js';
import { noticeRouter } from './modules/notice/index.js';
//Manejo de errores y excepciones
import { errorHandler, notFoundHandler } from './middlewares/errors.middleware.js';
//Autenticación Google
import { validateEnvVars } from './utils/dotenv.helper.js';
//Health check
import { healthRouter } from './modules/health/index.js';
//metrics
import { metricsRouter } from './modules/metrics/index.js'


//Raiz
app.get("/", (req, res) =>{
    res.sendFile(path.join(__dirname, './public/html/index.html'));
    // res.send("Backend");
})

app.use("/api/users", userRouter);
app.use("/api/patients", patientRouter);
app.use("/api/doctors", doctorRouter);
app.use("/api/appointments", appointmentRouter);
app.use("/api/sessions", authRouter);
app.use("/api/notices", noticeRouter);

//Autenticación Google
let googleAuth = false;
if(validateEnvVars("google")){
    app.use("/api/auth", googleAuthRouter);
    googleAuth = true;
}

//IA: solo si está configurada (env.config avisa cuando queda desactivada)
if (validateEnvVars("ai")) {
    const { default: aiRouter } = await import('./modules/ai/index.js');
    app.use("/api/ai", aiRouter);
}

//health check
app.use("/api/health", healthRouter);

//metrics
app.use("/api/metrics", metricsRouter);


//Docs
//Documentación Swagger
import SwaggerJsdoc from 'swagger-jsdoc'
import SwaggerUIExpress from 'swagger-ui-express'
import { swaggerOption, swaggerOpts } from './config/swagger.config.js'
import { metricsMiddleware } from './middlewares/metrics.middleware.js';
import { requiredEnvVars } from './config/env.config.js';
// La documentación muestra todas las rutas y cómo llamarlas: solo se publica en desarrollo
if (requiredEnvVars.NODE_ENV === 'development') {
    const specs = SwaggerJsdoc(swaggerOption)
    app.use('/api/docs', SwaggerUIExpress.serve, SwaggerUIExpress.setup(specs, swaggerOpts));
}

//Manejo de Excepciones
app.use(notFoundHandler);  // Maneja 404
app.use(errorHandler);     // Maneja todos los errores

export {googleAuth};

export default app;
