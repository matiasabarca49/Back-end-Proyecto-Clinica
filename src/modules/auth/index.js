// API pública de la feature auth.
// Las demás partes de la app importan solo desde este archivo, nunca desde sus archivos internos.
export { default as authRouter } from './auth.router.js';
export { default as googleAuthRouter } from './passports/google.auth.router.js';
export { default as AuthService } from './auth.service.js';
