import jwt from 'jsonwebtoken';
import { generateTokens, isSignedAccessToken } from '../../../src/core/services/jwt.service.js';

// Filtro del handshake de Socket.IO: sin un access token firmado por el servidor no se crea la conexión.
// Un vencido reciente tiene que pasar: el front solo refresca la sesión si io.use le responde TOKEN_EXPIRED

describe('isSignedAccessToken', () => {
  const user = { id: '507f1f77bcf86cd799439011', email: 'test@test.com', rol: 'employee' };
  const expiredAgo = (seconds) =>
    jwt.sign({ ...user, type: 'access', exp: Math.floor(Date.now() / 1000) - seconds }, process.env.SECRET_SESSIONS);

  it('acepta un access token vencido mientras el refresh todavía sirve (7 días)', () => {
    expect(isSignedAccessToken(expiredAgo(60 * 60))).toBe(true);
  });

  it('rechaza uno vencido hace más de 7 días: el front ya no puede refrescar', () => {
    expect(isSignedAccessToken(expiredAgo(8 * 24 * 60 * 60))).toBe(false);
  });

  it('rechaza lo que no es un access token del servidor', () => {
    const { refreshToken } = generateTokens(user, 'jti-de-prueba');
    const forged = jwt.sign({ ...user, type: 'access' }, 'otra-clave', { expiresIn: '30m' });

    expect(isSignedAccessToken(refreshToken)).toBe(false);
    expect(isSignedAccessToken(forged)).toBe(false);
    expect(isSignedAccessToken(undefined)).toBe(false);
  });
});
