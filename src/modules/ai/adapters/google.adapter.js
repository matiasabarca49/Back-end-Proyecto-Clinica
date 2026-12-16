import { randomUUID } from 'node:crypto';
import { GoogleGenAI, ApiError, FinishReason } from '@google/genai';
import { AppError } from '../../../core/exceptions/index.js';

/** @typedef {import('../ai.gateway.js').AIRequest} AIRequest */
/** @typedef {import('../ai.gateway.js').AIResponse} AIResponse */
/** @typedef {import('../ai.gateway.js').AIMessage} AIMessage */
/** @typedef {import('../ai.gateway.js').AITool} AITool */

// Motivos de corte que significan que Google bloqueó la respuesta
const REFUSAL_REASONS = new Set([
    FinishReason.SAFETY,
    FinishReason.RECITATION,
    FinishReason.LANGUAGE,
    FinishReason.BLOCKLIST,
    FinishReason.PROHIBITED_CONTENT,
    FinishReason.SPII,
]);

/** @implements {import('../ai.gateway.js').AIAdapter} */
export default class GoogleAdapter {
    #client;

    constructor(apiKey, timeoutMs) {
        // timeoutMs corta la espera si Google no responde, así el candado no queda tomado de más.
        // Sin retryOptions el SDK no reintenta: cada llamada es una sola petición, la que cubre la reserva de cuota
        this.#client = new GoogleGenAI({ apiKey, httpOptions: { timeout: timeoutMs } });
    }

    /**
     * Pedir una respuesta a Gemini
     * @param {string} modelId Id del modelo configurado
     * @param {number} maxOutput Tope de tokens de salida (incluye los de razonamiento)
     * @param {AIRequest} request Instrucciones del sistema, mensajes y tools en formato neutro
     * @returns {Promise<AIResponse>} Texto o pedidos de tools, uso real y motivo de corte
     */
    async generate(modelId, maxOutput, { system, messages, tools }) {
        let response;
        try {
            response = await this.#client.models.generateContent({
                model: modelId,
                contents: toContents(messages),
                config: {
                    systemInstruction: system,
                    maxOutputTokens: maxOutput,
                    // Sin tools el SDK no manda el campo
                    tools: tools?.length ? [{ functionDeclarations: toFunctionDeclarations(tools) }] : undefined,
                    // Si no, el SDK reenvía la petición hasta terminar y cada reenvío consume tokens fuera de la reserva
                    automaticContinuation: false,
                },
            });
        } catch (err) {
            throw toAppError(err);
        }

        // Respuesta original del modelo: se devuelve sin tocar en la vuelta siguiente (lleva la firma de razonamiento)
        const content = response.candidates?.[0]?.content;
        const parts = content?.parts ?? [];

        // No se usa response.text: con partes que no son texto escribe un aviso por consola
        const text = parts.filter((part) => typeof part.text === 'string' && !part.thought)
            .map((part) => part.text)
            .join('');

        // Si Google no manda id, se genera uno para unir el pedido con su resultado
        const toolCalls = parts.filter((part) => part.functionCall)
            .map(({ functionCall: { id, name, args } }) => ({ id: id ?? randomUUID(), name, args: args ?? {} }));

        const { promptTokenCount = 0, candidatesTokenCount = 0, thoughtsTokenCount = 0 } = response.usageMetadata ?? {};
        return {
            text,
            // Google cobra el razonamiento como salida y lo descuenta de maxOutputTokens
            usage: { input: promptTokenCount, output: candidatesTokenCount + thoughtsTokenCount },
            // Pedir una tool no tiene un finishReason propio: se detecta por las partes functionCall
            stopReason: toolCalls.length ? 'tool_use' : toStopReason(response),
            toolCalls,
            providerData: content,
        };
    }
}

/**
 * Traducir las tools neutras a declaraciones de Gemini
 * @param {AITool[]} tools
 */
const toFunctionDeclarations = (tools) => tools.map(({ name, description, parameters }) => ({
    name,
    description,
    // JSON Schema estándar: no hace falta traducirlo al Schema propio de Google
    parametersJsonSchema: parameters,
}));

/**
 * Traducir los mensajes neutros al formato de Gemini
 * @param {AIMessage[]} messages
 */
const toContents = (messages) => {
    const contents = [];
    // Ids que mandó Google en el último pedido: solo esos se le devuelven (los generados acá no los conoce)
    let googleIds = new Set();

    for (const message of messages) {
        if (message.role === 'tool') {
            const part = {
                functionResponse: {
                    ...(googleIds.has(message.toolCallId) && { id: message.toolCallId }),
                    name: message.name,
                    response: message.result,
                },
            };
            // Los resultados de una misma vuelta van juntos en un solo mensaje del usuario
            const last = contents.at(-1);
            if (last?.parts.some((p) => p.functionResponse)) last.parts.push(part);
            else contents.push({ role: 'user', parts: [part] });
        } else if (message.role === 'assistant' && message.providerData) {
            // Tal cual llegó: Gemini 3 rechaza la vuelta si falta la firma de razonamiento
            contents.push(message.providerData);
            googleIds = new Set(message.providerData.parts
                .filter((p) => p.functionCall?.id)
                .map((p) => p.functionCall.id));
        } else {
            contents.push({ role: message.role === 'assistant' ? 'model' : 'user', parts: [{ text: message.content }] });
        }
    }
    return contents;
};

// Pregunta bloqueada (sin candidatos) o respuesta cortada por un filtro → refusal
const toStopReason = (response) => {
    if (response.promptFeedback?.blockReason) return 'refusal';

    const reason = response.candidates?.[0]?.finishReason;
    if (reason === FinishReason.STOP) return 'end';
    // CONTINUATION: llegó al tope de la petición sin terminar; con automaticContinuation apagado es un corte por largo
    if (reason === FinishReason.MAX_TOKENS || reason === FinishReason.CONTINUATION) return 'max_tokens';
    if (REFUSAL_REASONS.has(reason)) return 'refusal';
    return 'other';
};

// 429 y 5xx: Google caído o saturado (incluye el tope del plan gratuito). Timeout o red: no hubo respuesta.
// Cualquier otro 4xx: Google rechazó la petición (clave, modelo o formato), un problema de config y no del usuario
const toAppError = (err) => {
    if (err instanceof ApiError && err.status !== 429 && err.status < 500) {
        return new AppError(`El proveedor de IA rechazó la petición (${err.status})`, 502);
    }
    return new AppError('El proveedor de IA no está disponible, intente más tarde', 503);
};
