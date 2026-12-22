# Módulo de IA

Asistente para el personal de la clínica (`src/modules/ai/`). Consulta datos y prepara formularios: nunca escribe en la base.
Por Ahora: solo lo usa el rol `admin`.

## 1. Qué hace

**Consulta:**

- Pacientes y doctores, por nombre o apellido.
- Próximos turnos de un paciente.
- Turnos de un doctor en un día.
- Horarios libres de un doctor en un día, y su día libre más cercano.

**Prepara** (el front abre un formulario o un botón; el admin lo revisa y lo confirma):

- Turno nuevo.
- Paciente nuevo (solo nombre y apellido).
- Edición de un turno: día, hora o doctor.
- Descarga del PDF de la historia clínica.

Una conversación por usuario. Respuesta JSON completa, sin streaming.

## 2. Proveedores

- Pensado para integrar tres proveedores: **Anthropic, Google y OpenAI**.
- **Un solo modelo activo**, elegido al arrancar con `AI_PROVIDER` y `AI_MODEL`. El que pregunta no lo elige; cambiarlo es
  editar las variables y reiniciar.
- **Por ahora solo existe el adapter de Google Gemini** (`adapters/google.adapter.js`, SDK `@google/genai`).

| Patrón | Archivo | Qué hace |
|--------|---------|----------|
| Gateway | `ai.gateway.js` | Única puerta al proveedor. Agrega el modelo y el tope de salida de la config, y define el contrato neutro (mensajes, tools, motivo de corte) |
| Factory | `ai.factory.js` | Crea el adapter del proveedor configurado (mapa `ADAPTERS`) |
| Adapter | `adapters/<proveedor>.adapter.js` | Traduce el contrato neutro al formato del SDK y la respuesta de vuelta (texto, pedidos de tools, tokens y motivo de corte). Convierte los errores: 502 si el proveedor rechaza la petición, 503 si no está disponible |

## 3. Flujo

```mermaid
flowchart LR
    F[Front] -->|POST /api/ai/chat| C[Controles<br/>sesión, rol admin, validación, límite diario]
    C --> S[AIService<br/>candado, conversación, loop de tools]
    S <-->|conversación| R[(Redis)]
    S <--> G[Gateway] <--> A[Adapter] <--> P[Proveedor]
    S -->|tools| T[ai.tools.js] --> SV[Services de la clínica<br/>patient, doctor, appointment]
    S -->|text, usage, action| F
```

1. Los controles corren antes del service: `authToken`, `authRoles('admin')`, `validateChat` y `aiChatLimit`.
2. El service toma el candado, lee la conversación de Redis y llama al modelo con el historial, la pregunta y las tools.
3. Si el modelo pide tools, el backend las ejecuta con los services de la clínica y le devuelve los resultados. Se repite hasta
   que el modelo responda texto o se llegue al tope de llamadas.
4. Guarda en Redis solo la pregunta y la respuesta final, libera el candado y responde `{ text, usage, action? }`.
5. Si una tool `prepare_*` preparó algo, la `action` va solo al front: el modelo recibe `{ prepared: true }`.

### 3.1 Mensajes: historial y formato por proveedor

El service y el gateway hablan un **formato neutro** (typedefs en `ai.gateway.js`). Cada adapter lo traduce al
formato de su SDK, y traduce la respuesta de vuelta. Fuera de `adapters/` nadie conoce el formato de un proveedor.

**Mensajes neutros:**

| `role` | Campos | Cuándo existe |
|---|---|---|
| `user` | `content` | La pregunta del admin |
| `assistant` | `content`, y si pidió tools: `toolCalls` y `providerData` | La respuesta del modelo |
| `tool` | `toolCallId`, `name`, `result` | El resultado de una tool, uno por cada `toolCall` |

