# Guía: activar Google Wallet de verdad (sin pagar)

Para que el cliente toque «Agregar a Google Wallet» y la tarjeta quede en su Android, con los sellos al día solos.
El código ya está hecho (`supabase/functions/wallet-google/`). Lo que falta son cuentas a tu nombre y una llave,
y eso lo haces tú. Calcula unos 30 a 40 minutos.

> **Antes de empezar**
> - Necesitas el modo real con Supabase funcionando (ver `FUNCIONAMIENTO.md`). Sin eso, Google Wallet no tiene de dónde sacar los sellos.
> - Usa la cuenta de Google de SENTRY-CODE, no una personal: va a ser el «emisor» de las tarjetas de todas las barberías.
> - Google no cobra por la API de Wallet. Si en algún paso te pide tarjeta o medio de pago, **para ahí** y avísame.
> - La llave (archivo JSON) es como una clave: no la subas a GitHub, no la mandes por WhatsApp, Telegram ni correo, y no me la pegues en el chat.

---

## Paso 1. Crear el emisor (Issuer) en Google Pay & Wallet

1. Entra a **https://pay.google.com/business/console** con la cuenta de SENTRY-CODE.
2. Completa el formulario con el nombre comercial: **SENTRY-CODE**. Acepta los términos.
3. En el panel, en la tarjeta **Google Wallet API**, toca **Create a pass** y luego **Build your first pass**. Acepta los términos de la API.
4. Copia el **Issuer ID** (un número largo, aparece al entrar a «Google Wallet API»). Anótalo: lo usamos en el paso 6.

## Paso 2. Proyecto en Google Cloud y activar la API

1. Entra a **https://console.cloud.google.com** con la misma cuenta.
2. Si no tienes un proyecto, crea uno. Nombre sugerido: `sentry-wallet`.
3. Abre **https://console.cloud.google.com/apis/library/walletobjects.googleapis.com** y toca **Enable**
   (puede aparecer como «Google Wallet API» o «Google Pay for Passes API»).

## Paso 3. Cuenta de servicio y su llave

