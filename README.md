# Technologist Academy Node Service Template

A starter repository for building Node.js HTTP services in the Technologist Academy.

It gives you a working Express service with TypeScript and a production build already wired together, so you can start writing features. Out of the box it exposes a single `GET /health` endpoint that reports service status and uptime.

## Requirements

| Tool | Version | Notes |
| --- | --- | --- |
| [nvm](https://github.com/nvm-sh/nvm) | latest | Required. Manages your Node version per project. |
| Node.js | 22 | Pinned in [.nvmrc](.nvmrc). Install it with nvm, not with a system installer. |
| npm | 10+ | Ships with Node 22. |

Install nvm, then from the repository root run:

```sh
nvm install   # reads .nvmrc and installs Node 22
nvm use       # switches this shell to Node 22
```

Run `nvm use` every time you open a new terminal in this project, or configure your shell to do it automatically. Using a different Node version may cause confusing build failures.

Verify you are on the right version:

```sh
node -v   # should print v22.x.x
```

## Quick start

```sh
nvm use
npm ci             # install exact dependency versions from package-lock.json
cp .env.example .env
npm run dev        # start the service with hot reload
```

Then in another terminal:

```sh
curl http://localhost:3000/health
# {"status":"ok","uptime":1.234}
```

Use `npm ci` rather than `npm install`. It installs the exact versions recorded in `package-lock.json`, so everyone on the team runs identical dependencies. Use `npm install` only when you are deliberately adding or upgrading a package.

Run frontend tests with `npm test`. Vitest supplies a test-only CSRF secret
when `CSRF_SECRET` is not set; the running application still requires its own
secret.

## Registration rollout

Deploy this frontend before the backend registration change. It accepts both the
legacy registration responses and the new neutral response, and always directs
users to sign in separately. The legacy backend still reveals duplicate emails
through its API until the backend update is deployed. After updating the backend,
verify registration and sign-in, then remove the legacy compatibility in a
follow-up change. Do not deploy the new backend with the old frontend.

## Google sign-in

Set `GOOGLE_CLIENT_ID` and `GOOGLE_REDIRECT_URI` in the frontend environment.
The redirect URI must be the exact public URL ending in
`/auth/google/callback`. Configure the matching client ID and redirect URI, plus
`GOOGLE_CLIENT_SECRET`, in the backend environment. Keep the client secret out
of the frontend and source control. For Docker Compose, provide the client ID
and redirect URI in the workspace `.env`; keep the secret in the backend's
environment file.

## Docker

The [Dockerfile](Dockerfile) provides a `development` target and a default
production image. Both include the Nunjucks templates and static assets.
Production builds also type-check the server and compile Tailwind CSS.

From the parent workspace directory, start the frontend, backend, and database:

```sh
docker compose up --build -d
```

On the company network, use the existing approved CA bundle and override:

```sh
docker compose -f docker-compose.yml -f docker-compose.corporate.yml up --build -d
```

The frontend is available at <http://localhost:3001>; set `FRONTEND_PORT` to
change the host port. Compose sets `API_ADDRESS=http://backend:3000` so the
frontend server can reach the backend on the Docker network.

Azure Container Apps deployments set `TRUST_AZURE_INGRESS=true` to trust the
single ingress hop for client IP rate limiting. Leave this unset unless all
requests reach the app through that ingress; direct access could spoof client IPs.

Development mounts source, templates, and public assets, but keeps Linux
dependencies and generated CSS inside Docker rather than using host
`node_modules`. CSS is compiled on startup. After changing Tailwind classes,
rebuild CSS with:

```sh
docker compose exec frontend npm run build:css
```

Build and run production from this repository:

```sh
docker build -t team-c-frontend .
docker run --rm -p 3001:3000 \
  -e API_ADDRESS=http://your-backend-host:3000 team-c-frontend
```

Use the same shared API URL requirement when running production.

On networks requiring HTTPS inspection trust, pass the approved PEM CA bundle:

```sh
docker build --no-cache \
  --secret id=corporate_ca,src=/absolute/path/company-ca.crt \
  -t team-c-frontend .
```

Keep TLS verification enabled. Runtime environment files, host dependencies,
and locally generated CSS are excluded from the build context.

## Making it your own

After clicking **Use this template** on GitHub and creating your own repository:

1. Clone your new repository and run the quick start steps above.
2. Update the identity fields in [package.json](package.json):
   - `name` — your service name in kebab-case, e.g. `booking-service`
   - `description` — one line describing what your service does
   - `author` and `license`
   - `version` — reset to `0.1.0` if you prefer to start fresh
3. Replace this README with documentation for your own service.
4. Update `PORT` in [.env.example](.env.example) if your service should default to a different port, and keep it in sync with your own `.env`.
5. Delete or replace the sample `/health` route once you have real endpoints — though keeping a health check is good practice for deployments.

Never commit your `.env` file. It is already listed in [.gitignore](.gitignore); `.env.example` is the committed template that documents which variables are needed.

### Local Stripe test checkout

For the test-only backend integration, set these frontend environment variables:

```text
STRIPE_CHECKOUT_ENABLED=true
STRIPE_FRONTEND_ORIGIN=http://localhost:3101
API_ADDRESS=http://localhost:3100
PORT=3101
CSRF_SECRET=<a-random-local-secret>
```

The origin must match the browser URL and the backend's
`STRIPE_FRONTEND_ORIGIN`. Follow the backend's local Stripe instructions and
keep the Stripe CLI webhook listener running. Checkout redirects to Stripe's
hosted test page; the confirmation page waits for a verified payment rather
than treating the browser redirect as proof of payment. Backing out of Stripe
automatically submits an authenticated, same-origin cancellation to release
reserved stock and restore the basket. The return link includes a checkout-specific
token, which is checked before automatically submitting; a plain GET does not
cancel anything. Older checkout links, or browsers without JavaScript, show a
manual cancellation button. Closing the Stripe tab without returning leaves the
reservation until the session expires.

Browser Back or navigating directly to the shop does not cancel an unpaid
checkout, including when a tab is duplicated. Basket and account pages show
unfinished checkouts with payment status and Resume/Cancel controls. Use Cancel
to release the reservation and restore the basket, or Resume to continue payment.
Recovery failures are displayed rather than silently leaving a misleading empty
basket.

Start the frontend from this directory:

```sh
set -a
source .env.stripe.local
set +a
npm run dev
```

Then open <http://localhost:3101>, register or sign in, add an available product
to the basket, and choose checkout. Use a Stripe test card from the Pending
Studios sandbox; never use a real card.

### Hosted dev sandbox checkout

Set `STRIPE_FRONTEND_ORIGIN` to the exact public HTTPS frontend origin,
`API_ADDRESS` to the private backend origin, and enable
`STRIPE_CHECKOUT_ENABLED=true` only after deploying the backend's dev sandbox
support and its database migration. The existing local mode still works.

Register `https://<frontend-host>/stripe/webhook` in the same Stripe sandbox.
This unauthenticated, JSON-only endpoint relays the original request bytes and
`Stripe-Signature` header to the backend without forwarding cookies. The
backend verifies signatures; failed deliveries keep their failure status so
Stripe can retry. Redirects are not followed and backend requests time out
after ten seconds. The route is disabled when checkout is disabled.

The demo notice and test-card instructions appear only on Stripe's hosted
payment page, not throughout the shop. Real card details must never be used.
The Stripe keys belong only in the backend's Key Vault configuration, never
the frontend.

When updating an already-enabled deployment, deploy the matching backend before
the frontend: the frontend needs its checkout ID and order recovery metadata.

## Scripts

| Script | Command | What it does |
| --- | --- | --- |
| `npm run dev` | `tsx watch src/index.ts` | Runs the service from TypeScript source and restarts on file changes. Use this while developing. |
| `npm run lint` | `biome check` | Checks formatting, imports and lint rules without changing files. |
| `npm run lint:fix` | `biome check --write` | Applies safe automatic fixes; review any remaining diagnostics manually. |
| `npm run typecheck` | `tsc` | Checks types without emitting files. |
| `npm run build` | `tsc` then `esbuild` | Type-checks, then bundles the service into `dist/index.js` for production. |
| `npm start` | `node dist/index.js` | Runs the built output. Requires `npm run build` first. |
Before pushing, run `npm run typecheck` and `npm run build`.

Biome follows `.gitignore`, so generated bundles, generated CSS and test reports
are excluded from checks. Source files and hand-written public assets remain
checked.

## Secret scanning

The [Secret scanning workflow](.github/workflows/gitleaks.yml) runs Gitleaks
on every opened, reopened, or updated pull request. It scans all commits unique
to the pull request, not just the final files, and fails if a secret is detected.
Findings are redacted in the job logs. No Gitleaks license secret is required.

## Project structure

```
.
├── src/
│   ├── index.ts          # entry point: config, server startup, shutdown
│   └── app.ts            # builds the Express app and registers routes
├── .env                  # your local secrets and config (not committed)
├── .env.example          # template listing required env variables
├── .github/              # GitHub configuration
├── .gitignore            # files git should ignore
├── .npmrc                # pins the public npm registry for this project
├── .nvmrc                # the Node version this project uses
├── package.json          # project metadata, scripts and dependencies
├── package-lock.json     # exact dependency versions, committed
└── tsconfig.json         # TypeScript compiler and type-checking options
```

Generated folders — `node_modules/` and `dist/` — are ignored by git and safe to delete and regenerate.

### Why `app.ts` and `index.ts` are separate

[src/app.ts](src/app.ts) creates and configures the Express app but never starts listening. [src/index.ts](src/index.ts) reads configuration and starts the server. Keeping those responsibilities separate makes route registration independent from server startup.

## Adding a new route

Say you want a `GET /bookings` endpoint.

**1. Create the router** in `src/controllers/bookings.ts`:

```ts
import { Router, type Request, type Response } from 'express'

export const bookingsRouter = Router()

bookingsRouter.get('/', (_req: Request, res: Response) => {
  res.json({ bookings: [] })
})
```

**2. Register it** in [src/app.ts](src/app.ts):

```ts
import { bookingsRouter } from './controllers/bookings'

// inside createApp(), before `return app`
app.use('/bookings', bookingsRouter)
```

Imports do not need a `.js` extension — this project is configured for bundler-style module resolution.

**3. Verify:**

```sh
npm run typecheck
npm run build
```

If your route reads a JSON request body, add `app.use(express.json({ limit: '100kb' }))` in `createApp()` before your routes.

## Configuration

Environment variables are loaded from `.env` by [dotenv](https://github.com/motdotla/dotenv) at startup.

| Variable | Required | Description |
| --- | --- | --- |
| `PORT` | yes | Port the service listens on. The service exits at startup if it is missing or invalid. |
| `TRUST_AZURE_INGRESS` | no | Set to `true` only when all requests reach the app through Azure Container Apps HTTP ingress. Trusts the one ingress hop and its rightmost forwarded client IP; direct access must not be possible. Defaults to disabled. |

The server binds to `0.0.0.0` so it is reachable from outside a container. Add new variables to both your `.env` and [.env.example](.env.example).

## Troubleshooting

**`Cannot find module` or unexpected type errors** — you may be on the wrong Node version. Run `nvm use`, then `rm -rf node_modules && npm ci`.

**`PORT environment variable is not set`** — you have not created your `.env`. Run `cp .env.example .env`.

**`EADDRINUSE`** — another process is already using that port. Stop it, or change `PORT` in `.env`.

**`npm start` fails with a missing file** — run `npm run build` first to generate `dist/`.
