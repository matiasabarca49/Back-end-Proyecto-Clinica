import { PatientsService } from '../patient/index.js';
import { DoctorsService } from '../doctor/index.js';
import { AppointmentsService, slotsToRange, toHour } from '../appointment/index.js';
import { requiredEnvVars } from '../../config/env.config.js';
import { NotFoundError, ValidationError } from '../../core/exceptions/index.js';
import logger from '../../core/logger/logger.js';
import {
    QUERY_MIN_CHARS, QUERY_MAX_CHARS, QUERY_ERROR, readQuery, isValidId, isValidDate,
    PERSON_NAME_MIN_CHARS, PERSON_NAME_MAX_CHARS, PERSON_NAME_RULE, readPersonName, readStartMinutes,
} from './ai.validation.js';

/** @typedef {import('./ai.gateway.js').AITool} AITool */
/** @typedef {import('./ai.gateway.js').AIToolCall} AIToolCall */

/**
 * Formulario o botón que el front abre con valores iniciales para que el admin lo revise y lo confirme.
 * Lo arma el backend con datos de la base. El modelo nunca lo ve y nada se escribe en la base
 * @typedef {Object} AIAction
 * @property {'appointment_form'|'appointment_edit_form'|'patient_form'|'download_history_pdf'} open Qué abre el front (lista cerrada)
 * @property {Object} values Valores iniciales, con los mismos nombres que el body de
 *   POST /api/appointments (patientID, doctorID, date, slots), de PUT /api/appointments/:id
 *   (appointmentID, el turno a editar, más date, slots y doctorID) o de POST /api/patients (name, lastName).
 *   En download_history_pdf, patientID es el id de la URL de GET /api/patients/pdf/:id
 * @property {Object} [display] Textos para mostrar, sacados de la base: en appointment_form, appointment_edit_form
 *   y download_history_pdf
 *
 * Lo que devuelve runTool
 * @typedef {Object} ToolOutput
 * @property {Object} result Lo que ve el modelo: el resultado o { error }
 * @property {AIAction|null} action Borrador para el front: solo cuando una tool prepare_* salió bien
 */

const patientsService = new PatientsService();
const doctorsService = new DoctorsService();
const appointmentsService = new AppointmentsService();

// Pocos resultados: alcanza para responder y es lo único que sale de la base hacia el proveedor
const SEARCH_LIMIT = 5;
// Próximos turnos de un paciente: responde "¿qué turnos tiene?" sin mandar todo su historial al proveedor
const PATIENT_APPOINTMENTS_LIMIT = 10;
// Turnos de un doctor en un día: cubre una agenda completa y frena una respuesta enorme
const DOCTOR_DAY_LIMIT = 20;

/**
 * Fecha de hoy en la zona horaria de la clínica: el contenedor corre en UTC y desde las 21 h ya sería mañana
 * @returns {string} Fecha YYYY-MM-DD
 */
export const clinicToday = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: requiredEnvVars.CLINIC_TIMEZONE }).format(new Date());

/** @type {AITool} */
const searchPatientsTool = {
    name: 'search_patients',
    description: 'Busca pacientes de la clínica por nombre o apellido. '
        + `Devuelve hasta ${SEARCH_LIMIT} coincidencias, con id, nombre y apellido, y en total cuántas hay.`,
    parameters: {
        type: 'object',
        properties: {
            query: {
                type: 'string',
                description: 'Texto a buscar, por ejemplo un apellido, un nombre, nombre mas apellido o apellido mas nombre',
                minLength: QUERY_MIN_CHARS,
                maxLength: QUERY_MAX_CHARS,
            },
        },
        required: ['query'],
    },
};

/** @type {AITool} */
const searchDoctorsTool = {
    name: 'search_doctors',
    description: 'Busca doctores de la clínica por nombre o apellido. '
        + `Devuelve hasta ${SEARCH_LIMIT} coincidencias, con id, nombre y apellido, y en total cuántas hay.`,
    parameters: {
        type: 'object',
        properties: {
            query: {
                type: 'string',
                description: 'Texto a buscar, por ejemplo un apellido',
                minLength: QUERY_MIN_CHARS,
                maxLength: QUERY_MAX_CHARS,
            },
        },
        required: ['query'],
    },
};

