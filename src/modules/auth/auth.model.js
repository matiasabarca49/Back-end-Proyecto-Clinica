import mongoose from "mongoose";

// Un documento por refresh token emitido: es la fuente de verdad del refresh (Redis no se usa para esto).
// Se guarda solo el jti (claim del JWT), no el token: sin la firma no sirve para renovar la sesión
const refreshTokenSchema = new mongoose.Schema(
  {
    jti: {
      type: String,
      required: true,
      unique: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      index: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    // null mientras está vigente: se marca al rotarlo, en el logout y en la baja del usuario
    revokedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: { createdAt: "createdAt", updatedAt: false } },
);

// Mongo borra el documento cuando llega expiresAt. No es instantáneo (corre cada minuto aprox.):
// las consultas igual tienen que filtrar por expiresAt
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RefreshToken = mongoose.model("refresh_tokens", refreshTokenSchema);
