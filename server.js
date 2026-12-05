const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { Pool } = require("pg");
const app = express();
app.set("trust proxy", 1);
const PORT = process.env.PORT || 3000;
const ADMIN_USER = process.env.ADMIN_USER || "admin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const SESSION_SECRET = process.env.SESSION_SECRET;
if (!process.env.DATABASE_URL || !ADMIN_PASSWORD || !SESSION_SECRET) {
  console.error("Missing DATABASE_URL, ADMIN_PASSWORD, or SESSION_SECRET");
  process.exit(1);
}
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL.includes("render.com") ? { rejectUnauthorized: false } : undefined });
app.use(express.json({ limit: "3mb" }));
app.use(express.static(__dirname));
const defaults = [
 ["Aata 5 kg","🌾",260,"अनाज"],["Chawal 5 kg","🍚",350,"अनाज"],["Toor Dal 1 kg","🫘",150,"दालें"],
 ["Cooking Oil 1 L","🫒",140,"तेल"],["Cheeni 1 kg","🍬",48,"रोज़मर्रा"],["Chai Patti 250 g","🍵",120,"रोज़मर्रा"],
 ["Aloo 1 kg","🥔",30,"सब्ज़ियाँ"],["Pyaz 1 kg","🧅",35,"सब्ज़ियाँ"]
];
async function init(){
 await pool.query(`CREATE TABLE IF NOT EXISTS products(id BIGSERIAL PRIMARY KEY,name TEXT NOT NULL,emoji TEXT NOT NULL DEFAULT '🛒',price NUMERIC(10,2) NOT NULL CHECK(price>=0),active BOOLEAN NOT NULL DEFAULT TRUE,created_at TIMESTAMPTZ DEFAULT NOW())`);
 await pool.query("ALTER TABLE products ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'अन्य'");
 await pool.query("ALTER TABLE products ADD COLUMN IF NOT EXISTS image TEXT NOT NULL DEFAULT ''");
 await pool.query("ALTER TABLE products ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT ''");
 await pool.query("ALTER TABLE products ADD COLUMN IF NOT EXISTS stock INTEGER NOT NULL DEFAULT 100 CHECK(stock>=0)");
 await pool.query("ALTER TABLE products ADD COLUMN IF NOT EXISTS unit TEXT NOT NULL DEFAULT 'पीस'");
 await pool.query("UPDATE products SET category=CASE name WHEN $$Aata 5 kg$$ THEN $$अनाज$$ WHEN $$Chawal 5 kg$$ THEN $$अनाज$$ WHEN $$Toor Dal 1 kg$$ THEN $$दालें$$ WHEN $$Cooking Oil 1 L$$ THEN $$तेल$$ WHEN $$Cheeni 1 kg$$ THEN $$रोज़मर्रा$$ WHEN $$Chai Patti 250 g$$ THEN $$रोज़मर्रा$$ WHEN $$Aloo 1 kg$$ THEN $$सब्ज़ियाँ$$ WHEN $$Pyaz 1 kg$$ THEN $$सब्ज़ियाँ$$ ELSE category END WHERE category=$$अन्य$$");
 await pool.query(`CREATE TABLE IF NOT EXISTS orders(id BIGSERIAL PRIMARY KEY,customer_name TEXT NOT NULL,phone TEXT NOT NULL,address TEXT NOT NULL,payment_method TEXT NOT NULL DEFAULT 'COD',total NUMERIC(10,2) NOT NULL,status TEXT NOT NULL DEFAULT 'New',items JSONB NOT NULL,created_at TIMESTAMPTZ DEFAULT NOW())`);
 await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS state TEXT NOT NULL DEFAULT ''");
 await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS pincode TEXT NOT NULL DEFAULT ''");
 await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_charge NUMERIC(10,2) NOT NULL DEFAULT 0");
 await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_charge NUMERIC(10,2) NOT NULL DEFAULT 0");
 await pool.query("CREATE TABLE IF NOT EXISTS shipping_rules(id BIGSERIAL PRIMARY KEY,state TEXT NOT NULL,pincode TEXT NOT NULL DEFAULT '',delivery_charge NUMERIC(10,2) NOT NULL CHECK(delivery_charge>=0),shipping_charge NUMERIC(10,2) NOT NULL CHECK(shipping_charge>=0),created_at TIMESTAMPTZ DEFAULT NOW(),UNIQUE(state,pincode))");
 const c=await pool.query("SELECT COUNT(*)::int AS n FROM products");
 if(!c.rows[0].n) for(const p of defaults) await pool.query("INSERT INTO products(name,emoji,price,category) VALUES($1,$2,$3,$4)",p);
}
function validProductImage(image){if(!image)return true;const v=String(image);if(/^https:\/\//i.test(v))return v.length<=2000;const m=v.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);if(!m)return false;const bytes=Buffer.from(m[2],"base64");return bytes.length>0&&bytes.length<=2*1024*1024}
function token(){return crypto.randomBytes(32).toString("hex")}
function sign(payload){const body=Buffer.from(JSON.stringify(payload)).toString("base64url");const sig=crypto.createHmac("sha256",SESSION_SECRET).update(body).digest("base64url");return body+"."+sig}
function auth(req,res,next){
 const header=req.headers.authorization||"";
 if(!header.startsWith("Bearer "))return res.status(401).json({error:"Login required"});
 const t=header.slice(7).split(".");
 if(t.length!==2||!t[0]||!t[1])return res.status(401).json({error:"Invalid session"});
 const expected=crypto.createHmac("sha256",SESSION_SECRET).update(t[0]).digest("base64url");
 const expectedBuffer=Buffer.from(expected), suppliedBuffer=Buffer.from(t[1]);
 if(expectedBuffer.length!==suppliedBuffer.length||!crypto.timingSafeEqual(expectedBuffer,suppliedBuffer))return res.status(401).json({error:"Invalid session"});
 let p;try{p=JSON.parse(Buffer.from(t[0],"base64url").toString())}catch{return res.status(401).json({error:"Invalid session"})}
 if(!Number.isFinite(p.exp)||p.exp<Date.now())return res.status(401).json({error:"Session expired"});
 next();
}
const loginAttempts=new Map();
const LOGIN_WINDOW=15*60*1000,LOGIN_MAX=8;
function loginLimit(req,res,next){
 const now=Date.now(),key=req.ip;
 if(loginAttempts.size>5000)for(const [ip,entry] of loginAttempts)if(now-entry.start>LOGIN_WINDOW)loginAttempts.delete(ip);
 let entry=loginAttempts.get(key);
 if(!entry||now-entry.start>LOGIN_WINDOW){entry={start:now,count:0};loginAttempts.set(key,entry)}
 if(entry.count>=LOGIN_MAX){res.set("Retry-After",String(Math.ceil((LOGIN_WINDOW-(now-entry.start))/1000)));return res.status(429).json({error:"बहुत अधिक प्रयास हुए। 15 मिनट बाद फिर कोशिश करें।"})}
 next();
}
app.get("/health",async(req,res)=>{try{await pool.query("SELECT 1");res.json({status:"ok",store:"Apna Desi Mart",database:"connected"})}catch(e){res.status(503).json({status:"error"})}});
app.get("/api/products",async(req,res)=>{try{const r=await pool.query("SELECT id,name,emoji,price,category,image,description,stock,unit FROM products WHERE active=true ORDER BY id");res.json(r.rows)}catch(e){res.status(500).json({error:"Products unavailable"})}});
app.post("/api/login",loginLimit,(req,res)=>{const {username,password}=req.body||{};const a=Buffer.from(String(password||""));const b=Buffer.from(ADMIN_PASSWORD);const valid=a.length===b.length&&crypto.timingSafeEqual(a,b);if(username!==ADMIN_USER||!valid){const entry=loginAttempts.get(req.ip);if(entry)entry.count++;return res.status(401).json({error:"Wrong username or password"})}loginAttempts.delete(req.ip);res.set("Cache-Control","no-store");res.json({token:sign({exp:Date.now()+12*60*60*1000})})});
app.get("/api/admin/products",auth,async(req,res)=>{const r=await pool.query("SELECT id,name,emoji,price,category,image,description,active,stock,unit FROM products ORDER BY id DESC");res.json(r.rows)});
app.post("/api/admin/products",auth,async(req,res)=>{const {name,emoji="🛒",price,stock=10000,unit="पीस",category="अन्य",image="",description=""}=req.body||{};if(!name||!Number.isFinite(Number(price))||Number(price)<0||!Number.isInteger(Number(stock))||Number(stock)<0)return res.status(400).json({error:"Valid name and price required"});if(!validProductImage(image))return res.status(400).json({error:"फोटो JPG, PNG या WEBP हो और अधिकतम 2 MB की हो; URL के लिए HTTPS जरूरी है।"});const r=await pool.query("INSERT INTO products(name,emoji,price,category,image,description,stock,unit) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *",[String(name).slice(0,100),String(emoji).slice(0,8),Number(price),String(category).slice(0,50),String(image).slice(0,2800000),String(description).slice(0,300),Number(stock),String(unit).slice(0,20)]);res.status(201).json(r.rows[0])});
app.put("/api/admin/products/:id",auth,async(req,res)=>{const {name,emoji,price,active,category,image,description,stock,unit}=req.body||{};if(price!=null&&(!Number.isFinite(Number(price))||Number(price)<0))return res.status(400).json({error:"Invalid price"});if(stock!=null&&(!Number.isInteger(Number(stock))||Number(stock)<0))return res.status(400).json({error:"स्टॉक 0 या उससे बड़ी पूरी संख्या होनी चाहिए।"});if(image&&!validProductImage(image))return res.status(400).json({error:"फोटो JPG, PNG या WEBP हो और अधिकतम 2 MB की हो; URL के लिए HTTPS जरूरी है।"});const r=await pool.query("UPDATE products SET name=COALESCE($1,name),emoji=COALESCE($2,emoji),price=COALESCE($3,price),active=COALESCE($4,active),category=COALESCE($5,category),image=COALESCE($6,image),description=COALESCE($7,description),stock=COALESCE($8,stock),unit=COALESCE($9,unit) WHERE id=$10 RETURNING *",[name??null,emoji??null,price==null?null:Number(price),active??null,category??null,image==null?null:String(image).slice(0,2800000),description==null?null:String(description).slice(0,300),stock==null?null:Number(stock),unit==null?null:String(unit).slice(0,20),req.params.id]);if(!r.rowCount)return res.status(404).json({error:"Product not found"});res.json(r.rows[0])});
app.delete("/api/admin/products/:id",auth,async(req,res)=>{const r=await pool.query("DELETE FROM products WHERE id=$1 RETURNING id",[req.params.id]);if(!r.rowCount)return res.status(404).json({error:"Product not found"});res.json({ok:true,deleted:true})});

app.get("/api/shipping-quote",async(req,res)=>{try{const state=String(req.query.state||"").trim(),pincode=String(req.query.pincode||"").trim();if(!state||!/^\d{6}$/.test(pincode))return res.status(400).json({error:"राज्य चुनें और 6 अंकों का PIN Code भरें।"});const r=await pool.query("SELECT delivery_charge,shipping_charge FROM shipping_rules WHERE state=$1 AND (pincode=$2 OR pincode='') ORDER BY CASE WHEN pincode=$2 THEN 0 ELSE 1 END LIMIT 1",[state,pincode]);if(!r.rowCount)return res.status(404).json({error:"इस राज्य/PIN Code के लिए डिलीवरी चार्ज अभी सेट नहीं है।"});res.json({deliveryCharge:Number(r.rows[0].delivery_charge),shippingCharge:Number(r.rows[0].shipping_charge)})}catch(e){res.status(500).json({error:"चार्ज नहीं मिल पाया।"})}});
app.get("/api/admin/shipping-rules",auth,async(req,res)=>{try{const r=await pool.query("SELECT * FROM shipping_rules ORDER BY state,pincode");res.json(r.rows)}catch(e){res.status(500).json({error:"चार्ज लोड नहीं हुए।"})}});
app.post("/api/admin/shipping-rules",auth,async(req,res)=>{const state=String(req.body?.state||"").trim(),pincode=String(req.body?.pincode||"").trim(),delivery=Number(req.body?.deliveryCharge),shipping=Number(req.body?.shippingCharge);if(!state||state.length>80||(pincode&&!/^\d{6}$/.test(pincode))||!Number.isFinite(delivery)||delivery<0||!Number.isFinite(shipping)||shipping<0)return res.status(400).json({error:"राज्य, PIN Code और चार्ज सही भरें।"});try{const r=await pool.query("INSERT INTO shipping_rules(state,pincode,delivery_charge,shipping_charge) VALUES($1,$2,$3,$4) ON CONFLICT(state,pincode) DO UPDATE SET delivery_charge=EXCLUDED.delivery_charge,shipping_charge=EXCLUDED.shipping_charge RETURNING *",[state,pincode,delivery,shipping]);res.status(201).json(r.rows[0])}catch(e){res.status(500).json({error:"चार्ज सेव नहीं हो पाए।"})}});
app.delete("/api/admin/shipping-rules/:id",auth,async(req,res)=>{try{const r=await pool.query("DELETE FROM shipping_rules WHERE id=$1 RETURNING id",[req.params.id]);if(!r.rowCount)return res.status(404).json({error:"चार्ज नहीं मिला।"});res.json({ok:true})}catch(e){res.status(500).json({error:"चार्ज हट नहीं पाए।"})}});
app.post("/api/orders",async(req,res)=>{const client=await pool.connect();try{const {name,phone,address,state,pincode,paymentMethod="COD",items}=req.body||{};if(!name||!/^\d{10}$/.test(String(phone||"").replace(/\D/g,""))||!address||!state||!/^\d{6}$/.test(String(pincode||""))||!Array.isArray(items)||!items.length)return res.status(400).json({error:"Name, 10-digit mobile, address and cart required"});if(paymentMethod!=="COD")return res.status(400).json({error:"Online payment is not enabled yet. Choose Cash on Delivery."});await client.query("BEGIN");const shipping=await client.query("SELECT delivery_charge,shipping_charge FROM shipping_rules WHERE state=$1 AND (pincode=$2 OR pincode='') ORDER BY CASE WHEN pincode=$2 THEN 0 ELSE 1 END LIMIT 1",[String(state).trim(),String(pincode)]);if(!shipping.rowCount)throw Object.assign(Error("इस राज्य/PIN Code के लिए डिलीवरी चार्ज सेट नहीं है।"),{status:400});const deliveryCharge=Number(shipping.rows[0].delivery_charge),shippingCharge=Number(shipping.rows[0].shipping_charge);let total=0,clean=[];for(const it of items){const id=Number(it.id),q=Number(it.quantity);if(!Number.isInteger(id)||!Number.isInteger(q)||q<1||q>99)throw Object.assign(Error("गलत सामान या मात्रा।"),{status:400});const found=await client.query("SELECT id,name,price,stock,unit FROM products WHERE active=true AND id=$1 FOR UPDATE",[id]);if(!found.rowCount)throw Object.assign(Error("आपके Cart का एक सामान उपलब्ध नहीं है।"),{status:400});const p=found.rows[0];if(p.stock<q)throw Object.assign(Error(p.name+" का स्टॉक कम है। अभी केवल "+p.stock+" "+p.unit+" उपलब्ध है।"),{status:409});await client.query("UPDATE products SET stock=stock-$1 WHERE id=$2",[q,id]);total+=Number(p.price)*q;clean.push({id:p.id,name:p.name,price:Number(p.price),quantity:q,unit:p.unit})}total+=deliveryCharge+shippingCharge;const r=await client.query("INSERT INTO orders(customer_name,phone,address,state,pincode,payment_method,total,delivery_charge,shipping_charge,items) VALUES($1,$2,$3,$4,$5,'COD',$6,$7,$8,$9) RETURNING id,total,status,created_at,delivery_charge,shipping_charge",[String(name).slice(0,100),String(phone).replace(/\D/g,""),String(address).slice(0,1000),String(state).slice(0,80),String(pincode),total,deliveryCharge,shippingCharge,JSON.stringify(clean)]);await client.query("COMMIT");res.status(201).json({message:"Order received",order:r.rows[0]})}catch(e){await client.query("ROLLBACK").catch(()=>{});res.status(e.status||500).json({error:e.status?e.message:"Could not place order"})}finally{client.release()}});
const phoneTrackAttempts=new Map();
app.post("/api/track-by-phone",async(req,res)=>{try{const ip=req.ip,now=Date.now(),windowMs=15*60*1000;let entry=phoneTrackAttempts.get(ip);if(!entry||now-entry.start>windowMs){entry={start:now,count:0};phoneTrackAttempts.set(ip,entry)}if(phoneTrackAttempts.size>5000)for(const [key,value] of phoneTrackAttempts)if(now-value.start>windowMs)phoneTrackAttempts.delete(key);if(entry.count>=20){res.set("Retry-After",String(Math.ceil((windowMs-(now-entry.start))/1000)));return res.status(429).json({error:"बहुत बार कोशिश हुई है। कृपया 15 मिनट बाद फिर कोशिश करें।"})}entry.count++;const phone=String(req.body?.phone||"").replace(/\D/g,"");if(!/^\d{10}$/.test(phone))return res.status(400).json({error:"कृपया सही 10 अंकों का मोबाइल नंबर भरें।"});const r=await pool.query("SELECT id,total,status,items,created_at FROM orders WHERE phone=$1 ORDER BY created_at DESC LIMIT 20",[phone]);res.set("Cache-Control","no-store");res.json({orders:r.rows.map(o=>({id:o.id,total:o.total,status:o.status,items:o.items,createdAt:o.created_at}))})}catch(e){res.status(500).json({error:"अभी ऑर्डर की जानकारी नहीं मिल पाई। फिर कोशिश करें।"})}});
app.post("/api/track",async(req,res)=>{try{const id=String(req.body?.orderId||"").trim(),phone=String(req.body?.phone||"").replace(/\D/g,"");if(!/^\d{1,18}$/.test(id)||!/^\d{10}$/.test(phone))return res.status(400).json({error:"ऑर्डर नंबर और 10 अंकों का मोबाइल नंबर सही भरें।"});const r=await pool.query("SELECT id,customer_name,phone,total,payment_method,status,items,created_at FROM orders WHERE id=$1 AND phone=$2",[id,phone]);if(!r.rowCount)return res.status(404).json({error:"इस ऑर्डर नंबर और मोबाइल से कोई ऑर्डर नहीं मिला।"});const o=r.rows[0];res.set("Cache-Control","no-store");res.json({order:{id:o.id,customerName:o.customer_name,total:o.total,paymentMethod:o.payment_method,status:o.status,items:o.items,createdAt:o.created_at}})}catch(e){res.status(500).json({error:"अभी ऑर्डर की जानकारी नहीं मिल पाई। फिर कोशिश करें।"})}});
app.get("/api/admin/orders",auth,async(req,res)=>{const r=await pool.query("SELECT * FROM orders ORDER BY created_at DESC LIMIT 300");res.json(r.rows)});
app.patch("/api/admin/orders/:id",auth,async(req,res)=>{const allowed=["New","Confirmed","Packed","Out for delivery","Delivered","Cancelled"];const status=req.body?.status;if(!allowed.includes(status))return res.status(400).json({error:"Invalid status"});const r=await pool.query("UPDATE orders SET status=$1 WHERE id=$2 RETURNING *",[status,req.params.id]);if(!r.rowCount)return res.status(404).json({error:"Order not found"});res.json(r.rows[0])});
app.get("/track", (req,res)=>res.sendFile(path.join(__dirname,"track.html")));
app.get("/admin", (req,res)=>res.sendFile(path.join(__dirname,"admin.html")));
init().then(()=>app.listen(PORT,"0.0.0.0",()=>console.log("Apna Desi Mart listening on "+PORT))).catch(e=>{console.error("Database initialization failed",e);process.exit(1)});
