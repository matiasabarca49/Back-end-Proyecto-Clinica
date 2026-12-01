// API pública de la feature patient.
// Las demás features importan solo desde este archivo, nunca desde sus archivos internos.
export { default as PatientsService } from './patient.service.js';
export { default as patientRouter } from './patient.router.js';