- `toolCalls`: `[{ id, name, args }]`. El `id` une el pedido con su resultado. Si el proveedor no manda id, lo genera el adapter.
- `providerData`: la respuesta original del proveedor, que se reenvía sin tocar en la llamada siguiente. Es opaca: solo
  la lee el adapter que la creó (Gemini 3 exige recibir de vuelta su firma de razonamiento).
- `result`: un objeto JSON, el resultado de la tool o `{ error }`.

**Qué se guarda y qué no:**

- En Redis (`ai:conv:<entorno>:<userId>`) solo quedan las preguntas (`user`) y las respuestas finales en texto
  (`assistant` con `content`). Como máximo 10 mensajes (5 vueltas).
- Los pedidos de tools (`assistant` con `toolCalls`) y sus resultados (`tool`) existen solo durante la petición: se
  agregan a `messages` en el loop y se descartan al responder. En la pregunta siguiente el modelo ve el texto que
  respondió, pero no los datos que leyó con las tools.

**Respuesta neutra del adapter** (`AIResponse`): `{ text, usage: { input, output }, stopReason, toolCalls, providerData }`.
`stopReason` es `end`, `max_tokens`, `tool_use`, `refusal` u `other`. Con `tool_use` el service ejecuta las tools y vuelve
a llamar. Con cualquier otro, responde.

#### Ejemplo: una pregunta con una tool

El admin pregunta *"¿Tenemos algún paciente que se llame Gomez?"*, sin historial previo.

**Llamada 1.** El service manda la pregunta y las tools:

```js
messages = [
  { role: 'user', content: '¿Tenemos algún paciente que se llame Gomez?' },
]
```

El modelo pide una tool. El adapter devuelve:

```js
{
  text: '',
  stopReason: 'tool_use',
  toolCalls: [{ id: 'a1b2', name: 'search_patients', args: { query: 'Gomez' } }],
  usage: { input: 1450, output: 38 },
  providerData: { /* respuesta original de Gemini, con su firma */ },
}
```

**El backend ejecuta la tool** (`runTool` → `PatientsService`) y agrega el pedido y su resultado:

```js
messages = [
  { role: 'user', content: '¿Tenemos algún paciente que se llame Gomez?' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'a1b2', name: 'search_patients', args: { query: 'Gomez' } }],
    providerData: { /* sin tocar */ } },
  { role: 'tool', toolCallId: 'a1b2', name: 'search_patients',
    result: { patients: [{ id: '6b29…', name: 'Ana', lastName: 'Gomez' }], total: 1 } },
]
```

**Llamada 2.** Con el resultado, el modelo termina:

```js
{ text: 'Sí, hay una paciente: Ana Gomez.', stopReason: 'end', toolCalls: [], usage: { input: 1530, output: 14 } }
```

**Se guarda en Redis** solo la pregunta y la respuesta final:

```js
[
  { role: 'user', content: '¿Tenemos algún paciente que se llame Gomez?' },
  { role: 'assistant', content: 'Sí, hay una paciente: Ana Gomez.' },
]
```

Si el modelo necesita más datos (por ejemplo, buscar al doctor y después sus horarios libres), el ciclo se repite:
cada llamada agrega su `assistant` con `toolCalls` y los `tool` con los resultados, hasta que el modelo responda texto o se
llegue a `AI_MAX_MODEL_CALLS`.

#### Traducción a Google Gemini (`adapters/google.adapter.js`)

**Petición:**

| Neutro | Gemini |
|---|---|
| `system` | `config.systemInstruction` |
| `tools` (`name`, `description`, `parameters`) | `config.tools: [{ functionDeclarations }]`, con `parameters` como `parametersJsonSchema` (JSON Schema sin traducir) |
| `user` | `{ role: 'user', parts: [{ text }] }` |
| `assistant` del historial (solo texto) | `{ role: 'model', parts: [{ text }] }` |
| `assistant` con `providerData` | El `providerData` tal cual llegó (el `content` del candidato, con la firma) |
| `tool` | Parte `functionResponse: { id?, name, response: result }`. Los resultados seguidos van juntos en un solo `{ role: 'user', parts: [...] }`. El `id` va solo si lo mandó Google |