/** @type {AITool} */
const patientAppointmentsTool = {
    name: 'get_patient_appointments',
    description: 'Devuelve los próximos turnos de un paciente desde una fecha, sin los cancelados, ordenados por fecha y hora. '
        + `Hasta ${PATIENT_APPOINTMENTS_LIMIT} turnos, y en total cuántos hay. Cada turno trae id, fecha, horario, doctor y estado.`,
    parameters: {
        type: 'object',
        properties: {
            patientId: { type: 'string', description: 'id del paciente, obtenido con search_patients' },
            from: { type: 'string', description: 'Fecha desde la que se buscan, YYYY-MM-DD. Por defecto, hoy' },
        },
        required: ['patientId'],
    },
};

/** @type {AITool} */
const doctorDayTool = {
    name: 'get_doctor_day',
    description: 'Devuelve los turnos de un doctor en un día, sin los cancelados, ordenados por hora. '
        + `Hasta ${DOCTOR_DAY_LIMIT} turnos, y en total cuántos hay. Cada turno trae id, fecha, horario, paciente y estado.`,
    parameters: {
        type: 'object',
        properties: {
            doctorId: { type: 'string', description: 'id del doctor, obtenido con search_doctors' },
            date: { type: 'string', description: 'Día a consultar, YYYY-MM-DD' },
        },
        required: ['doctorId', 'date'],
    },
};

/** @type {AITool} */
const doctorFreeSlotsTool = {
    name: 'get_doctor_free_slots',
    description: 'Devuelve los horarios libres de un doctor en un día, calculados con su horario de atención y sus turnos. '
        + 'status: available (hay lugar), full (todo ocupado) o closed (ese día no atiende).',
    parameters: {
        type: 'object',
        properties: {
            doctorId: { type: 'string', description: 'id del doctor, obtenido con search_doctors' },
            date: { type: 'string', description: 'Día a consultar, YYYY-MM-DD' },
        },
        required: ['doctorId', 'date'],
    },
};

/** @type {AITool} */
const doctorNearestFreeTool = {
    name: 'get_doctor_nearest_free',
    description: 'Devuelve el día más cercano, a partir de mañana, en que un doctor tiene horarios libres, y esos horarios.',
    parameters: {
        type: 'object',
        properties: {
            doctorId: { type: 'string', description: 'id del doctor, obtenido con search_doctors' },
        },
        required: ['doctorId'],
    },
};

/** @type {AITool} */
const preparePatientTool = {
    name: 'prepare_patient',
    description: 'Prepara el formulario de paciente nuevo con nombre y apellido, para que el admin lo complete y lo confirme. '
        + 'No crea el paciente. Usala solo si search_patients no lo encontró.',
    parameters: {
        type: 'object',
        properties: {
            name: { type: 'string', description: `Nombre del paciente, ${PERSON_NAME_RULE}`,
                minLength: PERSON_NAME_MIN_CHARS, maxLength: PERSON_NAME_MAX_CHARS },
            lastName: { type: 'string', description: `Apellido del paciente, ${PERSON_NAME_RULE}`,
                minLength: PERSON_NAME_MIN_CHARS, maxLength: PERSON_NAME_MAX_CHARS },
        },
        required: ['name', 'lastName'],
    },
};

/** @type {AITool} */
const prepareAppointmentTool = {
    name: 'prepare_appointment',
    description: 'Prepara el formulario de turno nuevo, para que el admin lo revise y lo confirme. No crea el turno. '
        + 'Comprueba que el paciente y el doctor existan y que el horario esté libre. '
        + 'Prepara un turno de la duración habitual del doctor; el admin puede ampliarlo en el formulario.',
    parameters: {
        type: 'object',
        properties: {
            patientId: { type: 'string', description: 'id del paciente, obtenido con search_patients' },
            doctorId: { type: 'string', description: 'id del doctor, obtenido con search_doctors' },
            date: { type: 'string', description: 'Día del turno, YYYY-MM-DD' },
            start: { type: 'string', description: 'Hora de inicio, HH:MM en formato 24 h (por ejemplo 10:00)' },
        },
        required: ['patientId', 'doctorId', 'date', 'start'],
    },
};

