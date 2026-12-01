import express from 'express';
import passport from 'passport';
import { authGoogle } from './google.auth.controller.js';
//impo { verificarJWT } from '../utils/middlewares.js';

const router = express.Router();

router.get('/google',
passport.authenticate('google', { scope: ['profile', 'email'], prompt: 'select_account' })
);

router.get('/google/callback',
// Si la cuenta de Google no está registrada, vuelve al login del front, igual que un usuario dado de baja en authGoogle
passport.authenticate('google', { session: false, failureRedirect: 'http://localhost:5173/login' }),
authGoogle
);

export default router;
