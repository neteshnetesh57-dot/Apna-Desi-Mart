const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { Pool } = require("pg");

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const SESSION_SECRET = process.env.SESSION_SECRET;
const DATABASE_URL = process.env.DATABASE_URL;

if (!ADMIN_PASSWORD || !SESSION_SECRET || !DATABASE_URL) {
  console.error("Missing required environment variables: ADMIN_PASSWORD, SESSION_SECRET, DATABASE_URL");
  process.exit(1);
}
if (ADMIN_PASSWORD.length < 10 || SESSION_SECRET.length < 32) {
  console.error("ADMIN_PASSWORD must be 10+ characters and SESSION_SECRET must be 32+ characters.");
  process.exit(1);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false
});

app.use(express.json({ limit: "100kb" }));
app.use(express.static(path.join(__dirname, "public")));

const defaults = [
  ["Aata 5 kg", "🌾", 260], ["Chawal 5 kg", "🍚", 350],
  ["Toor Dal 1 kg", "🫘", 150], ["Cooking Oil 1 L", "🫒", 140],
  ["Cheeni 1 kg", "🍬", 48], ["Chai Patti 250 g", "🍵", 120],
  ["Aloo 1 kg", "🥔", 30], ["Pyaz 1 kg", "🧅", 35]
];

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS products (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      emoji TEXT NOT NULL DEFAULT '🛍️',
      price NUMERIC(10,2) NOT NULL CHECK (price >= 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS orders (
      id BIGSERIAL PRIMARY KEY,
      customer_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      address TEXT NOT NULL,
      items JSONB NOT NULL,
      total NUMERIC(10,2) NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'COD',
      status TEXT NOT NULL DEFAULT 'New',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  const { rows } = await pool.query("SELECT COUNT(*)::int AS count FROM products");
  if (rows[0].count === 0) {
    for (const [name, emoji, price] of defaults) {
      await pool.query("INSERT INTO products(name, emoji, price) VALUES($1,$2,$3)", [name, emoji, price]);
    }
  }
}

function sign(value) {
  return crypto.createHmac("sha256", SESSION_SECRET).update(value).digest("hex");
}
function makeSession() {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + 12 * 60 * 60 * 1000 })).toString("base64url");
  return payload + "." + sign(payload);
}
function isAdmin(req, res, next) {
  const token = (req.headers.cookie || "").split(";").map(x => x.trim()).find(x => x.startsWith("adm_session="))?.slice("adm_session=".length);
  if (!token) return res.status(401).json({ error: "Admin login required" });
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return res.status(401).json({ error: "Invalid session" });
  const expected = Buffer.from(sign(payload));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return res.status(401).json({ error: "Invalid session" });
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (data.exp < Date.now()) return res.status(401).json({ error: "Session expired" });
  } catch { return res.status(401).json({ error: "Invalid session" }); }
  next();
}
function cleanProduct(body) {
  const name = String(body.name || "").trim();
  const emoji = String(body.emoji || "🛍️").trim().slice(0, 12) || "🛍️";
  const price = Number(body.price);
  if (!name || name.length > 100 || !Number.isFinite(price) || price < 0 || price > 10000000) return null;
  return { name, emoji, price };
}

app.get("/health", (req, res) => res.json({ status: "ok", store: "Apna Desi Mart" }));
app.get("/api/products", async (req, res, next) => {
  try {
    const { rows } = await pool.query("SELECT id, name, emoji, price FROM products ORDER BY id");
    res.json(rows);
  } catch (e) { next(e); }
});

