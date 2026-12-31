# Delivery Ways: cómo ponerlo en marcha

Delivery Ways es un proyecto aparte de Wayshop. Vive en esta carpeta (`deliveryways`) y se publica en el Worker
**workerdelibery**, con el dominio **enviosadomicilio.revendeways.shop**.

## Una sola vez: configurar todo

1. Descomprimí la carpeta `deliveryways` en tu compu (por ejemplo, en `Descargas`).
2. Abrí **PowerShell** dentro de esa carpeta (en el Explorador: clic derecho en un espacio vacío → "Abrir en Terminal").
3. Si Windows no te deja correr scripts, escribí una vez:
   `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`
4. Escribí: `.\configurar.ps1`

El script:
- crea la base de datos y el espacio para fotos,
- publica el Worker,
- genera y carga las claves secretas en `workerdelibery` y en `redsocialworker` (Wayshop),
- conecta el dominio.

Si en algún momento te pide confirmar (por ejemplo, "Ok to proceed?" al crear las tablas), escribí `y` y Enter.
Si se abre el navegador para entrar a Cloudflare, aceptá con tu cuenta.

## Cada vez que haya cambios

Desde la carpeta `deliveryways`: `npm run deploy`

Para correr las pruebas antes (necesita Node 22.5 o más nuevo): `npm test`

## Claves que usa (las carga el script, no van en ningún archivo)

| Nombre | Dónde | Para qué |
|---|---|---|
| CLAVE_DELIVERY | workerdelibery y redsocialworker | Que solo Wayshop le pueda mandar pedidos al delivery |
| SESION_CLAVE | workerdelibery | Firmar las sesiones de los deliverys |
| VAPID_PUBLIC_KEY y VAPID_PRIVATE_KEY | los dos | Notificaciones en el celular |

## Notificaciones en el celular

- **Android (Chrome):** en Perfil → "Activar notificaciones" y aceptar.
- **iPhone:** primero Compartir → "Agregar a inicio", abrir Delivery Ways desde ese ícono, y ahí "Activar notificaciones".
