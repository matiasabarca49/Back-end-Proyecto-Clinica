import passport from "passport";
import { UsersService } from '../modules/user/index.js';
import { Strategy as GoogleStrategy } from 'passport-google-oauth20';
import { validateEnvVars } from "../utils/dotenv.helper.js";
import logger from "../core/logger/logger.js";

const usersService = new UsersService();

if(validateEnvVars('google')){
    passport.use('google', new GoogleStrategy({
        clientID: process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        callbackURL: process.env.GOOGLE_CALLBACK_URL,
        scope: ["profile", "email"]
    }, async (accessToken, refreshToken, profile, done) => {
        try {
            // passport-google-oauth20 normaliza el email del perfil en profile.emails[0] = { value, verified }
            const { value: email, verified } = profile.emails?.[0] ?? {};

            // Solo entran emails verificados por Google y ya registrados por un admin: no se crean cuentas.
            // Rechazado: el callback redirige al login del front (failureRedirect en google.auth.router.js)
            if (!email || verified !== true) return done(null, false);

            const userFound = await usersService.findUserByEmail(email);
            if (!userFound) return done(null, false);

            return done(null, userFound);
        } catch (error) {
            logger.error({
                message: "Error al ingresar con google",
                error: error.message,
                stack: error.stack
            }); 
            return done(error, false);
        }
    }));
    
    passport.serializeUser((user, done) => done(null, user));
    passport.deserializeUser((user, done) => done(null, user));

}

