import express from 'express';
import { createAppointment, getAppointmentById, getAppointments,updateAppointment, getAvailableAppointments, getNearestAppointments, getTodayAppointments,checkInAppointment,callAppointment,
    finalizeAppointment, 
    changeStatusAppointment,
    upsertAppointmentTooth,
    getAppointmentOdontogram,
    getAvailability,
    markReminderSent,
    getConfirmation,
    respondConfirmation} from './appointment.controller.js';
import { authRoles, authToken } from '../../middlewares/auth.middlewares.js';
import { validatePagination } from '../../shared/validations/pagination.validation.js';
import { validateAppointmentData, validateChangeStatusAppointment, validateGetAppointmets, validateUpdateAppointment, validateUpsertTooth, validateGetOdontogram, validateGetAvailable, validateGetNearest, validateGetAvailability, validateCheckIn, validateReminder, validateConfirmationView, validateConfirmationResponse } from './appointment.validation.js';
import { confirmationLimit } from '../../middlewares/rateLimit.middleware.js';
const { Router } = express;
const router = new Router();

/**
 * Obtener todos los turnos
 * 
 * @route GET /api/appointments
 * @access Private
 * @middleware authToken Verifica el token de autenticación
 * @middleware authRoles Verifica que el usuario tenga el rol adecuado
 * @return {Array} Lista de turnos
 */
router.get("/", authToken, authRoles("admin", "employee", "doctor"), validatePagination(1000), validateGetAppointmets, getAppointments);

/**
 * Obtener turnos para el día de hoy
 * 
 * @route GET /api/appointments/today
 * @access Private
 * @middleware auth y authRoles
 * @return {Array} Lista de turnos para el día de hoy
 */
router.get("/today", authToken, authRoles("admin", "employee", "doctor", "dashboard"),getTodayAppointments);

/**
 * Obtener la grilla de un doctor en un día: slots libres y ocupados
 *
 * @route GET /api/appointments/available/:id?day=YYYY-MM-DD
 * @access Private(admin, employee, doctor). Un doctor solo puede consultar el suyo
 * @middleware auth y authRoles
 * @validation validateGetAvailable
 * @return {Object} { date, duration, slots, occupiedSlots } con los slots en minutos del día
 */
router.get("/available/:id", authToken, authRoles("admin", "employee", "doctor"), validateGetAvailable, getAvailableAppointments)

/**
 * Obtener el día más cercano con slots libres de un doctor, a partir de mañana
 *
 * @route GET /api/appointments/nearest/:id
 * @access Private(admin, employee, doctor). Un doctor solo puede consultar el suyo
 * @middleware auth y authRoles
 * @validation validateGetNearest
 * @return {Object} { date, duration, slots, slotsText } del día encontrado
 */
router.get("/nearest/:id", authToken, authRoles("admin", "employee", "doctor"), validateGetNearest, getNearestAppointments)

/**
 * Obtener la disponibilidad diaria de un doctor en un rango, para el calendario
 *
 * Va antes de /:id: si no, "availability" se tomaría como el ID de un turno.
 *
 * @route GET /api/appointments/availability?doctor=ID&from=YYYY-MM-DD&to=YYYY-MM-DD
 * @access Private(admin, employee, doctor). Un doctor solo puede consultar el suyo
 * @middleware auth y authRoles
 * @validation validateGetAvailability
 * @return {Object} { doctorID, frequency, from, to, days: [{ date, status, total, occupied, free }] }
 */
router.get("/availability", authToken, authRoles("admin", "employee", "doctor"), validateGetAvailability, getAvailability)

/**
 * Ver el turno desde el link de confirmación enviado por WhatsApp
 *
 * Público, sin sesión: el token es la autorización. POST para que el token viaje en el body
 * y no en la URL (no queda en los logs).
 *
 * @route POST /api/appointments/confirmation/view
 * @access Public
 * @middleware confirmationLimit
 * @validation validateConfirmationView
 * @return {Object} Fecha, horario, estado, doctor y nombre del paciente
 */
router.post("/confirmation/view", confirmationLimit, validateConfirmationView, getConfirmation);

/**
 * Responder el turno desde el link de confirmación: asisto, cancelo o reprogramo
 *
 * Público, sin sesión. Solo turnos pendientes o reprogramados y hasta que empiece el turno. Una sola respuesta por link.
 *
 * @route POST /api/appointments/confirmation
 * @access Public
 * @middleware confirmationLimit
 * @validation validateConfirmationResponse
 * @return {Object} Turno con el estado nuevo
 */
