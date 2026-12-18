#!/usr/bin/env node
// Carga datos de prueba: 3 doctores, 30 pacientes y sus turnos desde el primer día del mes actual
// hasta el último día del segundo mes siguiente (3 meses).
// - Días pasados: agenda completa, con turnos cerrados (finalized, y algunos noshow y canceled).
// - Desde hoy: agenda con huecos libres, turnos pending o confirmed.
// Uso: NODE_ENV=development node scripts/seed-appointments.js

// Primero la configuración: carga el .env que usa mongoDB.config.js al importarse
import '../src/config/env.config.js';
import mongoManager from '../src/config/mongoDB.config.js';
import logger from '../src/core/logger/logger.js';
import { UsersService } from '../src/modules/user/index.js';
import { PatientsService } from '../src/modules/patient/index.js';
// Los turnos se insertan con el modelo y no con AppointmentsService.create, para no enviar
// un email de confirmación por turno. Los slots salen de la misma grilla que usan las reglas de reserva
import { Appointment } from '../src/modules/appointment/appointment.model.js';
import { addDays, getDaySchedule, getDaySlots } from '../src/modules/appointment/appointment.helpers.js';
import { getTodaySTR } from '../src/utils/dates.helper.js';

const usersService = new UsersService();
const patientsService = new PatientsService();

const DOCTOR_PASSWORD = 'Doctor1234!';
const PATIENTS_PER_DOCTOR = 10;
// Proporción de slots que quedan libres desde hoy en adelante
const FREE_SLOT_RATE = 0.3;

const fullDay = { start: '09:00', end: '18:00' };
const afternoon = { start: '14:00', end: '20:00' };

const DOCTORS = [
    {
        name: 'Laura', lastName: 'Fernández', email: 'laura.fernandez@seed.clinica.test',
        dni: '30000001', phone: '1150000001', professionalLicense: 'MP-SEED-001',
        color: '#4f9dde', frequency: 30,
        schedules: { monday: fullDay, tuesday: fullDay, wednesday: fullDay, thursday: fullDay, friday: fullDay, saturday: fullDay },
    },
    {
        name: 'Martín', lastName: 'Gómez', email: 'martin.gomez@seed.clinica.test',
        dni: '30000002', phone: '1150000002', professionalLicense: 'MP-SEED-002',
        color: '#5cb85c', frequency: 30,
        schedules: { monday: fullDay, tuesday: fullDay, wednesday: fullDay, thursday: fullDay, friday: fullDay, saturday: fullDay },
    },
    // Horario distinto: turno tarde de lunes a viernes, sábado corto y turnos de 20 minutos
    {
        name: 'Sofía', lastName: 'Ruiz', email: 'sofia.ruiz@seed.clinica.test',
        dni: '30000003', phone: '1150000003', professionalLicense: 'MP-SEED-003',
        color: '#e8a33d', frequency: 20,
        schedules: { monday: afternoon, tuesday: afternoon, wednesday: afternoon, thursday: afternoon, friday: afternoon, saturday: { start: '09:00', end: '13:00' } },
    },
];

const FIRST_NAMES = ['Juan', 'María', 'Carlos', 'Ana', 'Diego', 'Lucía', 'Pablo', 'Valeria', 'Jorge', 'Camila'];
const LAST_NAMES = ['Pérez', 'López', 'Díaz', 'Romero', 'Sosa', 'Torres', 'Álvarez', 'Benítez', 'Acosta', 'Medina'];
const TYPES = ['consulta', 'control', 'tratamiento', 'cirugia'];

const pick = (list) => list[Math.floor(Math.random() * list.length)];

// Días pasados: la mayoría atendidos, algunos ausentes o cancelados
const pastStatus = () => {
    const n = Math.random();
    if (n < 0.8) return 'finalized';
    return n < 0.9 ? 'noshow' : 'canceled';
};

/**
 * Turnos de un doctor en el rango, recorriendo su grilla día por día
 * @param {Object} doctor Usuario doctor creado (su id es el de la ficha del doctor)
 * @param {Object} doctorData Datos del doctor (horarios y frecuencia)
 * @param {Array} patients Pacientes del doctor
 * @param {String} from Fecha inicial YYYY-MM-DD
 * @param {String} to Fecha final YYYY-MM-DD
 * @param {String} today Fecha de hoy YYYY-MM-DD
 * @returns {Array} Turnos listos para insertar
 */
