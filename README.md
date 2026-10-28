# DevHandoff — production-oriented MVP

Real authentication, PostgreSQL persistence, protected API endpoints, verified email sign-up, and Razorpay payment verification. There is no mock login or fake purchase endpoint.

## Local Docker

1. Copy `.env.example` to `.env` and set strong values, including SMTP settings for account verification.
2. Set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` if you want paid listings.
3. Run:

```bash
docker compose up --build -d
```

4. Open `http://localhost:8001`.

The database is persistent in the `devhandoff_pg` Docker volume.

## Development workflow

Install Node.js 20+ and Docker Compose, then run `make install` and `make dev`. The frontend runs at `http://localhost:5173`, with API requests proxied to the local Express server. Use `make test` for unit tests, `make build` for the production frontend build, `make check` for tests/build/audit/image validation, or `make smoke` to start the Docker app and verify its API/database health.

Alternatively, open the repository in VS Code and choose **Reopen in Container**. The Dev Container starts PostgreSQL and a local Mailpit email inbox; run `npm run dev` in the integrated terminal. Open `http://localhost:8025` to view local verification emails. This inbox is only for development.

GitHub Actions runs tests, builds the frontend and production image, and validates Compose on pushes to `main` and pull requests.

## First account

Create an account from the UI. There are no fake/demo accounts.

New accounts must verify their email before signing in. Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, and `EMAIL_FROM` in `.env`; a syntactically valid address alone does not prove that the user can receive mail. Existing accounts are kept verified during database upgrades. Verification links expire after 24 hours, and the sign-in form can resend a link.

If you want seed data for development only:

```bash
docker compose exec app node server/seed.js
```

Set `SEED_PASSWORD` in `.env` first. Seed users are `jordan@campus.edu`, `ravi@campus.edu`, and `emi@campus.edu`.

## Production

Use a managed PostgreSQL instance and set `DATABASE_URL`, `JWT_SECRET`, `CLIENT_ORIGIN`, SMTP settings (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`), `RAZORPAY_KEY_ID`, and `RAZORPAY_KEY_SECRET` in the deployment environment. Build and run the container with port `8001` exposed.

Do not commit `.env`, database passwords, JWT secrets, or Razorpay secrets.

## API

- `POST /api/auth/register`
- `POST /api/auth/login`
- `POST /api/auth/verify-email`
- `POST /api/auth/resend-verification`
- `GET /api/auth/me`
- `GET /api/projects`
- `GET /api/projects/:id`
- `POST /api/projects` (auth)
- `PATCH /api/projects/:id/archive` (owner or admin)
- `DELETE /api/projects/:id` (listing owner; blocked if purchase records exist)
- `GET /api/admin/projects` (admin)
- `POST /api/fork-requests` (auth)
- `PUT /api/fork-requests/:id` (project owner)
- `GET /api/dashboard` (auth)
- `POST /api/payments/order` (auth + Razorpay)
- `POST /api/payments/verify` (auth + Razorpay signature)
- `GET /api/health`

## Admin account management (local Docker)

The Admin page lets an administrator list registered accounts, search by name/email/role, change roles, and delete accounts. Public registration cannot create an admin account.

Only a signed-in, email-verified user can create a project listing. Owners and administrators can archive or restore listings from the Dashboard or Admin page. Archived listings disappear from marketplace search, while owners, administrators, accepted collaborators, and buyers with a paid purchase retain access. Archived listings cannot accept new collaboration requests or purchases.

To permanently delete an unpurchased listing, sign in as its owner, open **Dashboard → My Projects**, and choose **Delete**. Listings with purchase records cannot be deleted; archive them to hide them from the marketplace without destroying purchase history.

1. Start by registering your own account in DevHandoff at `http://localhost:8001`.
2. From the project folder in Terminal, rebuild and restart the app so the schema and admin APIs are installed:

   ```bash
   docker compose up -d --build
   ```

   This keeps the existing `devhandoff_pg` database volume. Do **not** use `docker compose down -v`.
3. Promote your already-registered account, replacing the email with the exact email you used to register:

   ```bash
   docker compose exec app node server/promote-admin.js your-email@example.com
   ```

4. Sign out of DevHandoff and sign back in. The **Admin** tab should appear in the top navigation.
5. Open **Admin** to manage accounts. Account deletion is permanent and cascades to that user's projects, collaboration requests, and buyer purchase records. Accounts that own projects with purchase records cannot be deleted, preserving sales history. The app also prevents deleting your own signed-in account or removing the last administrator.

If the command says no account was found, first register using that exact email. Run the command only against the local Docker app/database; it will not promote an account in a separate online deployment or database.