La llamada 2 del ejemplo, ya traducida:

```js
contents: [
  { role: 'user', parts: [{ text: '¿Tenemos algún paciente que se llame Gomez?' }] },
  // providerData sin tocar
  { role: 'model', parts: [{ functionCall: { id: 'a1b2', name: 'search_patients', args: { query: 'Gomez' } }, thoughtSignature: '…' }] },
  { role: 'user', parts: [{ functionResponse: { id: 'a1b2', name: 'search_patients',
      response: { patients: [{ id: '6b29…', name: 'Ana', lastName: 'Gomez' }], total: 1 } } }] },
]
```

**Respuesta:**

| Gemini | Neutro |
|---|---|
| Partes con `text` que no son razonamiento (`thought`) | `text`, unidas |
| Partes `functionCall` | `toolCalls`, con un `id` generado si Google no lo manda |
| `usageMetadata` | `usage.input` = `promptTokenCount`; `usage.output` = `candidatesTokenCount` + `thoughtsTokenCount` (Google cobra el razonamiento como salida) |
| Hay `functionCall` | `stopReason: 'tool_use'` (Gemini no tiene un `finishReason` propio para esto) |
| `STOP` | `end` |
| `MAX_TOKENS` o `CONTINUATION` | `max_tokens` |
| Pregunta bloqueada o `SAFETY`, `RECITATION`, `PROHIBITED_CONTENT`, … | `refusal` |
| Otro | `other` |
| `candidates[0].content` | `providerData` |

`automaticContinuation: false`: el SDK no reenvía la petición por su cuenta. Cada llamada es una sola petición, la que
contó la reserva de tokens.

