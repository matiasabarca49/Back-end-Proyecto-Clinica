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
3. Se genera un token JWT de acceso y otro de refresco
4. Los tokens se almacenan en una cookie segura
5. En cada request posterior el servidor valida el token para autorizar el acceso a recursos protegidos
6. El usuario puede solicitar un nuevo token de acceso siempre y cuando el token de refresco sea válido.

### Tiempo real (Socket.IO)

Las conexiones de Socket.IO se autentican con la misma cookie `accessToken`, en dos pasos
(`src/config/socket.config.js`):

1. **Handshake (`allowRequest`):** antes de crear la conexión se verifica solo la firma del
   access token, aunque haya vencido hace menos de 7 días (lo que dura el refresh token),
   sin consultar Redis. Sin cookie, con un token inventado o
   con un refresh token, responde 403 y no se crea nada en memoria.
2. **Conexión (`io.use`):** se verifica el vencimiento y que la sesión exista en Redis. Si falla,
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