import crypto from "node:crypto";
import { requiredEnvVars } from "../../config/env.config.js";

// Horarios de los turnos
//
// Cada slot es el minuto del día en que empieza (14:00 → 840). Así un turno guardado no cambia
// de hora aunque después cambien el horario o la frecuencia del médico.

// Ordenados según getUTCDay(). El domingo no tiene horario en el modelo del médico: no se atiende
const WEEK_DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

const pad = (num) => num.toString().padStart(2, "0");

// "9:00" o "09:00" → 540
const toMinutes = (hour) => {
  const [h, m] = hour.split(":").map(Number);
  return h * 60 + m;
};

// 540 → "09:00"
export const toHour = (minutes) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

/**
 * Horario del médico para una fecha
 * @param {Object} schedules Horarios del médico por día de la semana
 * @param {String} date Fecha YYYY-MM-DD
 * @returns {Object|null} { start, end } del día, o null si ese día no atiende
 */
export const getDaySchedule = (schedules, date) => {
  // En UTC: date no tiene zona horaria y el día de la semana no debe depender de la del servidor
  const weekDay = WEEK_DAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
  return schedules?.[weekDay] ?? null;
};

/**
 * Sumar días a una fecha
 * @param {String} date Fecha YYYY-MM-DD
 * @param {Number} days Días a sumar
 * @returns {String} Fecha YYYY-MM-DD
 */
export const addDays = (date, days) => {
  // En UTC para que el cambio de horario o la zona del servidor no salteen ni repitan días
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().split("T")[0];
};

/**
 * Slots de un día: desde el inicio del horario, de a una frecuencia, sin pasarse del cierre
 * @param {Object} schedule Horario del día { start, end }, formato H:MM o HH:MM
 * @param {Number} frequency Duración de cada slot en minutos
 * @returns {Number[]} Minuto del día en que empieza cada slot
 */
export const getDaySlots = (schedule, frequency) => {
  const slots = [];
  const end = toMinutes(schedule.end);
  for (let slot = toMinutes(schedule.start); slot + frequency <= end; slot += frequency) {
    slots.push(slot);
  }
  return slots;
};

/**
 * Saber si un turno se superpone con un rango horario
 *
 * Compara rangos y no slots iguales: un turno reservado con otra duración (antes de un cambio de
 * frecuencia del doctor) puede superponerse sin empezar a la misma hora.
 *
 * @param {Object} appointment Turno { slots, duration }
 * @param {Number} start Minuto del día en que empieza el rango
 * @param {Number} end Minuto del día en que termina el rango (no incluido)
 * @returns {Boolean}
 */
export const appointmentOverlaps = (appointment, start, end) =>
  Math.min(...appointment.slots) < end && start < Math.max(...appointment.slots) + appointment.duration;

/**
 * Horario de un turno: desde el inicio del primer slot hasta el fin del último
 * @param {Number[]} slots Slots consecutivos del turno
 * @param {Number} duration Duración de cada slot en minutos
 * @returns {String} Ej: "14:00 - 15:00"
 */
export const slotsToRange = (slots, duration) => {
  const start = Math.min(...slots);
  const end = Math.max(...slots) + duration;
  return `${toHour(start)} - ${toHour(end)}`;
};

// Link de confirmación del turno
//
// El backend genera un token por envío del recordatorio y guarda su hash en el turno (confirmTokenHash),
// con el vencimiento y el cierre. Reenviar pisa el hash; reprogramar o cambiar de paciente o de doctor
// lo borra: en los dos casos los links anteriores dejan de servir.

// Se guarda el hash: quien lea la base no obtiene links válidos
export const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

/**
 * Segundos que faltan para que empiece el turno, en la hora de la clínica
 * @param {String} date Fecha del turno YYYY-MM-DD
 * @param {Number[]} slots Slots del turno
 * @returns {Number} Segundos; 0 o menos si el turno ya empezó
 */
export const getSecondsToAppointmentStart = (date, slots) => {
  // La clínica está en UTC-3 sin horario de verano. Los contenedores corren en UTC:
  // la hora del turno se interpreta explícitamente en la de la clínica
  const CLINIC_UTC_OFFSET = "-03:00";

  const start = new Date(`${date}T${toHour(Math.min(...slots))}:00${CLINIC_UTC_OFFSET}`);
  return Math.floor((start.getTime() - Date.now()) / 1000);
};

// Token del link: va solo en el link, nunca se guarda en claro
export const createConfirmationToken = () => crypto.randomBytes(32).toString("base64url");

// El link apunta al front. El token va después del #: el navegador no lo envía a ningún servidor
export const buildConfirmationLink = (token) => `${requiredEnvVars.ORIGIN_FRONTEND}/turno#${token}`;