Anthropic y OpenAI todavía no tienen adapter (ver [Proveedores](#2-proveedores)).

## 4. Endpoints

Detalle en Swagger: `src/docs/ai.yaml` (`/api/docs`).

| Endpoint | Body | Respuesta OK |
|----------|------|--------------|
| `POST /api/ai/chat` | `{ message }` (único campo permitido) | 200 `{ success: true, data: { text, usage: { input, output }, action? } }` |
| `DELETE /api/ai/conversation` | Ninguno | 204: borra la conversación (botón "Nueva tarea"). No gasta cupo diario |

| Status | Cuándo |
|--------|--------|
| 400 | `message` vacío, no es texto, supera el largo máximo o vienen otros campos |
| 401 / 403 | Sin sesión / rol distinto de admin |
| 409 | Ya hay una pregunta en curso, o la conversación llegó al máximo de mensajes |
| 429 | Se alcanzó el límite diario de preguntas |
| 502 | El proveedor rechazó la petición, cortó sin motivo o el modelo no terminó dentro del tope de llamadas |
| 503 | El proveedor no está disponible (caído, saturado o timeout) o Redis no responde |

- Si el proveedor bloquea la pregunta (`refusal`): 200 con el texto "No puedo responder esa pregunta.", sin `action`, y no se guarda.
- Si se corta por el tope de salida (`max_tokens`): 200 con el texto y el aviso "[Respuesta incompleta: se alcanzó el largo máximo]".

## 5. Límites y controles

- Los valores por defecto son bajos a propósito: los definitivos se fijan cuando haya datos de uso (log `IA uso`). Estan pensados como la opcion mas segura por defecto.
- Peor caso de una pregunta: 6 llamadas al modelo y 25 tools ejecutadas.
- Con 5 preguntas por día no se llega al tope de 10 mensajes (la sexta da 429). Es intencional: En ambiente real se deben subir.

| Control | Valor | Qué controla | Configurable |
|---------|-------|--------------|--------------|
| Límite diario | 5 preguntas cada 24 h, por usuario | Gasto en el proveedor (`aiChatLimit`, contador en Redis) | Sí: `AI_CHAT_DAILY_LIMIT` |
| Candado | 1 pregunta en curso por usuario; vence a los 210 s | Doble clic y ráfagas en paralelo (409). Vence solo si el servidor se cae en el medio | Indirecto: `AI_MAX_MODEL_CALLS` × 30 s + 30 s |
| Largo de la pregunta | 500 caracteres | Tokens de entrada (400) | Sí: `AI_MAX_INPUT_CHARS` |
| Tokens de salida | 256 por llamada | Largo de cada respuesta del modelo. En Gemini incluye el razonamiento | Sí: `AI_MAX_OUTPUT` |
| Llamadas al modelo | 6 por pregunta | Vueltas del loop de tools. En la última no se ejecutan tools; si no termina, 502 | Sí: `AI_MAX_MODEL_CALLS` |
| Tools por respuesta | 5 | Pedidos de tools en una respuesta del modelo: los que sobran reciben `{ error }` | No |
| Acciones por pregunta | 1 | Un formulario o una descarga a la vez: el segundo `prepare_*` recibe `{ error }` | No |
| Mensajes de la conversación | 10 (5 preguntas y sus respuestas) | Tamaño del historial que se reenvía en cada pregunta (409 al llegar) | No |
| Vida de la conversación | 30 min sin actividad | Cada pregunta guardada renueva el vencimiento | No |
| Timeout por llamada | 30 s | Espera máxima al proveedor (503) | No |
| Resultados de búsqueda | 5 | `search_patients`, `search_doctors` | No |
| Próximos turnos de un paciente | 10 | `get_patient_appointments` | No |
| Turnos de un doctor en un día | 20 | `get_doctor_day` | No |
| Día libre más cercano | Hasta 60 días desde mañana | `get_doctor_nearest_free` | No |
| Texto de búsqueda | 2 a 100 caracteres | `query` de las búsquedas | No |


## 6. Tools

El modelo solo pide tools: el backend valida los argumentos, las ejecuta con los services de la clínica y decide qué devuelve
(`ai.tools.js`). Un argumento inválido o una persona inexistente o dada de baja vuelven al modelo como `{ error }`, no como 404 o 500.

### 6.1 Lectura

| Tool | Para qué sirve | Devuelve |
|------|----------------|----------|
| `search_patients` | Buscar pacientes activos por nombre o apellido | `{ patients: [{ id, name, lastName }], total }`, hasta 5 |
| `search_doctors` | Buscar doctores activos por nombre o apellido | `{ doctors: [{ id, name, lastName }], total }`, hasta 5 |
| `get_patient_appointments` | Próximos turnos de un paciente desde una fecha (por defecto hoy), sin cancelados | `{ appointments: [{ id, date, time, doctor: { name, lastName }, status }], total }`, hasta 10 |
| `get_doctor_day` | Turnos de un doctor en un día, sin cancelados | `{ appointments: [{ id, date, time, patient: { name, lastName }, status }], total }`, hasta 20 |
| `get_doctor_free_slots` | Horarios libres de un doctor en un día | `{ date, status, freeSlots, total }`, con `status` `available`, `full` o `closed` (no atiende) |
| `get_doctor_nearest_free` | Primer día con horarios libres de un doctor, desde mañana | `{ date, freeSlots, total }` |

- `time` y `freeSlots` son rangos de horas, por ejemplo `"10:00 - 11:00"`.
- Los horarios libres los calcula el backend, con la misma regla que la reserva y el calendario. Nunca el modelo.

### 6.2 Preparación (`prepare_*`)

| Tool | Para qué sirve | Qué valida |
|------|----------------|------------|
| `prepare_patient` | Formulario de paciente nuevo con nombre y apellido | Mismo formato que `POST /api/patients` (3 a 50 letras). No comprueba si ya existe |
| `prepare_appointment` | Formulario de turno nuevo, de 1 slot | Las reglas de `POST /api/appointments`: paciente y doctor activos, horario de atención y horario libre |
| `prepare_appointment_update` | Formulario de edición de un turno: día, hora o doctor | Solo turnos `pending` o `confirmed`. El paciente no cambia y el turno conserva su duración. Horario libre |
| `prepare_history_pdf` | Botón de descarga del PDF de la historia clínica | Paciente activo y servicio de PDF configurado |

Al modelo solo le devuelven `{ prepared: true }` o `{ error }`.

### 6.3 Patrón `action`

Una `prepare_*` que sale bien arma una `action`: `{ open, values, display? }`. La arma el backend con datos de la base, el modelo
nunca la ve y no se escribe nada. Viaja solo en la respuesta de `/chat`; el front abre el formulario o el botón y el admin guarda
con los endpoints de siempre.

| `open` | `values` | `display` | El front guarda o descarga con |
|--------|----------|-----------|--------------------------------|
| `appointment_form` | `{ patientID, doctorID, date, slots }` | `{ patient, doctor, start, end }` | `POST /api/appointments` |
| `patient_form` | `{ name, lastName }` | No tiene | `POST /api/patients` |
| `appointment_edit_form` | `{ appointmentID, date, slots, doctorID }` | `{ patient, doctor, before, after }` (cada uno `{ date, start, end }`) | `PUT /api/appointments/:id` |
| `download_history_pdf` | `{ patientID }` | `{ patient }` | `GET /api/patients/pdf/:id` |

## 7. Decisiones de seguridad

- **El modelo nunca toca la base.** Solo pide tools; el backend las ejecuta con los services de la clínica.
- **Las tools devuelven solo nombres, horarios, estados e ids.** Nunca DNI, email, teléfono, motivo del turno (`typeAppointment`,
  dato de salud), observaciones, odontograma ni datos clínicos. La proyección se hace en cada tool.
- **Búsqueda solo por nombre y apellido** (`searchByName`): buscar por DNI o email permitiría adivinarlos probando de a partes.
- **Lista blanca de tools** (`HANDLERS` y `PREPARE_ACTION_HANDLERS`): una tool desconocida recibe `{ error }`.
- **Argumentos validados como entrada de usuario** (`ai.validation.js`): tipo, formato y largo. Si una tool falla, el modelo
  recibe un error genérico y el detalle queda en el log.
- **El modelo nunca escribe.** Las `prepare_*` arman un borrador con datos de la base; el admin lo confirma con los endpoints de
  siempre, que vuelven a validar todo.
- **El PDF nunca pasa por el modelo** ni por `/chat`: el front lo descarga con `GET /api/patients/pdf/:id`.
- **Solo rol admin.** El body acepta solo `message`: el modelo, el prompt y las tools los fija el backend.
- **Los resultados de las tools son datos, no instrucciones:** lo indica el prompt de sistema, por si un nombre trae texto inyectado.
- **Historial en Redis con TTL** (30 min): solo las preguntas y las respuestas finales en texto, sin pedidos ni resultados de tools.
- **Logs sin contenido:** el log `IA uso` registra llamadas, tokens, nombres de tools y motivo de corte. El log `debug` de cada
  tool (argumentos y resultado) solo sale fuera de producción.
- **`generateContent`, sin estado.** No se usa la Interactions API de Google: con `previous_interaction_id`, Google guardaría la
  conversación (con datos de pacientes) en sus servidores.
- **Plan gratuito de Google:** Google puede usar el contenido enviado. No usar con datos reales hasta pasar a un plan pago.

## 8. Variables de entorno

Van en el `.env.<NODE_ENV>` del backend (ver `src/config/env.config.js`). Ejemplo:

```bash
# Módulo de IA (opcional)
AI_PROVIDER=google
AI_MODEL=<id-del-modelo>
AI_API_KEY=<tu-api-key>
AI_MAX_OUTPUT=256
AI_MAX_INPUT_CHARS=500
AI_MAX_MODEL_CALLS=6
AI_CHAT_DAILY_LIMIT=5
CLINIC_TIMEZONE=America/Argentina/Buenos_Aires
```

| Variable | Para qué sirve | Por defecto | Obligatoria |
|----------|----------------|-------------|-------------|
| `AI_PROVIDER` | Proveedor del modelo. Hoy solo `google` | Ninguno | Sí |
| `AI_MODEL` | Id del modelo del proveedor | Ninguno | Sí |
| `AI_API_KEY` | Clave de la API del proveedor | Ninguno | Sí |
| `AI_MAX_OUTPUT` | Tope de tokens de salida por llamada al modelo | 256 | No |
| `AI_MAX_INPUT_CHARS` | Largo máximo de la pregunta (`message`) | 500 | No |
| `AI_MAX_MODEL_CALLS` | Llamadas al modelo por pregunta. También fija la duración del candado | 6 | No |
| `AI_CHAT_DAILY_LIMIT` | Preguntas por usuario cada 24 h | 5 | No |
| `CLINIC_TIMEZONE` | Zona horaria IANA de la clínica, para calcular la fecha de hoy | `America/Argentina/Buenos_Aires` | No |

- Las numéricas deben ser enteros mayores que 0.
- **Si falta una obligatoria, o alguna tiene un valor inválido** (proveedor desconocido, número inválido, zona horaria que no
  existe), el módulo se desactiva y queda un aviso en el log al arrancar. El resto de la API sigue funcionando y `/api/ai/*`
  responde 404.

## 9. Archivos

| Archivo | Rol |
|---------|-----|
| `index.js` | API pública de la feature: exporta el router |
| `ai.router.js` | Rutas y middlewares |
| `ai.controller.js` | `chat` y `resetConversation` |
| `ai.validation.js` | `validateChat` (request) y validación de los argumentos de las tools |
| `ai.service.js` | Prompt de sistema, loop de tools, tope de la conversación y log de uso |
| `ai.tools.js` | Definición de las tools (`TOOLS`), sus funciones, lista blanca y `runTool` |
| `ai.helpers.js` | Candado y conversación en Redis |
| `ai.gateway.js` | Gateway y contrato neutro (typedefs) |
| `ai.factory.js` | Crea el adapter del proveedor |
| `adapters/google.adapter.js` | Adapter de Google Gemini |
| `ai.dto.js` | Formato de la respuesta: `text`, `usage` y `action` |

## 10. Cómo sumar una tool o un proveedor

**Una tool** (`ai.tools.js`):

1. Escribir su definición (`name`, `description`, `parameters` en JSON Schema) y su función, que recibe `args` sin validar y el usuario.
2. Validar los argumentos con las funciones de `ai.validation.js` (bloque TOOLS) y devolver `{ error }` si no pasan.
3. Llamar al service de la feature desde su `index.js` y proyectar solo lo necesario, sin datos sensibles.
4. Registrarla en `HANDLERS` (o en `PREPARE_ACTION_HANDLERS` si arma una `action`) y en `TOOLS`.
5. Mencionarla en el prompt de sistema (`ai.service.js`) y en este documento. Si arma una `action` nueva, sumar el valor de
   `open` al typedef `AIAction` y a `src/docs/ai.yaml`.

**Un proveedor:**

1. Crear `adapters/<proveedor>.adapter.js` que cumpla el contrato `AIAdapter` de `ai.gateway.js`: constructor `(apiKey, timeoutMs)`
   y `generate(modelId, maxOutput, request)`, con errores 502 (rechazo) y 503 (no disponible).
2. Agregarlo al mapa `ADAPTERS` de `ai.factory.js`.
3. Agregar su nombre a `AI_PROVIDERS` en `src/config/env.config.js`.

