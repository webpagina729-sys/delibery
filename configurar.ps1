$ErrorActionPreference = 'Stop'
Set-Location -Path $PSScriptRoot

function Paso($n, $t) { Write-Host ''; Write-Host "── Paso $n · $t" -ForegroundColor Cyan }
function Revisar($que) { if ($LASTEXITCODE -ne 0) { Write-Host "✖ Falló: $que. Revisá el mensaje de arriba y volvé a correr el script." -ForegroundColor Red; exit 1 } }
function Clave() { node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64url'))" }

Paso 0 'Herramientas'
npm install
Revisar 'npm install'
npx wrangler whoami | Out-Null
if ($LASTEXITCODE -ne 0) { npx wrangler login; Revisar 'wrangler login' }

Paso 1 'Tablas de la base de datos'
npx wrangler d1 migrations apply delivery-ways --remote
Revisar 'tablas (¿ya salió bien la publicación desde GitHub?)'

Paso 2 'Claves secretas'
$compartida = Clave
$compartida | npx wrangler secret put CLAVE_DELIVERY
Revisar 'CLAVE_DELIVERY en delibery'
$compartida | npx wrangler secret put CLAVE_DELIVERY --name redsocialworker
Revisar 'CLAVE_DELIVERY en redsocialworker (Wayshop)'
Remove-Variable compartida
(Clave) | npx wrangler secret put SESION_CLAVE
Revisar 'SESION_CLAVE'
$vapid = (npx --yes web-push generate-vapid-keys --json | Out-String) | ConvertFrom-Json
$vapid.publicKey  | npx wrangler secret put VAPID_PUBLIC_KEY
Revisar 'VAPID_PUBLIC_KEY'
$vapid.privateKey | npx wrangler secret put VAPID_PRIVATE_KEY
Revisar 'VAPID_PRIVATE_KEY'
$vapid.publicKey  | npx wrangler secret put VAPID_PUBLIC_KEY --name redsocialworker
Revisar 'VAPID_PUBLIC_KEY en redsocialworker'
$vapid.privateKey | npx wrangler secret put VAPID_PRIVATE_KEY --name redsocialworker
Revisar 'VAPID_PRIVATE_KEY en redsocialworker'
Remove-Variable vapid
Write-Host '✔ Claves cargadas en los dos Workers' -ForegroundColor Green

Write-Host ''
Write-Host '✔ Listo. Abrí https://enviosadomicilio.revendeways.shop' -ForegroundColor Green
