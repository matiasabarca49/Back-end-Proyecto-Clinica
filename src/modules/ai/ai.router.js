import express from 'express';
import { chat, resetConversation } from './ai.controller.js';
import { authToken, authRoles } from '../../middlewares/auth.middlewares.js';
import { aiChatLimit } from '../../middlewares/rateLimit.middleware.js';
import { validateChat } from './ai.validation.js';

const router = express.Router();

/**
 * Responde una pregunta con el modelo de IA configurado
 *
 * @route POST /api/ai/chat
 * @access Private (Admin)
 * @middleware auth, authRoles, validateChat y aiChatLimit
 * @return {Object} Texto de la respuesta y tokens usados
 */
router.post("/chat", authToken, authRoles("admin"), validateChat, aiChatLimit, chat);

/**
 * Borra la conversación del usuario (botón "Nueva consulta")
 *
 * @route DELETE /api/ai/conversation
 * @access Private (Admin)
 * @middleware auth y authRoles
 * @return {void} 204 sin cuerpo
 */
router.delete("/conversation", authToken, authRoles("admin"), resetConversation);

export default router;
