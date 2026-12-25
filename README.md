# Control de lugares charter

## Subir a Railway
1. Sube esta carpeta a un repo **privado** nuevo en GitHub (por ejemplo `control-lugares`).
2. En Railway: New Project > Deploy from GitHub repo > elige el repo. Usa el Dockerfile solo.
3. En el mismo proyecto: New > Database > PostgreSQL.
4. En el servicio web, pestaña Variables:

| Variable | Valor |
|---|---|
| DATABASE_URL | ${{Postgres.DATABASE_URL}} |
| ADMIN_USER | tu usuario |
| ADMIN_PASSWORD | tu contraseña (8 caracteres o más) |
| CHARTERLOP_USER | usuario de admin.charterlop.com.mx |
| CHARTERLOP_PASS | contraseña de admin.charterlop.com.mx |

5. Settings > Networking > Generate Domain.
6. Entra, abre "Equipo" y crea un usuario para cada persona.

Las tablas se crean solas. ADMIN_USER y ADMIN_PASSWORD solo se usan en el primer arranque.

## Cómo funciona
- Es solo un registro: no reserva ni cancela en Charter LOP. Eso se hace a mano en su sistema.
- Cada usuario ve y modifica solo sus reservas; el administrador ve todas.
  Los asientos ocupados se bloquean para todos, sin mostrar de quién es la reserva.
- Un asiento no se puede repetir en el mismo destino + fecha de salida + número de autobús.
  El origen no se toma en cuenta: si hay dos autobuses, usa autobús 1 y 2.
- Eliminar un registro no cancela nada en Charter LOP. Los asientos siguen bloqueados y queda un
  recordatorio hasta marcar "Ya los liberé". El historial se conserva.
- Anticipo: 7 días hábiles (no descuenta días festivos).
- Liquidación: 1-4 asientos 7 días antes; 5-9, 15; 10-19, 21; 20 o más, 30.
- "Traer de Charter LOP" solo llena el formulario; se guarda hasta que presionas Guardar.
