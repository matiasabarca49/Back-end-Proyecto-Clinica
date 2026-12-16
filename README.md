# Repositorio Back-End – Sistema de Gestión para Clínica Odontológica

Backend de una aplicación web para la gestión integral de una clínica odontológica, desarrollado con Node.js, Express, Javascript y MongoDB.

**Nota:** El frontend no es público. Si desea evaluar el proyecto completo, puede solicitar una demostración o una muestra del frontend.

## Funcionalidades principales

El sistema permite gestionar:

- Autenticación y autorización de usuarios.
- Gestión de pacientes.
- Gestión de profesionales y sus horarios de atención.
- Gestión de turnos en tiempo real, con control de disponibilidad y seguimiento con calendario.
- Historia clínica digital y en archivo PDF con odontograma.
- Administración de usuarios del sistema.
- Gestión de la clínica con un asistente de IA.

## Características principales

- **Autenticación local y de terceros** para ofrecer diferentes métodos de inicio de sesión.
- **Gestión de sesiones y caché** para optimizar el rendimiento de la aplicación.
- **Procesamiento de tareas en segundo plano** para ejecutar operaciones asíncronas.
- **Búsqueda automática del próximo turno disponible** según la agenda de cada profesional.
- **Manejos de turnos del dia en tiempo real para doctores y recepcionistas** según el estado de cada turno.
- **Documentación interactiva de la API** para facilitar el desarrollo y las integraciones.
- **Arquitectura feature-based, organizada por capas y stateless** para favorecer la escalabilidad y el mantenimiento del sistema.
- **Exportación de historias clínicas** en formato PDF mediante un microservicio independiente desarrollado con Python y FastAPI.

## Tecnologías

- Node.js
- Express
- JavaScript
- MongoDB
- Redis
- BullMQ
- JWT
- Passport.js
- Swagger / OpenAPI
- FastAPI

## Arquitectura

La aplicación sigue una arquitectura **feature-based**, donde el código se organiza por funcionalidades (módulos), y cada módulo implementa una **arquitectura por capas** para separar responsabilidades y facilitar la escalabilidad y el mantenimiento.

Cada módulo sigue el siguiente flujo:

```text
Routes → Controller → Service → Repository → Database
```

Esta organización permite que cada funcionalidad sea independiente y cohesiva, mientras que los componentes compartidos e infraestructura (como cache, colas, sockets y servicios reutilizables) se agrupan en la carpeta `core`.

---

## Servicio de Exportación de historias clínicas

El sistema permite exportar la historia clínica de un paciente en formato PDF.

La generación del documento se realiza mediante un microservicio independiente desarrollado con **Python + FastAPI + ReportLab**, al que el backend principal se comunica mediante HTTP.

---

## Asistente de IA

Asistente que responde consultas en lenguaje natural y prepara tareas para que el personal las revise y confirme.

* **Consultas:** pacientes, profesionales, turnos y horarios libres.
* **Preparación de turnos y pacientes nuevos**, y de cambios de turno (día, hora o profesional).
* **Preparación de la descarga de la historia clínica en PDF.**

El asistente nunca escribe en la base de datos ni ve datos clínicos. Su arquitectura (Gateway, Adapter y Factory) está pensada para integrar distintos proveedores de IA; hoy utiliza Google Gemini.

Más información en la [documentación del módulo de IA](documentation/ia.md).

---

## Observabilidad y monitoreo

El backend cuenta con una infraestructura de observabilidad que permite monitorear su estado mediante health checks, analizar eventos mediante logs estructurados y medir el comportamiento de la aplicación mediante métricas recolectadas por Prometheus y visualizadas en Grafana.

* Health checks para aplicación, MongoDB, Redis y BullMQ.
* Logging estructurado con Winston y requestId.
* Métricas HTTP y de runtime compatibles con Prometheus.

---

## Estructura del proyecto

```text
src/
├── config/            # Configuración de la aplicación(Mongo, redis, sokets, etc)
│
├── core/              # Componentes compartidos e infraestructura (cache, colas, correo, etc)
│
├── docs/              # Documentación de Swagger
│
├── middlewares/       # Middlewares de Express
│
├── modules/           # Módulos de negocio organizados por funcionalidad
│   └── document/
│       ├── document.controller.js   # Maneja las solicitudes HTTP
│       ├── document.service.js      # Contiene la lógica de negocio
│       ├── document.repository.js   # Acceso y operaciones sobre la base de datos
│       ├── document.routes.js       # Definición de las rutas del módulo
│       ├── document.validation.js   # Validaciones de entrada
│       └── document.dto.js          # Objetos de transferencia de datos (DTO)
│
├── public/            # Archivos estáticos accesibles públicamente
│
├── utils/             # Funciones auxiliares reutilizables
│
├── app.js             # Configuración e inicialización de la aplicación Express
└── server.js          # Punto de entrada de la aplicación e inicio del servidor
```

### Estructura del microservicio

```text
pdf-service/
├── controllers/
├── models/
├── routes/
├── services/
├── utils/
├── main.py
└── requirements.txt
```

## Documentación

Para obtener información detallada sobre el proyecto, consulte la documentación disponible en la carpeta `documentation`:

- [Arquitectura](documentation/arquitectura.md)
- [Modelo de datos](documentation/modelo-datos.md)
- [Casos de uso](documentation/casos-de-uso.md)
- [Instalación y configuración](documentation/instalacion.md)
- [Despliegue con Docker](documentation/despliegue-docker.md)
- [Módulo de IA](documentation/ia.md)

# Trabajo del equipo

## Estructuras Ramas:

### 1 - main
* Código listo para producción.
* Cambios completamente testeados y aprobados.
* Ramas para despliegues.

### 2 - development
* Rama donde se realiza el desarrollo activo.
* Se integran las nuevas características, correcciones de bugs y otros cambios antes de pasar a _main_.

### 3 - feature branches
*   Se crean ramas cortas para características específicas **(feature/nueva-funcionalidad)**, correcciones **(fix/error-crítico)**.
*   Ramas que se fusionan a _development_

## Flujo de Trabajo

### 1 - Desarrollo Constante

* Se trabaja en pequeñas ramas temporales basadas en _development_
* Al completar una tarea, la rama se fusiona en _development_ 

### 2 - Pruebas
* Se prueban los cambios integrados en development

### 3 - Preparación para Producción
* Cuando los cambios en development están listos y estables, se fusionan en _main_.

# Instalación y puesta en marcha

**NOTA**: 
* Puedo ver una guía de instalación completa ->[Ver documentación de instalación](documentation/instalacion.md)
* Existe la opcion de desplegar con docker -> [Ver documentacion Docker](documentation/despliegue-docker.md)

###### Requisitos para la instalación:

- **Node.js** Entorno de ejecucion.
- **PNPM** Para instalar las librerías necesarias
- **Terminal Linux/cmd Windows** Para su instalación
- **Servidor Redis** Para su ejecución

## Descarga o clonación del repositorio

Se puede descargar desde el propio Github en el apartado -> code-> Donwload ZIP o mediante el comando de clonación en una terminal:

```
git clone https://github.com/matiasabarca49/Back-end-Proyecto-Clinica.git
```

## Instalación

Para su instalación consultar el documento -> [Instalación y configuración](documentation/instalacion.md)

## Acceso

El acceso se realiza mediante el navegador. 

 - En local a través de la dirección -> http://localhost:8080

## Licencia

Este proyecto se encuentra bajo la licencia MIT.

Esto significa que el código puede ser utilizado, modificado y distribuido libremente,
siempre que se mantenga el aviso de copyright original.

Ver archivo LICENSE para más información.