/** @type {AITool} */
const prepareAppointmentUpdateTool = {
    name: 'prepare_appointment_update',
    description: 'Prepara el formulario de edición de un turno existente, para que el admin revise el cambio y lo guarde. '
        + 'No modifica el turno. Permite cambiar el día, la hora de inicio y el doctor; el paciente no se cambia. '
        + 'Solo turnos pendientes o confirmados. Lo que no se indica queda como está. '
        + 'El turno conserva su duración; si cambia el doctor, se ajusta a la duración de los turnos de ese doctor. '
        + 'Comprueba que el nuevo horario esté libre.',
    parameters: {
        type: 'object',
        properties: {
            appointmentId: { type: 'string', description: 'id del turno, obtenido con get_patient_appointments o get_doctor_day' },
            date: { type: 'string', description: 'Día nuevo, YYYY-MM-DD. Omitir si no cambia' },
            start: { type: 'string', description: 'Hora de inicio nueva, HH:MM en formato 24 h (por ejemplo 10:00). Omitir si no cambia' },
            doctorId: { type: 'string', description: 'id del doctor nuevo, obtenido con search_doctors. Omitir si no cambia' },
        },
        required: ['appointmentId'],
    },
};

/** @type {AITool} */
const prepareHistoryPdfTool = {
    name: 'prepare_history_pdf',
    description: 'Prepara la descarga del PDF de la historia clínica de un paciente: el admin la descarga desde un botón. '
        + 'No genera ni envía el PDF.',
    parameters: {
        type: 'object',
        properties: {
            patientId: { type: 'string', description: 'id del paciente, obtenido con search_patients' },
        },
        required: ['patientId'],
    },
};

/**
 * Buscar pacientes y devolver solo id, nombre y apellido
 * @param {Object} args Argumentos del modelo, sin validar
 */
const searchPatients = async (args) => {
    const query = readQuery(args.query);
    if (!query) return { error: QUERY_ERROR };

    // Solo nombre y apellido: buscar por DNI o email permitiría adivinarlos probando de a partes
    const { docs, totalDocs } = await patientsService.searchByName(query, SEARCH_LIMIT);
    // Solo en desarrollo: cómo se llamó al service y cuántos coincidieron en total (antes del tope)
    logger.debug({ message: `IA search_patients → searchByName(${JSON.stringify(query)}, ${SEARCH_LIMIT}) | coincidencias: ${totalDocs} | devueltos: ${docs.length}` });
    // Proyección: el id sirve para pedir sus turnos; ni DNI, email, teléfono ni datos clínicos llegan al proveedor.
    // total: cuántos coinciden en la base, aunque se devuelvan menos
    return { patients: docs.map(({ id, name, lastName }) => ({ id, name, lastName })), total: totalDocs };
};

/**
 * Buscar doctores y devolver solo id, nombre y apellido
 * @param {Object} args Argumentos del modelo, sin validar
 */
const searchDoctors = async (args) => {
    const query = readQuery(args.query);
    if (!query) return { error: QUERY_ERROR };

    // Solo nombre y apellido, por la misma razón que en pacientes (ni DNI ni matrícula)
    const { docs, totalDocs } = await doctorsService.searchByName(query, SEARCH_LIMIT);
    return { doctors: docs.map(({ id, name, lastName }) => ({ id, name, lastName })), total: totalDocs };
};

/**
 * Próximos turnos de un paciente, con el doctor de cada uno
 * @param {Object} args Argumentos del modelo, sin validar
 */
const getPatientAppointments = async (args) => {
    if (!isValidId(args.patientId)) return { error: 'patientId debe ser el id de un paciente, obtenido con search_patients' };
    const from = args.from ?? clinicToday();
    if (!isValidDate(from)) return { error: 'from debe ser una fecha válida con formato YYYY-MM-DD' };

    // Sin este chequeo, un id inexistente respondería "sin turnos". Para la API un dado de baja no existe: mismo mensaje
    if (!await patientsService.findActiveById(args.patientId)) return { error: 'No existe un paciente con ese id' };

    const { docs, totalDocs } = await appointmentsService.findUpcomingByPatient(args.patientId, from, PATIENT_APPOINTMENTS_LIMIT);
    // Proyección: ni el tipo de turno (dato de salud), observaciones, odontograma ni datos de contacto del doctor.
    // id: para preparar la edición del turno
    return {
        appointments: docs.map(({ id, date, slots, duration, status, doctorID }) => ({
            id,
            date,
            time: slotsToRange(slots, duration),
            doctor: { name: doctorID.name, lastName: doctorID.lastName },
            status,
        })),
        total: totalDocs,
    };
};

