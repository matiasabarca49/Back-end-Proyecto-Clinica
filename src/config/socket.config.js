import { Server } from 'socket.io'
import { isSignedAccessToken, verifyAccessToken } from '../core/services/jwt.service.js';
import cookie from "cookie";
import { AppError } from '../core/exceptions/index.js';
import logger from '../core/logger/logger.js';
import { requiredEnvVars } from './env.config.js';

let io;

export const setupSocket = (server) =>{
     io = new Server(server, {
        // Mismo origen que el CORS de Express
        cors: { origin: requiredEnvVars.ORIGIN_FRONTEND, credentials: true },
        // El cliente no emite eventos: solo manda la conexión y los pong. El default es 1 MB por mensaje
        maxHttpBufferSize: 1e4,
        // Una conexión que no termina de autenticarse se cierra a los 10 s (el default es 45)
        connectTimeout: 10000,
        // Sin un access token firmado por el servidor no se crea la conexión en memoria.
        // Vencido sí pasa: io.use responde TOKEN_EXPIRED y el front refresca la sesión
        allowRequest: (req, callback) => {
            const { accessToken } = cookie.parse(req.headers.cookie || "");
            callback(null, isSignedAccessToken(accessToken));
        }
    });

    //Middleware de conexion
    io.use(async (socket, next) => {
        const cookies = cookie.parse(socket.handshake.headers.cookie || "");
        const token = cookies.accessToken;

        const user = await verifyAccessToken(token);

        if (!user) {
            return next(new AppError("TOKEN_EXPIRED"));
        }

        socket.data.user = user;

        next();
    });

    //Se ejecuta cada vez que un cliente realiza una conexión
    io.on('connection', async client => {
        
        const user = client.data.user
        
        logger.info(`Cliente socket conectado: ${user.id}`)
        
        //ingresar en la sala correcta
        if (user.rol === "dashboard") {
            client.join(`dashboard`);
        }

        if (user.rol === "doctor") {
            client.join(`doctor:${user.id}`);
        }
        
        if (user.rol === "employee" || user.rol === "admin") {
            client.join("reception");
        }

        client.on('disconnect', (reason) => {
            logger.info(`Cliente socket desconectado: ${client.data.user.id} | Motivo${reason}`)
        });

    });
    
}

// Desconecta los sockets y cierra el servidor HTTP: deja de aceptar requests y espera las que están en curso
export const closeSocket = async () => {
    if (io) await io.close();
};

export const getIO = () =>{
    if(!io) throw new AppError("La instancia no existe")

    return io
}