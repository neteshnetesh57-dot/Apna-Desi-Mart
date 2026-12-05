# Apna Desi Mart

A responsive Hindi-first grocery storefront with product search, category filters, cart quantity controls, Cash on Delivery checkout, PostgreSQL-backed products and orders, and a protected admin dashboard.

## Deploy on Render

1. Connect this GitHub repository to a Render **Web Service**.
2. Build command: `npm install`
3. Start command: `npm start`
4. Add these environment variables in the Render service:

   - `DATABASE_URL` — PostgreSQL connection string
   - `ADMIN_PASSWORD` — strong, unique admin password
   - `SESSION_SECRET` — long, random secret used to sign admin sessions
   - `ADMIN_USER` — optional; defaults to `admin`

5. Ensure the PostgreSQL database is reachable from the web service, then deploy.

The server creates the `products` and `orders` tables on startup and inserts starter products only when the products table is empty.

## Store and admin

- Store: `/`
- Admin dashboard: `/admin`
- Health check: `/health`

Admin sessions expire after 12 hours. Login attempts are limited per IP address in the running server process. Use HTTPS (Render provides it) and keep all secrets in Render environment variables; never commit credentials.

## Current checkout/payment scope

Checkout accepts Cash on Delivery only. Orders are validated and saved in PostgreSQL, and the admin dashboard can manage products and update order statuses. No online payment gateway, automated SMS/WhatsApp notifications, delivery tracking, or customer order-history portal is configured.

## Operations

- Keep a backup of the PostgreSQL database.
- Use a strong admin password and rotate `SESSION_SECRET` if you suspect it has been exposed (this invalidates existing admin sessions).
- The login rate limiter is in-memory and resets when the server restarts; for multi-instance deployments, use a shared rate-limit store.