/**
 * Turnos de un doctor en un día, con el paciente de cada uno
 * @param {Object} args Argumentos del modelo, sin validar
 */
const getDoctorDay = async (args) => {
    if (!isValidId(args.doctorId)) return { error: 'doctorId debe ser el id de un doctor, obtenido con search_doctors' };
    if (!isValidDate(args.date)) return { error: 'date debe ser una fecha válida con formato YYYY-MM-DD' };

    // Sin este chequeo, un id inexistente respondería "sin turnos". Para la API un dado de baja no existe: mismo mensaje
    if (!await doctorsService.findActiveById(args.doctorId)) return { error: 'No existe un doctor con ese id' };

    const { docs, totalDocs } = await appointmentsService.findDoctorDay(args.doctorId, args.date, DOCTOR_DAY_LIMIT);
    // Proyección: ni el tipo de turno (dato de salud), observaciones, odontograma ni DNI o contacto del paciente.
    // id: para preparar la edición del turno
    return {
        appointments: docs.map(({ id, date, slots, duration, status, patientID }) => ({
            id,
            date,
            time: slotsToRange(slots, duration),
            patient: { name: patientID.name, lastName: patientID.lastName },
            status,
        })),
        total: totalDocs,
    };
};

/**
 * Horarios libres de un doctor en un día (misma regla que la reserva y el calendario)
 * @param {Object} args Argumentos del modelo, sin validar
 * @param {Object} user Usuario autenticado: el service chequea que pueda ver esa disponibilidad
 */
const getDoctorFreeSlots = async (args, user) => {
    if (!isValidId(args.doctorId)) return { error: 'doctorId debe ser el id de un doctor, obtenido con search_doctors' };
    if (!isValidDate(args.date)) return { error: 'date debe ser una fecha válida con formato YYYY-MM-DD' };

    // El service lanza 404 con un doctor inexistente o dado de baja: se chequea antes para devolver { error }
    if (!await doctorsService.findActiveById(args.doctorId)) return { error: 'No existe un doctor con ese id' };

    const day = await appointmentsService.getAvailableAppointments(args.doctorId, args.date, user);
    // Sin libres puede ser día completo o día que no atiende: el status lo distingue para que el modelo no lo confunda
    const status = day.slots.length ? 'available' : day.occupiedSlots.length ? 'full' : 'closed';
    return {
        date: day.date,
        status,
        freeSlots: day.slots.map((slot) => slotsToRange([slot], day.duration)),
        total: day.slots.length,
    };
};

/**
 * Día más cercano con horarios libres de un doctor, desde mañana
 * @param {Object} args Argumentos del modelo, sin validar
 * @param {Object} user Usuario autenticado: el service chequea que pueda ver esa disponibilidad
 */
const getDoctorNearestFree = async (args, user) => {
    if (!isValidId(args.doctorId)) return { error: 'doctorId debe ser el id de un doctor, obtenido con search_doctors' };

    // Mismo chequeo previo: así el único 404 posible abajo es "no hay lugar"
    if (!await doctorsService.findActiveById(args.doctorId)) return { error: 'No existe un doctor con ese id' };

    try {
        const nearest = await appointmentsService.getNearestAppointments(args.doctorId, user);
        return { date: nearest.date, freeSlots: nearest.slotsText, total: nearest.slots.length };
    } catch (error) {
        // Sin lugar en el período de búsqueda: es una respuesta válida para el modelo, no una falla
        if (error instanceof NotFoundError) return { error: error.message };
        throw error;
    }
};

/**
 * Preparar el formulario de paciente nuevo. No escribe en la base: el admin lo completa y lo confirma en el front
 * @param {Object} args Argumentos del modelo, sin validar
 * @returns {Promise<AIAction|{ error: string }>}
 */
