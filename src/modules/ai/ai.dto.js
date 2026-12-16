/** @typedef {import('./ai.tools.js').AIAction} AIAction */

/**
 * Clase que formatea la respuesta del módulo de IA.
 * Sale el texto, los tokens usados y, si se preparó un formulario, la acción para el front.
 * El motivo de corte y los datos del proveedor quedan adentro
 */
export class AIDTO {
    /**
     * @param {{ text: string, usage: { input: number, output: number }, action?: AIAction|null }} answer
     * @returns {{ text: string, usage: { input: number, output: number }, action?: AIAction }}
     */
    static toResponse({ text, usage, action }) {
        const response = {
            text,
            usage: { input: usage.input, output: usage.output },
        };
        // Sin acción la respuesta queda igual que antes: no se manda action: null
        if (action) {
            response.action = { open: action.open, values: action.values };
            if (action.display) response.action.display = action.display;
        }
        return response;
    }
}
