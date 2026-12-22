# Arquitectura del Sistema

## 1. Introducción

Este proyecto corresponde a un **Sistema de Gestión para Clínica Odontológica**, cuyo objetivo es administrar información relacionada con pacientes, doctores, turnos e historias clínicas odontológicas.

El sistema fue diseñado utilizando una **arquitectura monolítica modular**, organizada por funcionalidades (**feature-based**) y estructurada internamente mediante una **arquitectura por capas**. Este enfoque permite mantener una clara separación de responsabilidades, favoreciendo la escalabilidad, la mantenibilidad y la evolución del sistema sin incrementar la complejidad arquitectónica.


---

## 2. Arquitectura General

El sistema utiliza una arquitectura basada en un **backend monolítico** desarrollado con **Node.js + Express**, complementado por un **microservicio independiente** desarrollado con **Python + FastAPI** para la generación de documentos PDF.

El backend principal concentra la lógica de negocio, autenticación, gestión de pacientes, profesionales, turnos e historias clínicas.

El microservicio de PDFs tiene una responsabilidad específica: recibir la información del paciente y generar la historia clínica en formato PDF.

La comunicación entre ambos servicios se realiza mediante **HTTP**.

### Flujo general

```text
Frontend (React)
        │
        ▼
Backend API (Node.js + Express)
        │
        ├──────────────► MongoDB
        │
        ├──────────────► Redis
        │
        └── HTTP ──────► PDF Service (FastAPI)
                              
```

---

## 3. Arquitectura Feature-Based

La API principal adopta una arquitectura **feature-based**, donde cada funcionalidad del sistema se encapsula en un módulo independiente. Cada módulo agrupa todos los componentes necesarios para implementar una característica específica del negocio, favoreciendo la cohesión, el desacoplamiento y la escalabilidad de la aplicación.

Internamente, cada módulo se organiza siguiendo una **arquitectura por capas**, donde cada capa posee una responsabilidad bien definida:

```text
Routes → Controller → Service → Repository → Model → Database
```

Los componentes compartidos que no pertenecen a una funcionalidad específica, como el sistema de caché, colas, sockets, correo electrónico, servicios genéricos y demás infraestructura, se ubican en la carpeta `core`, permitiendo que los módulos permanezcan enfocados exclusivamente en la lógica del negocio.

### 3.1 Responsabilidades de cada capa

#### 3.1.1 - Controller

Responsabilidades:

- recibir solicitudes HTTP
- validar datos de entrada
- invocar la lógica de negocio
- devolver respuestas al cliente

Los controladores no contienen lógica de negocio.

---

#### 3.1.2 - Service

Responsabilidades:

- implementar la lógica de negocio del sistema
- coordinar operaciones entre distintos componentes
- aplicar reglas del dominio

Esta capa actúa como intermediaria entre los controladores y el acceso a datos.

---

#### 3.1.3 - Repository

Responsabilidades:

- encapsular el acceso a la base de datos
- ejecutar consultas
- interactuar con los modelos de persistencia

Esto permite aislar la lógica de acceso a datos del resto del sistema.

---

#### 3.1.4 - Model

Los modelos representan las **entidades del sistema** y definen la estructura de los datos almacenados en la base de datos.

Los modelos se definen utilizando **Mongoose**, permitiendo mapear documentos de MongoDB a objetos de JavaScript.

---

#### 3.1.5 - DTO (Data Transfer Object)

Los **DTO** se utilizan para definir las estructuras de datos que se envían o reciben a través de la API.

Su uso permite:

- evitar exponer directamente los modelos de base de datos
- controlar qué información se envía al cliente
- mantener separación entre capa de persistencia y capa de presentación.

---

### 3.2 - Persistencia de Datos

El sistema utiliza **MongoDB** como base de datos.

Características:

- base de datos NoSQL documental
- almacenamiento basado en documentos JSON
- flexible para representar estructuras complejas como historias clínicas odontológicas

La comunicación con la base de datos se realiza mediante ODM **Mongoose**.

### 3.3 - Redis

Redis guarda estado que comparten las dos instancias y que puede perderse sin romper nada: sesiones,
códigos 2FA, caché, contadores de rate limit, la conversación de la IA y la cola de emails. La fuente
de verdad es siempre MongoDB.