const preparePatient = async (args) => {
    const name = readPersonName(args.name);
    if (!name) return { error: `name debe tener ${PERSON_NAME_RULE}` };
    const lastName = readPersonName(args.lastName);
    if (!lastName) return { error: `lastName debe tener ${PERSON_NAME_RULE}` };

    // Solo nombre y apellido: DNI, contacto y demás datos los carga el admin y nunca pasan por el modelo
    return { open: 'patient_form', values: { name, lastName } };
};

/**
 * Preparar el formulario de turno nuevo, con 1 slot. No escribe en la base: el admin lo revisa y lo confirma en el front.
 * Vuelve a validar todo aunque el modelo ya haya consultado los horarios libres
 * @param {Object} args Argumentos del modelo, sin validar
 * @returns {Promise<AIAction|{ error: string }>}
 */
const prepareAppointment = async (args) => {
    if (!isValidId(args.patientId)) return { error: 'patientId debe ser el id de un paciente, obtenido con search_patients' };
    if (!isValidId(args.doctorId)) return { error: 'doctorId debe ser el id de un doctor, obtenido con search_doctors' };
    if (!isValidDate(args.date)) return { error: 'date debe ser una fecha válida con formato YYYY-MM-DD' };
    const start = readStartMinutes(args.start);
    if (start === null) return { error: 'start debe ser una hora con formato HH:MM, por ejemplo 10:00' };

    const values = { patientID: args.patientId, doctorID: args.doctorId, date: args.date, slots: [start] };
    let booking;
    try {
        // Las mismas reglas que POST /api/appointments: lo que se prepara, el endpoint lo acepta
        booking = await appointmentsService.checkBookable(values);
    } catch (error) {
        // No se puede reservar (no existe, dado de baja, inactivo, fuera de horario u ocupado): el modelo lo explica
        if (error instanceof NotFoundError || error instanceof ValidationError) return { error: error.message };
        throw error;
    }

    // display sale de la base, nunca de lo que escribió el modelo. typeAppointment, status, room
    // y observations no van: los completa el admin en el formulario
    return {
        open: 'appointment_form',
        values,
        display: {
            patient: `${booking.patient.name} ${booking.patient.lastName}`,
            doctor: `${booking.doctor.name} ${booking.doctor.lastName}`,
            start: toHour(start),
            end: toHour(start + booking.doctor.frequency),
        },
    };
};

/**
 * Preparar el formulario de edición de un turno: mover día, hora o doctor. No escribe en la base:
 * el admin revisa el cambio y lo guarda con PUT /api/appointments/:id.
 * Conserva la cantidad de slots del turno, consecutivos desde el inicio y con la frecuencia del doctor final:
 * lo mismo que guarda el PUT, que recalcula duration con esa frecuencia
 * @param {Object} args Argumentos del modelo, sin validar
 * @param {Object} user Usuario autenticado: findById chequea que pueda operar sobre el turno
 * @returns {Promise<AIAction|{ error: string }>}
 */
