# Política de seguridad

- **Nunca** subas secretos (claves, certificados, contraseñas, `.env`). Si ocurre: avisa al líder técnico,
  **rota** el secreto (`FORCE=1 make secrets`) y limpia el historial; borrar el archivo en un commit nuevo no basta.
- Reporta vulnerabilidades en privado al líder técnico, no en issues públicos.
- Cualquier cambio que amplíe privilegios (ACL, roles de BD, puertos, redes, capabilities) requiere revisión del
  equipo de seguridad (ver `CODEOWNERS`).
