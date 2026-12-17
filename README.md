# Estación Termográfica Human-in-the-Loop (HITL) — CIDESI

Plataforma web para la decodificación nativa de secuencias radiométricas `.ats` (FLIR A6751sc, 640×512, 14-bit, 127 FPS), pre-segmentación isotérmica de la piscina fundida, validación asistida por expertos y exportación de conjuntos de datos bajo el estándar COCO (`.json`) y máscaras binarias (`.png`).

## Requisitos Previos
- **Docker Desktop** (o Docker Engine + Docker Compose) instalado y en ejecución.

## Despliegue Rápido con Docker
1. Colocar los archivos radiométricos (ej. `RC1.ats`, `RC3.ats`) dentro de la carpeta `backend/dataset/`.
2. Verificar que exista el archivo de configuración `backend/.env` con las credenciales de PostgreSQL y MongoDB Atlas (ver `backend/.env.example`).
3. Abrir una terminal en la raíz del proyecto y ejecutar:
   ```bash
   docker compose up --build -d