const prepareAppointmentUpdate = async (args, user) => {
    if (!isValidId(args.appointmentId)) {
        return { error: 'appointmentId debe ser el id de un turno, obtenido con get_patient_appointments o get_doctor_day' };
    }
    // Algunos modelos mandan null en vez de omitir el campo: los dos significan "no cambia"
    const newDate = args.date ?? null;
    const newStart = args.start ?? null;
    const doctorId = args.doctorId ?? null;
    if (newDate === null && newStart === null && doctorId === null) {
        return { error: 'Indicá al menos un cambio: date, start o doctorId' };
    }
    if (newDate !== null && !isValidDate(newDate)) return { error: 'date debe ser una fecha válida con formato YYYY-MM-DD' };
    const start = newStart === null ? null : readStartMinutes(newStart);
    if (newStart !== null && start === null) return { error: 'start debe ser una hora con formato HH:MM, por ejemplo 10:00' };
    if (doctorId !== null && !isValidId(doctorId)) {
        return { error: 'doctorId debe ser el id de un doctor, obtenido con search_doctors' };
    }

    let current;
    try {
        // Mismo método que GET /api/appointments/:id: trae el doctor (nombre y frecuencia) y el paciente populados
        current = await appointmentsService.findById(args.appointmentId, user);
    } catch (error) {
        if (error instanceof NotFoundError) return { error: 'No existe un turno con ese id' };
        throw error;
    }

    // Solo se mueven turnos pendientes o confirmados. El motivo de cada estado es para que el asistente se lo explique al admin
    const notEditableReasons = {
        waiting: 'el paciente ya está en la sala de espera',
        called: 'el paciente ya está en consulta',
        finalized: 'el turno ya fue finalizado',
        noshow: 'el turno quedó como ausente (el paciente no vino)',
        rescheduled: 'el turno ya fue reprogramado',
        canceled: 'el turno está cancelado',
    };
    if (current.status !== 'pending' && current.status !== 'confirmed') {
        const reason = notEditableReasons[current.status] ?? `está en estado ${current.status}`;
        return { error: `No se puede mover el turno: ${reason}. Solo se mueven turnos pendientes o confirmados` };
    }

    // Para la API un dado de baja no existe, pero el turno sí: se explica el motivo en vez de "no encontrado".
    // El paciente no se cambia; el doctor sí, así que solo frena si no viene uno nuevo
    if (current.patientID.active === false) {
        return { error: 'No se puede mover el turno: el paciente está dado de baja' };
    }
    if (doctorId === null && current.doctorID.active === false) {
        return { error: 'No se puede mover el turno con su doctor actual: el doctor está dado de baja. Se puede mover a otro doctor' };
    }

    // La frecuencia del doctor final arma los slots: con un doctor nuevo se lee antes de validar la reserva.
    // Para la API un dado de baja no existe: mismo mensaje que en las demás tools
    let doctorID = current.doctorID.id;
    let frequency = current.doctorID.frequency;
    if (doctorId !== null) {
        const doctor = await doctorsService.findActiveById(doctorId);
        if (!doctor) return { error: 'No existe un doctor con ese id' };
        doctorID = doctor.id;
        frequency = doctor.frequency;
    }

    // Lo que no vino se toma del turno actual. Misma cantidad de slots, consecutivos desde el inicio
    const date = newDate ?? current.date;
    const firstSlot = start ?? current.slots[0];
    const slots = Array.from({ length: current.slots.length }, (_, i) => firstSlot + i * frequency);

    const appointmentID = String(current.id);
    let booking;
    try {
        // Las mismas reglas que el PUT, ignorando al propio turno: moverlo dentro de su horario no choca consigo mismo
        booking = await appointmentsService.checkBookable(
            { doctorID, patientID: current.patientID.id, date, slots }, appointmentID
        );
    } catch (error) {
        // No se puede reservar (dado de baja, inactivo, fuera de horario u ocupado): el modelo lo explica
        if (error instanceof NotFoundError || error instanceof ValidationError) return { error: error.message };
        throw error;
    }

    // values: lo que el front pisa sobre el turno cargado con GET /api/appointments/:id (siempre los tres, aunque no cambien).
    // display sale de la base: si cambió el doctor, es el nuevo
    return {
        open: 'appointment_edit_form',
        values: { appointmentID, date, slots, doctorID },
        display: {
            patient: `${booking.patient.name} ${booking.patient.lastName}`,
            doctor: `${booking.doctor.name} ${booking.doctor.lastName}`,
            before: { date: current.date, start: toHour(current.slots[0]), end: toHour(current.slots.at(-1) + current.duration) },
            after: { date, start: toHour(firstSlot), end: toHour(slots.at(-1) + frequency) },
        },
    };
};

/**
 * Preparar el botón de descarga de la historia clínica. No genera el PDF: el front lo descarga
 * con GET /api/patients/pdf/:id, así que el PDF nunca pasa por el modelo ni por /chat
 * @param {Object} args Argumentos del modelo, sin validar
 * @returns {Promise<AIAction|{ error: string }>}
 */
