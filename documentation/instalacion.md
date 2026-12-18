# Instalación del Proyecto

## 1. Introducción

Este documento describe los pasos necesarios para instalar y ejecutar la API de gestión para una clínica odontológica en un entorno local para pruebas.

---

# 2. Requisitos Previos

Antes de ejecutar el proyecto, es necesario tener instaladas las siguientes herramientas:

- Node.js (versión 20 o superior)
- pnpm (version 10 o superior)
- MongoDB Atlas o una instancia local de MongoDB configurada como **replica set** (la API usa transacciones, que MongoDB no admite en un servidor standalone)
- Git
- Servidor Redis levantado.

Opcional:

- Docker
- Kubernetes (para despliegue en contenedores)

El sistema requiere una instancia de MongoDB y un servidor Redis para su funcionamiento. Para facilitar la configuración del entorno de desarrollo, estos servicios pueden levantarse mediante Docker Compose. 

Revisa la guía [despliegue en docker](despliegue-docker.md) para levantar los servicios necesarios. Para un MongoDB local sin Docker, iniciarlo con `--replSet rs0` y ejecutar una vez `rs.initiate()` (ver la sección "MongoDB como replica set" de esa guía). 

---

Node.js se puede descargar desde su página oficial:

[Node JS](https://nodejs.org/en)

O desde la terminal de linux:

```
sudo apt install nodejs
```

El instalador de Node.js incluye la herramienta **npm**, que permite gestionar paquetes de JavaScript. En este proyecto se utiliza **pnpm** como gestor de paquetes.

## Instalación de pnpm

Una vez instalado Node.js, pnpm puede instalarse utilizando Corepack, una herramienta incluida con Node.js:

```
corepack enable
corepack prepare pnpm@latest --activate
```
**NOTA:** Puede que necesite permisos de administrador  

Verificar instalación:
```
pnpm -v
```

---

# 3. Clonar el repositorio

Clonar el repositorio del proyecto:

```bash
git clone https://github.com/matiasabarca49/Back-end-Proyecto-Clinica.git
```

Ingresar al directorio del proyecto -> cd /Back-end-Proyecto-Clinica

# 4. Instalar dependencias

Instalar las dependencias del proyecto:

```
pnpm install
```

# 5. Configurar variables de entorno

Crear un archivo .env en la raíz del proyecto según el entorno a ejecutar:

- .env.development
- .env.production

La API buscará el archivo del entorno especificado en la variable NODE_ENV:

```
NODE_ENV=<environment>
```
**NOTA:** Los valores posibles son: development, production o test. En caso de no especificar el entorno, se buscará por defecto un archivo llamado **.env.delopment**  

Ejemplo de archivo env:

```
NODE_ENV=development
DATABASE_URL=mongodb://<IP_SERVIDOR_DB o localhost>/clinica_odontologica?replicaSet=rs0
SECRET_SESSIONS=UNA_CLAVE_SECRETA_PARA_LAS_SESIONES
PORT=PUERTO_PARA_ACCEDER_A_LA_API
PORT_REDIS=PUERTO_REDIS_O_6379
HOST_REDIS=<IP_SERVIDOR_REDIS O localhost>
RESET_SECRET=una_clave_segura_para_reset
RESET_EXPIRES=TIEMPO_EXPIRACION
//========== Autenticación con Google ============
GOOGLE_CLIENT_ID=ID_GOOGLE
GOOGLE_CLIENT_SECRET=SECRETO_GOOGLE
GOOGLE_CALLBACK_URL= http://<IP_BACKEND o localhost>/api/auth/google/callback 
//========== Envío de Emails ===========
EMAIL_USER=CORREO_QUE_ENVIARÁ_EMAILS
EMAIL_PASS=CLAVE_PARA_APIS
```

**NOTA:** No es necesario contar con credenciales de Google ni Emails para probar la API. En caso de no proporcionarlas, la API desactivará esas caracteristicas.

La API puede funcionar sin autenticación con Google ni envio de emails.

## 5.1 Bloqueo CORS

Por otra parte puede indicar el origen del Frontend para evitar el bloqueo de CORS de su Front:

```
ORIGIN_FRONTEND=http://localhost:5173
```

Si no la incluye, por defecto será http://localhost:5173

## 5.2 Asistente de IA (opcional)

El módulo de IA es opcional. Se configura con las variables `AI_*` y `CLINIC_TIMEZONE` en el mismo archivo `.env`.
Si falta alguna obligatoria o alguna es inválida, la API funciona igual y el módulo queda desactivado.

Ejemplo, valores por defecto y qué es cada variable en [Módulo de IA](ia.md#8-variables-de-entorno).

## 6.  Microservicio FastAPI — PDF Service

El proyecto incluye un microservicio desarrollado con **Python + FastAPI** encargado de generar archivos PDF a partir de la información de la historia clínica del paciente.

### Requisitos

* Python 3.12 o superior
* `pip`
* Entorno virtual (`venv`)

#### Variable de entorno
```
...
//========== Servicios ================
PDF_SERVICE_URL=http://<localhost o pdf-service>:8000
``` 
### Instalación

Ubicarse dentro de la carpeta del microservicio:

```bash
cd pdf-service
```

Crear el entorno virtual:

```bash
python3 -m venv .venv
```

Activar el entorno virtual.

```bash
source .venv/bin/activate
```

Una vez activado el entorno virtual, instalar las dependencias:

```bash
pip install -r requirements.txt
```

### Levantar el microservicio

Ejecutar:

```bash
uvicorn main:app --reload
```

Por defecto, FastAPI quedará disponible en:

```text
http://localhost:8000
```

La documentación interactiva de la API puede consultarse en:

```text
http://localhost:8000/docs
```

### Ejecutar especificando host y puerto

Para permitir conexiones desde otros dispositivos o contenedores:

```bash
uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```

El parámetro `--reload` está destinado al entorno de desarrollo y permite que Uvicorn reinicie automáticamente el servidor cuando detecta cambios en el código.

### Desactivar el entorno virtual

Cuando se termine de trabajar con el microservicio:

```bash
deactivate
```

El microservicio expone el endpoint:

```text
POST /generate-pdf
```

Este endpoint recibe la información del paciente y genera la historia clínica en formato PDF.


# 7. Ejecutar el servidor

**NOTA:** Es necesario levantar un servidor Redis antes de levantar la API.

Ejecutar el servidor en desarrollo:

```
pnpm dev
```

Para ejecutar en modo producción:

```
pnpm start
```

Una vez iniciado, el servidor estará disponible en:

```
http://<IP_SERVIDOR O localhost>:<PORT O 8080>
```

# 7.1 Solicitudes a los Endpoints

Los endpoints se encuentran protegidos con credenciales. En el momento de levantar el servidor por primera vez no tendrá un usuario administrador. Puede crear uno con el siguiente comando:

Con el servidor levantado o no aplique el siguiente comando:

```
pnpm create-admin -e <email> -p <password> -n <nombre_usuario>
``` 

**NOTA:** En caso de querer probar los endpoints en el navegador, en la raíz del servidor se encuentra un formulario de autenticación.

# 7.2 Cargar datos de prueba (opcional)

Para probar la agenda con datos, el siguiente comando carga 3 doctores, 30 pacientes y sus turnos:

```
pnpm seed-appointments
```

Usa la base de datos del archivo `.env` del entorno indicado en `NODE_ENV` (por defecto, development).

Qué carga:

- **Doctores:** dos con horario de lunes a sábado de 09:00 a 18:00 y turnos de 30 minutos, y uno con horario de tarde (lunes a viernes de 14:00 a 20:00, sábado de 09:00 a 13:00) y turnos de 20 minutos. Todos con la contraseña `Doctor1234!`.
- **Pacientes:** 10 por doctor.
- **Turnos:** desde el primer día del mes actual hasta el último día del segundo mes siguiente (3 meses). Los días anteriores a hoy tienen la agenda completa con turnos cerrados (finalizados, ausentes y cancelados); de hoy en adelante quedan horarios libres y los turnos están pendientes o confirmados.

Los emails de los doctores de prueba usan el dominio `seed.clinica.test` y los de los pacientes `example.com` (el microservicio de PDF rechaza los dominios de uso especial como `.test`). Los turnos se cargan sin enviar emails de confirmación.

**NOTA:** Si los datos de prueba ya están cargados, el comando avisa y no carga nada. Para volver a cargarlos hay que borrar esos datos de la base a mano.

# 8. Documentación de la API

La API REST del sistema se encuentra documentada mediante Swagger.

Una vez iniciado el servidor, la documentación se puede acceder desde:

```
http://SOCKET/api/docs
```