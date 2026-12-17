# Local HTTPS for phone testing

Phones require a **secure context** for `getUserMedia`. `http://192.168.x.x:3000`
is not a secure context. `http://localhost` works only on the same device. A
self-signed certificate that the phone does not trust is insufficient.


## Opção rápida verificada (sem Docker): Next dev HTTPS + mkcert

Com `mkcert` instalado, gere um certificado para o IP do Mac na rede local e rode o
dev server com TLS (a API pode ficar só em `127.0.0.1`; o Next faz proxy de `/api`):

```bash
IP=$(ipconfig getifaddr en0)
mkdir -p infra/certs
mkcert -cert-file infra/certs/motioncoach.local.pem \
       -key-file infra/certs/motioncoach.local-key.pem \
       motioncoach.local localhost 127.0.0.1 "$IP"

# API local (exemplo)
cd apps/api && DATABASE_URL=... uv run uvicorn app.main:app --host 127.0.0.1 --port 8100 &
cd ../..
cd apps/web
API_ORIGIN=http://127.0.0.1:8100 pnpm exec next dev -H 0.0.0.0 -p 3443 \
  --experimental-https \
  --experimental-https-key ../../infra/certs/motioncoach.local-key.pem \
  --experimental-https-cert ../../infra/certs/motioncoach.local.pem
```

No iPhone (mesma Wi-Fi):
1. AirDrop `infra/certs/motioncoach-rootCA.pem` (cópia pública de `mkcert -CAROOT/rootCA.pem`);
2. Ajustes → Perfil baixado → Instalar; depois Ajustes → Geral → Sobre →
   Ajustes de Confiança de Certificados → ativar confiança total para o root CA mkcert;
3. Safari → `https://<IP>:3443` (ex.: `https://192.168.1.43:3443`). Se houver aviso
   de certificado, a confiança não foi concluída — não prossiga;
4. Compartilhar → Adicionar à Tela de Início para usar como PWA instalado;
5. Permitir câmera no prompt. Se o Mac pedir firewall, permita o node/Next na rede local.

Se o IP do Mac mudar, gere o certificado novamente com o novo IP (SAN) e atualize a URL.
Não faça port-forward nem exponha essa instância local-demo à internet.

## Option A — Trusted local certificates with mkcert + Caddy

1. Install mkcert and create a local CA (trusted on this Mac):
   ```bash
   brew install mkcert
   mkcert -install
   ```
2. Pick a LAN hostname that resolves to this Mac, e.g. add to `/etc/hosts` on the
   Mac and (if needed) your router/phone DNS:
   ```
   192.168.1.50  motioncoach.local
   ```
   Find the Mac LAN IP with `ipconfig getifaddr en0`.
3. Generate a certificate for the hostname in `infra/certs` (gitignored):
   ```bash
   mkdir -p infra/certs
   mkcert -cert-file infra/certs/motioncoach.local.pem \
          -key-file infra/certs/motioncoach.local-key.pem \
          motioncoach.local 192.168.1.50
   ```
4. Start the stack with the optional TLS profile (Docker required):
   ```bash
   docker compose up -d db
   docker compose --profile tls up -d
   ```
   `infra/Caddyfile` terminates HTTPS on 443 and proxies to the web container.
5. **Trust the mkcert root CA on the phone** (required):
   - Locate the root CA on the Mac: `mkcert -CAROOT` → `rootCA.pem`.
   - iPhone (iOS Safari): transfer `rootCA.pem` to the phone, install profile
     (Settings → General → VPN & Device Management), then enable full trust in
     Settings → General → About → Certificate Trust Settings → toggle full trust.
   - Android: transfer `rootCA.pem` and install as a CA certificate (Settings →
     Security → Encryption & credentials → Install a certificate → CA certificate).
     Android apps may not trust user CAs (Android 7+), but Chrome and installed PWA
     browser pages generally do once the user CA is installed. Verify on the device.
6. Open `https://motioncoach.local/` on the phone. If the certificate is not trusted
   or the hostname does not resolve, stop and fix trust/DNS — do not bypass warnings.
7. Restrict firewall exposure to the local network only. Do **not** port-forward or
   publish the local demo backend publicly; no public tunneling by default.

## Authentication warning

`AUTH_MODE=local_demo` must stay bound to localhost/LAN for a short-lived trusted
test. For any shared/remote deployment use `AUTH_MODE=bearer` (or a vetted OIDC
session layer), HTTPS and an exact origin allowlist.

## Option B — Hosted HTTPS on your phone

A phone can also test against a hosted HTTPS deployment (separate infrastructure,
may have costs). Configure `APP_ORIGIN` to the exact HTTPS origin and serve the web
app and API same-origin behind TLS. Do not use a public tunnel to expose an
unauthenticated local backend without authentication.

## iOS/Android caveats

- Locking the phone stops camera and speech; the app never promises background
  camera. Reopening requires a user action to resume.
- Installed PWA behavior differs across browsers/versions; run the manual checklist
  in `docs/DEVICE_TEST_CHECKLIST.md` before claiming compatibility.
