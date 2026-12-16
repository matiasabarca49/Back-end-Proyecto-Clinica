import GoogleAdapter from './adapters/google.adapter.js';

/** @typedef {import('./ai.gateway.js').AIAdapter} AIAdapter */

// Proveedores disponibles: sumar uno es agregar su adapter a este mapa
const ADAPTERS = {
    google: GoogleAdapter,
};

/**
 * Crear el adapter del proveedor configurado
 * @param {string} provider Nombre del proveedor (AI_PROVIDER)
 * @param {string} apiKey Clave del proveedor (AI_API_KEY)
 * @param {number} timeoutMs Espera máxima de cada llamada al proveedor
 * @returns {AIAdapter} Adapter listo para llamar a generate
 */
export const createAdapter = (provider, apiKey, timeoutMs) => {
    // hasOwn: que "constructor" o "toString" no pasen como proveedores válidos
    if (!Object.hasOwn(ADAPTERS, provider)) {
        throw new Error(`AI_PROVIDER inválido: "${provider}". Valores posibles: ${Object.keys(ADAPTERS).join(', ')}`);
    }
    return new ADAPTERS[provider](apiKey, timeoutMs);
};
