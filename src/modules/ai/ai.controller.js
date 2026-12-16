import AIService from './ai.service.js';
const aiService = new AIService();

/**
 * Endpoint que responde una pregunta con el modelo de IA configurado, dentro de la conversación del usuario
 * Body: { message }
 * Respuesta:
 *        200: retorna un JSON con estado, texto de la respuesta y tokens usados
 *        409: Error. El usuario ya tiene una pregunta en curso o la conversación llegó al máximo
 *        502/503: Error. El proveedor de IA rechazó la petición o no está disponible, o Redis no responde
 */
export const chat = async (req, res, next) => {
    try {
        const answer = await aiService.ask(req.body.message, req.user);
        return res.status(200).json({ success: true, data: answer });
    } catch (error) {
        next(error);
    }
};

/**
 * Endpoint que borra la conversación del usuario para empezar una nueva consulta
 * Respuesta:
 *        204: conversación borrada (o no había ninguna)
 *        409: Error. El usuario tiene una pregunta en curso
 *        503: Error. Redis no responde
 */
export const resetConversation = async (req, res, next) => {
    try {
        await aiService.resetConversation(req.user);
        return res.sendStatus(204);
    } catch (error) {
        next(error);
    }
};