app.post("/api/orders", async (req, res, next) => {
  try {
    const name = String(req.body.name || "").trim();
    const phone = String(req.body.phone || "").trim();
    const address = String(req.body.address || "").trim();
    const cart = req.body.items;
    if (!name || name.length > 100 || !/^[0-9+\-\s]{10,16}$/.test(phone) || !address || address.length > 500 || !Array.isArray(cart) || !cart.length) {
      return res.status(400).json({ error: "Naam, sahi mobile number, address aur cart zaroori hain." });
    }
    const ids = cart.map(x => Number(x.productId)).filter(Number.isInteger);
    if (ids.length !== cart.length) return res.status(400).json({ error: "Invalid cart." });
    const { rows: products } = await pool.query("SELECT id, name, emoji, price FROM products WHERE id = ANY($1::int[])", [ids]);
    const byId = new Map(products.map(p => [p.id, p]));
    const items = [];
    let total = 0;
    for (const entry of cart) {
      const product = byId.get(Number(entry.productId));
      const qty = Number(entry.quantity);
      if (!product || !Number.isInteger(qty) || qty < 1 || qty > 99) return res.status(400).json({ error: "Cart mein invalid product/quantity hai." });
      const price = Number(product.price);
      items.push({ productId: product.id, name: product.name, emoji: product.emoji, price, quantity: qty });
      total += price * qty;
    }
    const result = await pool.query(
      "INSERT INTO orders(customer_name, phone, address, items, total, payment_method) VALUES($1,$2,$3,$4,$5,'COD') RETURNING id",
      [name, phone, address, JSON.stringify(items), total]
    );
    res.status(201).json({ message: "Order place ho gaya!", orderId: result.rows[0].id, total });
  } catch (e) { next(e); }
});

app.post("/api/admin/login", (req, res) => {
  const password = String(req.body.password || "");
  const a = Buffer.from(password);
  const b = Buffer.from(ADMIN_PASSWORD);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: "Password galat hai." });
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `adm_session=${makeSession()}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure}`);
  res.json({ ok: true });
});
app.post("/api/admin/logout", isAdmin, (req, res) => {
  res.setHeader("Set-Cookie", "adm_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
  res.json({ ok: true });
});
app.get("/api/admin/me", isAdmin, (req, res) => res.json({ ok: true }));

app.get("/api/admin/products", isAdmin, async (req, res, next) => {
  try {
    const { rows } = await pool.query("SELECT id, name, emoji, price FROM products ORDER BY id");
    res.json(rows);
  } catch (e) { next(e); }
});
app.post("/api/admin/products", isAdmin, async (req, res, next) => {
  try {
    const p = cleanProduct(req.body);
    if (!p) return res.status(400).json({ error: "Product name aur valid price bharein." });
    const { rows } = await pool.query("INSERT INTO products(name,emoji,price) VALUES($1,$2,$3) RETURNING id,name,emoji,price", [p.name,p.emoji,p.price]);
    res.status(201).json(rows[0]);
  } catch (e) { next(e); }
});
app.put("/api/admin/products/:id", isAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id), p = cleanProduct(req.body);
    if (!Number.isInteger(id) || !p) return res.status(400).json({ error: "Product details sahi bharein." });
    const { rows } = await pool.query("UPDATE products SET name=$1,emoji=$2,price=$3 WHERE id=$4 RETURNING id,name,emoji,price", [p.name,p.emoji,p.price,id]);
    if (!rows.length) return res.status(404).json({ error: "Product nahi mila." });
    res.json(rows[0]);
  } catch (e) { next(e); }
});
app.delete("/api/admin/products/:id", isAdmin, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid product." });
    const result = await pool.query("DELETE FROM products WHERE id=$1", [id]);
    if (!result.rowCount) return res.status(404).json({ error: "Product nahi mila." });
    res.json({ ok: true });
  } catch (e) { next(e); }
});
app.get("/api/admin/orders", isAdmin, async (req, res, next) => {
  try {
    const { rows } = await pool.query("SELECT id,customer_name,phone,address,items,total,payment_method,status,created_at FROM orders ORDER BY created_at DESC LIMIT 200");
    res.json(rows);
  } catch (e) { next(e); }
});
app.patch("/api/admin/orders/:id", isAdmin, async (req, res, next) => {
  try {
    const allowed = ["New", "Accepted", "Packed", "Out for delivery", "Delivered", "Cancelled"];
    const status = String(req.body.status || "");
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || !allowed.includes(status)) return res.status(400).json({ error: "Invalid order status." });
    const { rows } = await pool.query("UPDATE orders SET status=$1 WHERE id=$2 RETURNING id,status", [status,id]);
    if (!rows.length) return res.status(404).json({ error: "Order nahi mila." });
    res.json(rows[0]);
  } catch (e) { next(e); }
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: "Server error. Kripya thodi der baad koshish karein." });
});

initDb().then(() => app.listen(PORT, () => console.log("Apna Desi Mart running on port " + PORT)))
  .catch(err => { console.error("Database initialization failed:", err); process.exit(1); });
