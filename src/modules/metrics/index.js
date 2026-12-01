// API pública de la feature metrics.
// Las demás partes de la app importan solo desde este archivo, nunca desde sus archivos internos.
export { httpRequestDuration, httpRequestsTotal } from './metrics.js';
export { default as metricsRouter } from './metrics.router.js';
