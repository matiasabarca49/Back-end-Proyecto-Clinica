import { requiredEnvVars } from '../../config/env.config.js';
import { createAdapter } from './ai.factory.js';

const { AI_PROVIDER, AI_API_KEY, AI_MODEL, AI_MAX_OUTPUT } = requiredEnvVars;

// Espera máxima de cada llamada al proveedor. También fija la duración del candado (ai.helpers.js)
export const MODEL_CALL_TIMEOUT_MS = 30_000;

/**
 * Contrato neutro entre el módulo de IA y los proveedores.
 * Fuera de adapters/ nadie conoce el formato de un SDK: todo se habla en estos tipos.
 *
 * Tool que el modelo puede pedir. El modelo no la ejecuta: la pide y el backend la corre.
 * @typedef {Object} AITool
 * @property {string} name Nombre único (letras, números y guiones bajos)
 * @property {string} description Qué hace: el modelo la usa para decidir cuándo pedirla
 * @property {Object} parameters Argumentos en JSON Schema (type: 'object')
 *
 * Pedido de tool hecho por el modelo
 * @typedef {Object} AIToolCall
 * @property {string} id Une el pedido con su resultado (lo genera el adapter si el proveedor no lo manda)
 * @property {string} name Nombre de la tool pedida
 * @property {Object} args Argumentos tal como los mandó el modelo: sin validar
 *
 * Mensajes de la conversación:
 *   user: pregunta del usuario.
 *   assistant: respuesta del modelo; si pidió tools, trae toolCalls y providerData.
 *   tool: resultado de un pedido, uno por cada toolCall. Solo existen durante la petición: no se guardan.
 * @typedef {{ role: 'user', content: string }} AIUserMessage
 * @typedef {Object} AIAssistantMessage
 * @property {'assistant'} role
 * @property {string} content
 * @property {AIToolCall[]} [toolCalls]
 * @property {unknown} [providerData] Respuesta original del proveedor, que se reenvía sin tocar
 *   (Gemini 3 exige devolver su firma de razonamiento). Opaca: solo la lee el adapter que la creó
 * @typedef {Object} AIToolMessage
 * @property {'tool'} role
 * @property {string} toolCallId Id del AIToolCall que responde
 * @property {string} name Nombre de la tool (algunos proveedores lo exigen)
 * @property {Object} result Objeto JSON: el resultado o { error }
 * @typedef {AIUserMessage|AIAssistantMessage|AIToolMessage} AIMessage
 *
 * @typedef {Object} AIRequest
 * @property {string} system Instrucciones del sistema
 * @property {AIMessage[]} messages
 * @property {AITool[]} [tools] Tools que el modelo puede pedir; sin tools, solo responde texto
 *
 * Motivo de corte común a todos los proveedores:
 *   end: terminó normalmente. max_tokens: cortado por el tope de salida.
 *   tool_use: pidió tools y espera sus resultados.
 *   refusal: el proveedor bloqueó la pregunta o la respuesta. other: cualquier otro corte.
 * @typedef {'end'|'max_tokens'|'tool_use'|'refusal'|'other'} AIStopReason
 *
 * @typedef {Object} AIResponse
 * @property {string} text
 * @property {{ input: number, output: number }} usage Tokens reales cobrados por el proveedor
 * @property {AIStopReason} stopReason
 * @property {AIToolCall[]} toolCalls Pedidos de tools; [] si no pidió ninguna
 * @property {unknown} [providerData] Se copia al mensaje assistant para la vuelta siguiente
 *
 * Un adapter por proveedor. Se crea con (apiKey, timeoutMs) y corta cada llamada que pase timeoutMs.
 * generate lanza AppError 503 si el proveedor no está disponible
 * (caído, saturado, timeout) y 502 si rechaza la petición (clave, modelo o formato inválidos).
 * @typedef {Object} AIAdapter
 * @property {(modelId: string, maxOutput: number, request: AIRequest) => Promise<AIResponse>} generate
 */

export default class AIGateway {
    #adapter;

    constructor() {
        // env.config ya validó el proveedor: si su lista y la fábrica no coinciden, falla al arrancar
        this.#adapter = createAdapter(AI_PROVIDER, AI_API_KEY, MODEL_CALL_TIMEOUT_MS);
    }

    // La cuota reserva este tope completo antes de llamar al modelo
    get maxOutput() {
        return AI_MAX_OUTPUT;
    }

    /**
     * Pedir una respuesta al modelo configurado
     * @param {AIRequest} request Instrucciones del sistema, mensajes y tools en formato neutro
     * @returns {Promise<AIResponse>} Texto o pedidos de tools, uso real y motivo de corte
     */
    generate(request) {
        // El modelo y el tope de salida los fija la config: el que pregunta no los elige
        return this.#adapter.generate(AI_MODEL, AI_MAX_OUTPUT, request);
    }
}