1. Abre **https://console.cloud.google.com/iam-admin/serviceaccounts/create**.
2. Nombre: `wallet-fidelidad`. Toca **CREATE AND CONTINUE** y después **DONE** (no hace falta darle roles).
3. Entra a la cuenta recién creada → pestaña **KEYS** → **ADD KEY** → **Create new key** → tipo **JSON** → **CREATE**.
4. Se descarga un archivo `.json`. Guárdalo en una carpeta tuya fuera de los proyectos (por ejemplo `Documentos\llaves\`).
5. Copia el correo de la cuenta de servicio: termina en `@sentry-wallet.iam.gserviceaccount.com` (o el nombre de tu proyecto).

## Paso 4. Darle permiso a la cuenta de servicio

1. Vuelve a **https://pay.google.com/business/console**.
2. Menú **Users** → **Invite a user**.
3. Pega el correo de la cuenta de servicio del paso 3. En **Access level** elige **Developer**. Toca **Invite**.

## Paso 5. Cuentas de prueba

Mientras Google no apruebe la cuenta (paso 9), solo pueden guardar la tarjeta las cuentas de prueba. Las tarjetas salen con la marca **[TEST ONLY]**.

1. En la consola de Google Pay & Wallet: **Google Wallet API** → pestaña **Manage** → **Set up test accounts**.
2. Agrega tu Gmail y el Gmail del barbero que haga de piloto (y los de 2 o 3 clientes de confianza, si quieren probar).

## Paso 6. Guardar los secretos en Supabase (esto lo haces tú)

En el proyecto de Supabase: **Edge Functions** → **Secrets** → agrega estos cuatro:

| Nombre | Valor |
|---|---|
| `GOOGLE_WALLET_CUENTA` | Abre el archivo `.json` del paso 3 con el Bloc de notas, copia **todo** el contenido y pégalo |
| `GOOGLE_WALLET_EMISOR` | El Issuer ID del paso 1 (solo los números) |
| `TARJETA_URL` | La dirección pública de la tarjeta, terminada en `/` (por ejemplo `https://fidelidad.sentry-code.cl/`) |
| `LOGO_POR_DEFECTO` | Opcional: un logo `https://…` para barberías sin logo publicado. Si no lo pones, va el ícono de la tarjeta |

Después de pegarlo, puedes borrar el `.json` del computador o dejarlo guardado en tu carpeta de llaves. Nunca dentro de `agencia-ia`.

## Paso 7. Publicar la función (lo hacemos juntos)

1. Tú inicias sesión en la herramienta de Supabase en el computador: `npx supabase login` (abre el navegador; la clave la pones tú).
2. Yo publico la función:
   ```
   npx supabase functions deploy wallet-google --no-verify-jwt --project-ref <id del proyecto>
   ```
   (`--no-verify-jwt` porque el cliente abre su tarjeta sin cuenta; la función revisa la sesión del barbero por su cuenta.)
3. Yo cambio `config.js`: `WALLET_GOOGLE: true`, y publico la página.

## Paso 8. Probar con tu celular Android

1. Registra un cliente de prueba con tu número en el panel y abre su tarjeta en tu Android (con la cuenta de prueba del paso 5).
2. Toca **Agregar a Google Wallet** → se abre Google → **Guardar**. La tarjeta debe aparecer con el color y nombre de la barbería y **[TEST ONLY]**.
3. En el panel, márcale una visita. En uno o dos minutos los sellos del Wallet deben subir (por ejemplo de 1/8 a 2/8).
4. Toca «Deshacer» y revisa que vuelva. Si algo no cambia, avísame: los errores quedan en **Edge Functions → wallet-google → Logs**.

## Paso 9. Abrirlo a todos los clientes

1. En la consola: menú izquierdo **Business Profile** → completa los datos del negocio. Puede pedir un «payments profile»: es para identificar a la empresa, no un cobro. Si te pide tarjeta, para y avísame.
2. **Google Wallet API** → **Get publishing access** → **Request publishing access**.
3. Google revisa y avisa por correo cuando aprueba (no dice en cuánto tiempo). Desde ahí cualquier cliente con Android puede guardarla y desaparece «[TEST ONLY]».

## Paso 10. Aviso de privacidad (Ley 21.719)

Agregar al aviso de la tarjeta una línea como: *«Si tocas "Agregar a Google Wallet", tu nombre, tus sellos y el código de tu tarjeta se envían a Google para guardarla en tu celular. Puedes quitarla del Wallet cuando quieras.»* Lo agrego yo cuando lo activemos.

---

## Qué hace cada pieza (para mí, o para quien lo mantenga)

- `supabase/functions/wallet-google/nucleo.js`: firma con la llave (RS256), pide el token a Google, arma la clase de cada barbería (nombre, color, logo) y el objeto de cada cliente (sellos «7/8», QR con el enlace de su tarjeta, código BU-0007), y los crea o actualiza.
- `supabase/functions/wallet-google/index.ts`: la función de Supabase. Acciones `guardar` (desde la tarjeta, con el enlace secreto), `actualizar` (después de marcar, canjear o deshacer; solo personal de esa barbería) y `actualizar_barberia` (cuando el dueño cambia los ajustes; solo el dueño).
- `datos-supabase.js`: con `WALLET_GOOGLE: true`, avisa a la función después de cada visita y muestra el botón real. Si Google falla, la visita igual queda marcada.
- Pruebas sin cuentas reales: `node --test supabase/functions/wallet-google/nucleo.test.mjs` (llave inventada y Google simulado).
- Logo: Google necesita una dirección `https`. Un logo subido desde Ajustes no sirve; hay que publicarlo (por ejemplo en `logos/`) y poner esa dirección.

## Apple Wallet

No se puede sin pagar: Apple exige la cuenta de desarrollador (US$99 al año) para firmar las tarjetas. En el modo real el botón de Apple queda escondido; en iPhone el cliente usa su tarjeta web o el ícono en la pantalla de inicio.