const buildAppointments = (doctor, doctorData, patients, from, to, today) => {
    const appointments = [];
    let patientIndex = 0;

    for (let date = from; date <= to; date = addDays(date, 1)) {
        // El domingo no tiene horario: no se atiende
        const schedule = getDaySchedule(doctorData.schedules, date);
        if (!schedule) continue;

        const daySlots = getDaySlots(schedule, doctorData.frequency);
        const isPast = date < today;

        let i = 0;
        while (i < daySlots.length) {
            if (!isPast && Math.random() < FREE_SLOT_RATE) {
                i++;
                continue;
            }

            // Una cirugía ocupa dos slots consecutivos si entran en el día
            const typeAppointment = pick(TYPES);
            const size = typeAppointment === 'cirugia' && i + 1 < daySlots.length ? 2 : 1;

            // Cada doctor rota sus propios pacientes: un paciente nunca tiene dos turnos superpuestos
            appointments.push({
                date,
                slots: daySlots.slice(i, i + size),
                duration: doctorData.frequency,
                typeAppointment,
                doctorID: doctor.id,
                patientID: patients[patientIndex++ % patients.length].id,
                status: isPast ? pastStatus() : pick(['pending', 'confirmed']),
            });
            i += size;
        }
    }
    return appointments;
};

const run = async () => {
    await mongoManager.connect();

    // Los emails son únicos: si el primer doctor ya existe, el script ya se corrió
    if (await usersService.findUserByEmail(DOCTORS[0].email)) {
        logger.warn(`Los datos de prueba ya están cargados (existe ${DOCTORS[0].email}). No se cargó nada.`);
        return;
    }

    const today = getTodaySTR();
    const [year, month] = today.split('-').map(Number);
    const from = `${today.slice(0, 7)}-01`;
    // Día 0 del mes siguiente al rango = último día del segundo mes después del actual
    const to = new Date(Date.UTC(year, month + 2, 0)).toISOString().split('T')[0];

    let total = 0;
    for (const [d, doctorData] of DOCTORS.entries()) {
        // create modifica el objeto (hashea la contraseña): se le pasa una copia
        const doctor = await usersService.create({ ...doctorData, password: DOCTOR_PASSWORD, rol: 'doctor' });

        const patients = [];
        for (let p = 0; p < PATIENTS_PER_DOCTOR; p++) {
            const n = d * PATIENTS_PER_DOCTOR + p + 1;
            const patient = await patientsService.create({
                name: FIRST_NAMES[p],
                lastName: LAST_NAMES[(p + d * 3) % LAST_NAMES.length],
                birth: `${1960 + n}-0${(n % 9) + 1}-15`,
                typeDNI: 'DNI',
                dni: String(40000000 + n),
                sex: p % 2 === 0 ? 'male' : 'female',
                address: `Calle Falsa ${100 + n}`,
                phone: `+54911600000${String(n).padStart(2, '0')}`,
                // example.com y no .test: el microservicio de PDF rechaza los dominios de uso especial
                email: `paciente${n}@example.com`,
                medicalCoverage: pick(['OSDE', 'Swiss Medical', 'Particular']),
                nAffiliate: `AF-${1000 + n}`,
                idDoctor: doctor.id,
            }, { rol: 'admin' });
            patients.push(patient);
        }

        const appointments = buildAppointments(doctor, doctorData, patients, from, to, today);
        await Appointment.insertMany(appointments);
        total += appointments.length;

        logger.info(`Dr/a. ${doctorData.name} ${doctorData.lastName} (${doctorData.email}): ${patients.length} pacientes, ${appointments.length} turnos`);
    }

    logger.info(`Datos de prueba cargados del ${from} al ${to}: ${total} turnos. Contraseña de los doctores: ${DOCTOR_PASSWORD}`);
};

try {
    await run();
    await mongoManager.disconnect();
    // Los services abren conexiones a Redis al importarse: se sale explícitamente, como create-admin
    process.exit(0);
} catch (error) {
    logger.error({ message: 'Error al cargar los datos de prueba', error: error.message, stack: error.stack });
    await mongoManager.disconnect();
    process.exit(1);
}