router.post("/confirmation", confirmationLimit, validateConfirmationResponse, respondConfirmation);

/**
 * Obtener un turno por ID
 * 
 * @route GET /api/appointments/:id
 * @access Private
 * @middleware auth y authRoles
 * @return {Object} Turno encontrado
 */
router.get("/:id", authToken, authRoles("admin", "employee", "doctor"),getAppointmentById);

/**
 * Crear un nuevo turno
 * 
 * @route POST /api/appointments
 * @access Private
 * @middleware auth y authRoles
 * @validation validateAppointmentData
 * @return {Object} Turno creado
 */
router.post("/", authToken, authRoles("admin", "employee", "doctor"), validateAppointmentData, createAppointment);


/**
 * Actualizar un turno por ID
 * 
 * @route PUT /api/appointments/:id
 * @access Private
 * @middleware auth y authRoles
 * @validation validateUpdateAppointment
 * @return {Object} Mensaje de error o éxito
 */
router.put("/:id", authToken,  authRoles("admin", "employee", "doctor"), validateUpdateAppointment, updateAppointment);

/**
 * Actualizar el estado de un turno a check-in
 * 
 * Esto permite generar un evento que notifica al doctor
 * 
 * @route PATCH /api/appointments/:id/check-in
 * @middleware auth y authRoles
 * @return {Object} Mensaje de error o éxito
 */
router.patch("/:id/check-in", authToken, authRoles("admin", "employee", "doctor"), validateCheckIn, checkInAppointment);

/**
 * Registrar el envío del recordatorio por WhatsApp
 *
 * Solo turnos pendientes, confirmados o reprogramados que no empezaron. La fecha y hora las pone el servidor.
 * Genera el link de confirmación para el paciente; volver a enviar invalida el anterior.
 *
 * @route PATCH /api/appointments/:id/reminder
 * @access Private(admin, employee, doctor). Un doctor solo sobre sus turnos
 * @middleware auth y authRoles
 * @validation validateReminder
 * @return {Object} Turno con reminderSentAt y confirmationLink
 */
router.patch("/:id/reminder", authToken, authRoles("admin", "employee", "doctor"), validateReminder, markReminderSent);

/**
 * Actualizar el estado de un turno a llamado
 * 
 * Esto permite generar un evento que notifica al doctor
 * 
 * @route PATCH /api/appointments/:id/call
 * @middleware auth y authRoles
 * @return {Object} Mensaje de error o éxito
 */
router.patch("/:id/call",authToken,authRoles("admin", "doctor"),callAppointment);

/**
 * Actualizar el estado de un turno a finalizado
 * 
 * Guarda el odontograma del turno en el del paciente y genera un evento que notifica al doctor
 * 
 * @route PATCH /api/appointments/:id/finalize
 * @middleware auth y authRoles
 * @return {Object} Mensaje de error o éxito
 */
router.patch("/:id/finalize",authToken,authRoles("admin", "doctor"),finalizeAppointment);

/**
 * Actualizar el estado de un turno a finalizado
 * 
 * Esto permite generar un evento que notifica a recepcion
 * 
 * @route PATCH /api/appointments/:id/status
 * @middleware auth y authRoles
 * @return {Object} Mensaje de error o éxito
 */
router.patch("/:id/status",authToken,authRoles("admin", "employee"), validateChangeStatusAppointment, changeStatusAppointment);

/**
 * Obtener el odontograma de un turno
 * 
 * Separado de GET /:id porque son datos clínicos: solo admin y doctor.
 * 
 * @route GET /api/appointments/:id/odontogram
 * @access Private
 * @middleware auth y authRoles
 * @validation validateGetOdontogram
 * @return {Array} Odontograma del turno
 */
router.get("/:id/odontogram", authToken, authRoles("admin", "doctor"), validateGetOdontogram, getAppointmentOdontogram);

/**
 * Agregar, reemplazar o quitar un diente en el odontograma del turno
 * 
 * Solo mientras el turno está en consulta (called). El body trae el estado completo del diente:
 * si ya está en el turno se reemplaza, y si llega sin tratar se quita.
 * 
 * @route POST /api/appointments/:id/odontogram
 * @access Private
 * @middleware auth y authRoles
 * @validation validateUpsertTooth
 * @return {Array} Odontograma del turno
 */
router.post("/:id/odontogram", authToken, authRoles("admin", "doctor"), validateUpsertTooth, upsertAppointmentTooth);

export default router;
