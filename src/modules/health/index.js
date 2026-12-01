// API pública de la feature health.
// Las demás partes de la app importan solo desde este archivo, nunca desde sus archivos internos.
export { default as healthService } from './health.service.js';
export { default as healthRouter } from './health.router.js';