const prepareHistoryPdf = async (args) => {
    if (!isValidId(args.patientId)) return { error: 'patientId debe ser el id de un paciente, obtenido con search_patients' };

    // Mismo chequeo y mismo orden que PatientsService.getPDF: sin el servicio configurado, el botón daría 503.
    // Es solo configuración: no llama al microservicio
    if (!requiredEnvVars.pdf) return { error: 'El servicio de PDF no está disponible' };

    // Para la API un dado de baja no existe: mismo mensaje que en las demás tools
    const patient = await patientsService.findActiveById(args.patientId);
    if (!patient) return { error: 'No existe un paciente con ese id' };

    // values y display salen de la base, nunca de lo que escribió el modelo: el id canónico, aunque el modelo
    // lo haya mandado en mayúsculas
    return {
        open: 'download_history_pdf',
        values: { patientID: String(patient._id) },
        display: { patient: `${patient.name} ${patient.lastName}` },
    };
};

// Lista blanca: solo se ejecuta lo que está en este mapa
const HANDLERS = {
    [searchPatientsTool.name]: searchPatients,
    [searchDoctorsTool.name]: searchDoctors,
    [patientAppointmentsTool.name]: getPatientAppointments,
    [doctorDayTool.name]: getDoctorDay,
    [doctorFreeSlotsTool.name]: getDoctorFreeSlots,
    [doctorNearestFreeTool.name]: getDoctorNearestFree,
};

// Tools que preparan un formulario: devuelven la AIAction o { error }.
// Al modelo nunca le llega la AIAction: runTool le responde { prepared: true }
const PREPARE_ACTION_HANDLERS = {
    [preparePatientTool.name]: preparePatient,
    [prepareAppointmentTool.name]: prepareAppointment,
    [prepareAppointmentUpdateTool.name]: prepareAppointmentUpdate,
    [prepareHistoryPdfTool.name]: prepareHistoryPdf,
};

/** Tools que se le ofrecen al modelo */
export const TOOLS = [searchPatientsTool, searchDoctorsTool, patientAppointmentsTool, doctorDayTool,
    doctorFreeSlotsTool, doctorNearestFreeTool, preparePatientTool, prepareAppointmentTool, prepareAppointmentUpdateTool,
    prepareHistoryPdfTool];

/**
 * Ejecutar una tool pedida por el modelo
 * @param {AIToolCall} toolCall Pedido del modelo
 * @param {Object} user Usuario autenticado
 * @returns {Promise<ToolOutput>} Resultado para el modelo (o { error }) y, si la tool preparó un formulario, su AIAction.
 *   Un fallo se le informa al modelo, no corta la petición
 */
export const runTool = async ({ name, args }, user) => {
    // Entre comillas y escapado: un nombre con saltos de línea no puede fabricar líneas falsas en el log
    const label = JSON.stringify(name);
    // hasOwn: que "constructor" o "toString" no pasen como tools válidas
    const isPrepare = Object.hasOwn(PREPARE_ACTION_HANDLERS, name);
    let result;
    let action = null;
    if (!isPrepare && !Object.hasOwn(HANDLERS, name)) {
        result = { error: `Tool desconocida: ${label}` };
    } else {
        try {
            const handler = isPrepare ? PREPARE_ACTION_HANDLERS[name] : HANDLERS[name];
            const output = await handler(args, user);
            // Google exige un objeto en functionResponse: otra cosa daría 400 y la pregunta terminaría en 502
            if (output === null || typeof output !== 'object' || Array.isArray(output)) {
                throw new Error('la tool no devolvió un objeto');
            }
            if (isPrepare && !output.error) {
                // El borrador va al front; al modelo solo le llega que quedó preparado
                action = output;
                result = { prepared: true };
            } else {
                result = output;
            }
        } catch (error) {
            // El detalle queda en el log: al modelo solo le llega un mensaje genérico
            logger.error({ message: `IA tool ${label} falló: ${error.message}` });
            result = { error: 'No se pudo ejecutar la tool' };
        }
    }

    // Solo en desarrollo (en prod el nivel es info). Muestra lo que ve el modelo, no la AIAction.
    // Todo dentro de message: el formato descarta los campos extra
    logger.debug({ message: `IA tool ${label} | args que pide el modelo: ${JSON.stringify(args)} | resultado tool: ${JSON.stringify(result)}` });
    return { result, action };
};