| Clave | Tipo | Vence | Feature | Qué guarda |
|---|---|---|---|---|
| `session:<userId>` | string | 7 días | auth | `'true'`: sesión activa. Sin ella el access token no sirve (401). Ver [sesiones](#sesiones-redis-como-caché-y-mongodb-como-fuente-de-verdad) |
| `2fa:<userId>` | hash | 5 min | auth | `{ code, attempts }`: código del login con 2FA e intentos hechos |
| `appointments:<YYYY-MM-DD>` | string (JSON) | 10 min | appointment | Caché de `/appointments/today` (`CacheService`) |
| `rl:<entorno>:<limiter>:<clave>` | contador | La ventana del limiter (15 min, 1 h o 24 h) | rate limiters | Pedidos dentro de la ventana. `<clave>` es la IP, el email o el id del usuario, según el limiter |
| `ai:conv:<entorno>:<userId>` | string (JSON) | 30 min sin actividad | ai | Historial de la conversación: preguntas y respuestas finales. Ver [Módulo de IA](ia.md#31-mensajes-historial-y-formato-por-proveedor) |
| `ai:lock:<entorno>:<userId>` | string | `AI_MAX_MODEL_CALLS` × 30 s + 30 s | ai | Marca de pregunta en curso (una por usuario) |
| `bull:emailQueue:*` | varias (BullMQ) | Completados: al instante. Fallidos: 1 h | cola de emails | Jobs de email: destinatario, asunto y HTML |

- Los limiters son: `general`, `login`, `login-account`, `2fa-code`, `2fa-code-daily`, `2fa-ip`, `reset-password`,
  `change-password`, `forgot-password`, `forgot-password-account`, `refresh-token`, `appointment-confirmation` y `ai-chat`.
- `<entorno>` es `NODE_ENV`: los tests y el servidor de desarrollo usan el mismo Redis local. `session:`, `2fa:` y
  `appointments:` no lo llevan.
- Ya no se usan: `refreshToken:*` (los refresh tokens están en MongoDB) y `appointment:confirm:*` (el link de
  confirmación se guarda en el turno). Si aparecen en un Redis viejo, se pueden borrar.

---

## 4. Autenticación y Seguridad

El sistema utiliza **JWT (JSON Web Tokens)** para autenticación de usuarios. Para ello se mantienen dos tokens. El token de Acceso y el de refresco.

A su vez se implementó rotación de tokens. En cada refresco se crean ambos tokens nuevamente.

Duracion:
* refreshToken: 7 días
* accessToken: 30 min

Proceso:

1. El usuario envía sus credenciales al endpoint de login
2. El servidor valida las credenciales
3. Se genera un token JWT de acceso y otro de refresco. El refresco se registra en MongoDB y se crea la sesión en Redis
4. Los tokens se almacenan en una cookie segura
5. En cada request posterior el servidor valida el token para autorizar el acceso a recursos protegidos
6. El usuario puede solicitar un nuevo token de acceso siempre y cuando el token de refresco sea válido.

### Sesiones: Redis como caché y MongoDB como fuente de verdad

**Redis guarda la sesión activa** de cada usuario: `session:<userId>`, con TTL de 7 días (lo que dura
la sesión, igual que el refresh token). Es una por usuario, no por dispositivo. Un JWT no se puede
anular antes de su vencimiento: esta clave es la que permite cortar la sesión antes de tiempo
(logout o baja).

**Verificación de cada request** (`authToken` y el `io.use` de Socket.IO, ambos con `verifyAccessToken`):

1. Se verifican la firma y el vencimiento del access token. Si fallan, 401 sin consultar Redis ni MongoDB.
2. Se lee `session:<userId>` en Redis, esperando como máximo 500 ms (`waitForRedis`).
   - **Con la clave:** pasa.
   - **Sin la clave:** el usuario cerró sesión o fue dado de baja: 401.
3. **Solo si Redis falla** (caído o sin responder en 500 ms) se consulta `active` del usuario en MongoDB.
   Activo pasa; dado de baja o inexistente recibe el mismo 401. No se vuelve a escribir la sesión en
   Redis: reviviría, cuando Redis vuelve, la sesión de un usuario que había salido.

**El refresh token se valida contra MongoDB**, nunca contra Redis. Cada refresh token emitido tiene un
documento en la colección `refresh_tokens` (`modules/auth/auth.model.js`): su `jti`, `userId`,
`expiresAt` y `revokedAt` (null mientras está vigente). Se guarda solo el `jti`, no el token. Un índice
TTL borra el documento cuando llega `expiresAt`, pero como no es instantáneo, las consultas también
filtran por `expiresAt`.

- **Refresh:** el token tiene que estar registrado, sin revocar ni vencer, y el usuario activo. En una
  transacción se revoca el token usado y se registra el nuevo (rotación): si llegan dos refresh con el
  mismo token, solo uno pasa. Después se vuelve a crear `session:<userId>` en Redis (si falla, se
  ignora): un Redis vacío se recupera con un refresh, sin volver a iniciar sesión. Cualquier rechazo
  responde el mismo 401, sin el motivo.
- **Logout:** revoca el refresh token de ese dispositivo en MongoDB y después borra `session:<userId>`.
  Si Redis falla, el refresh ya quedó revocado. Los demás dispositivos reciben 401 y recuperan la
  sesión con un refresh.
- **Baja del usuario y reseteo de contraseña:** revocan todos sus refresh tokens (`revokeAllByUser`; en
  la baja, dentro de la misma transacción) y borran `session:<userId>`.
- **Cambio de contraseña:** el usuario sigue adentro en el dispositivo desde el que la cambió. Se revocan
  todos sus refresh tokens menos el de la cookie de ese request, y no se borra `session:<userId>`. Los
  demás dispositivos quedan afuera cuando vence su access token (30 min como máximo).

**Rate limiters:** también usan Redis, con el mismo `waitForRedis`. Si Redis falla, `generalLimit`, el
del refresh y el del link de confirmación de turnos dejan pasar (`passOnStoreError`). El link vive en el
turno, en MongoDB (`confirmTokenHash`), así que funciona con Redis caído.
Los del login, 2FA y recuperación de contraseña no: responden 500, para que nadie pruebe contraseñas sin límite. Sin Redis no se puede iniciar sesión.

**Cliente de Redis** (`config/redis.config.js`):

- `disableOfflineQueue`: con Redis caído, los comandos fallan al instante en vez de esperar a que vuelva.
- `waitForRedis`: corta a los 500 ms un comando sin respuesta (Redis colgado). El `timeout` propio del
  cliente no sirve para esto: solo cubre la escritura del comando, no la respuesta. Lo usan la sesión,
  los rate limiters, `CacheService` (con Redis colgado, `/appointments/today` lee de la base) y el
  encolado de emails.
- `commandsQueueMaxLength: 1000`: los comandos que dejaron de esperarse siguen en la cola hasta que Redis
  responda. Con el tope, la memoria no crece sin límite y los nuevos fallan al instante.

**Cola de emails** (`config/redisQueue.config.js`, BullMQ sobre ioredis):

- La cola y el worker usan conexiones separadas. La de la cola no tiene offline queue: con Redis caído,
  encolar falla al instante. La del worker necesita `maxRetriesPerRequest: null` (lo exige BullMQ) y
  conecta recién cuando se crea el Worker.
- `enqueueEmail` (`utils/email.helpers.js`) encola con `waitForRedis`. Si no se puede encolar, lanza el
  error y cada caso decide qué hacer: el turno responde 201 igual (ya está guardado), el 2FA responde 503,
  y la recuperación de contraseña encola sin esperar, para que el tiempo de respuesta no delate si el email existe.
- Limitación: con Redis colgado, el timeout deja de esperar pero el job ya salió por la conexión. Si Redis
  vuelve, el email se envía igual.

| Redis | Usuario con sesión | Refresh | Login y 2FA |
|---|---|---|---|
| Responde | Manda Redis | MongoDB | Funcionan |
| Caído | MongoDB (`active`) | MongoDB | 500 |
| Colgado | MongoDB, con ~1 s de demora por request | MongoDB | 500 |
| Vacío (reiniciado) | 401, y el front se recupera con un refresh | MongoDB, y vuelve a crear la sesión | Funcionan |

### Tiempo real (Socket.IO)

Las conexiones de Socket.IO se autentican con la misma cookie `accessToken`, en dos pasos
(`src/config/socket.config.js`):

1. **Handshake (`allowRequest`):** antes de crear la conexión se verifica solo la firma del
   access token, aunque haya vencido hace menos de 7 días (lo que dura el refresh token),
   sin consultar Redis. Sin cookie, con un token inventado o
   con un refresh token, responde 403 y no se crea nada en memoria.
2. **Conexión (`io.use`):** se verifica el vencimiento y que la sesión exista en Redis (si Redis
   falla, que el usuario esté activo en MongoDB), igual que en la API. Si falla,
   el cliente recibe `connect_error` con el mensaje `TOKEN_EXPIRED`.

El token vencido pasa el paso 1 a propósito: el front escucha `connect_error`, y ante
`TOKEN_EXPIRED` refresca la sesión y reconecta. Si se rechazara en el handshake, el cliente
recibiría un error genérico (`xhr poll error` / `websocket error`) y no podría distinguirlo.
Cambiar este mensaje o mover la verificación del vencimiento al handshake requiere cambiar el front.

Una vez conectado, el usuario entra a una sala según su rol: `reception` (admin y employee),
`doctor:<id>` y `dashboard`.

---

## 5. Módulo de IA

El módulo `ai` es un asistente para el personal: consulta datos y prepara formularios que el personal revisa y confirma.
Se organiza con tres patrones:

- **Gateway** (`ai.gateway.js`): única puerta al proveedor de IA, con un contrato neutro.
- **Adapter** (`adapters/<proveedor>.adapter.js`): uno por proveedor; traduce el contrato neutro al SDK. Hoy solo existe el de Google Gemini.
- **Factory** (`ai.factory.js`): crea al arrancar el adapter del proveedor configurado.

El modelo nunca toca la base: solo pide tools, y el backend las ejecuta con los services de las demás features.

Detalle en [Módulo de IA](ia.md).

---

## 6. Infraestructura

El sistema es stateless permitiendo poder ejecutarse en entornos contenerizados mediante:

- **Docker**
- **Kubernetes**

Esto permite facilitar el despliegue, la portabilidad y la escalabilidad de la aplicación.

---

## 7. Beneficios de esta arquitectura

El uso de una arquitectura monolítica por capas permite:

- simplicidad en el desarrollo
- menor complejidad operativa
- organización clara del código
- facilidad de mantenimiento
- evolución futura hacia microservicios si fuera necesario