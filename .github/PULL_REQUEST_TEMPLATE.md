## Qué cambia

<!-- Descripción breve. Enlaza el issue: Closes #123 -->

## Área

- [ ] edge-device  - [ ] backend-api  - [ ] frontend-dashboard  - [ ] database  - [ ] mqtt-broker / infra  - [ ] docs

## Checklist de seguridad (obligatorio)

- [ ] No incluye secretos, claves, certificados ni `.env` (revisé `git diff --cached`).
- [ ] Si toca `shared/contracts/`, actualicé **las tres** implementaciones y el vector de prueba.
- [ ] Cualquier entrada externa nueva se valida (esquema, tamaño, tipos).
- [ ] No amplía privilegios (roles de BD, ACL MQTT, capabilities, puertos, redes) sin justificarlo aquí.
- [ ] Los bind mounts nuevos llevan `:Z` y tienen su propio directorio por servicio.
- [ ] Si agrega un control o limitación, actualicé `docs/controles-seguridad.md` / `docs/limitaciones.md`.

## Cómo se probó

<!-- comandos, capturas, casos del plan de validación (docs/plan-validacion.md) -->
