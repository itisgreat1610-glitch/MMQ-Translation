# MMQTranslator

Real-time direct speech and text translation studio for **Khmer, Vietnamese, Chinese, and English**, built with React, Vite, Express, WebSockets (`ws`), and Google Gemini.

## Run Locally

**Prerequisites:** Node.js `>= 22`

1. Install dependencies:
   ```bash
   npm install
   ```
2. Optional for live translation — copy `.env.example` to `.env` and set `GEMINI_API_KEY`:
   ```bash
   cp .env.example .env
   ```
   *(The server also boots cleanly without `GEMINI_API_KEY` for UI/preview testing.)*
3. Development mode:
   ```bash
   npm run dev
   ```
4. Production build & run:
   ```bash
   npm run build
   npm start
   ```

## Deploy

- **Render Free Tier (Singapore, no credit card):** Uses `render.yaml` (`healthCheckPath: /api/health`).
  - **Admin Panel & Internal Accounts:** Set `ADMIN_PASSWORD` and a free PostgreSQL `DATABASE_URL` (e.g., from Neon or Supabase) in Render Environment (`ADMIN_EMAIL` defaults to `gladtidingsstudents2026@gmail.com` and `APP_SECRET` is auto-generated). Sign in as Admin to paste/test your Gemini API key directly in the web UI, pause/resume translation, and create/disable internal user accounts.
  - **Keep-Awake:** When `RENDER_EXTERNAL_URL` is set (automatically provided by Render), the server self-pings `<RENDER_EXTERNAL_URL>/api/health` every 10 minutes to reduce free-tier spin-downs; set `KEEP_AWAKE=false` in Environment to disable it (disabled automatically in local development when `RENDER_EXTERNAL_URL` is unset).
- **Google Cloud Run (`asia-southeast1`):** Uses `Dockerfile` (`PORT=8080`, `--timeout=3600`, `--max-instances=1` for in-memory Group Rooms).
