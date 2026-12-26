const express = require('express');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const bodyParser = require('body-parser');
const path = require('path');
const fs = require('fs');
require('dotenv').config();

// ================================================================
//  BRAND CONFIG — reads from .env, falls back to safe defaults
// ================================================================
const BRAND = {
    name:         process.env.BRAND_NAME         || 'MealBox',
    tagline:      process.env.BRAND_TAGLINE       || 'Fresh meals delivered daily',
    color:        process.env.BRAND_COLOR         || '#065f46',
    colorLight:   process.env.BRAND_COLOR_LIGHT   || '#d1fae5',
    supportPhone: process.env.BRAND_SUPPORT_PHONE || '9000000000',
    logoUrl:      process.env.BRAND_LOGO_URL      || '',
    mapsKey:      process.env.GOOGLE_MAPS_KEY     || '',
};

// ================================================================
//  SEED CONFIG — first admin user per deployment
// ================================================================
const SEED = {
    adminName:     process.env.ADMIN_NAME     || 'Admin',
    adminPhone:    process.env.ADMIN_PHONE    || '9000000001',
    adminEmail:    process.env.ADMIN_EMAIL    || 'admin@example.com',
    adminPassword: process.env.ADMIN_PASSWORD || 'Admin@123',
};

// ================================================================
//  FEATURE FLAGS — turn on/off per client via .env
// ================================================================
const FEATURES = {
    // ── Core (always on) ──────────────────────────────────────────
    multiKitchen:      process.env.FEATURE_MULTI_KITCHEN      !== 'false', // default ON
    deliveryMap:       process.env.FEATURE_DELIVERY_MAP       !== 'false', // default ON
    customerApp:       process.env.FEATURE_CUSTOMER_APP       !== 'false', // default ON

    // ── Growth tier ───────────────────────────────────────────────
    loyaltyPoints:     process.env.FEATURE_LOYALTY_POINTS     === 'true',  // default OFF
    invoicePdf:        process.env.FEATURE_INVOICE_PDF        === 'true',  // default OFF
    advancedReports:   process.env.FEATURE_ADVANCED_REPORTS   === 'true',  // default OFF
    salesApp:          process.env.FEATURE_SALES_APP          === 'true',  // default OFF

    // ── Pro tier ──────────────────────────────────────────────────
    whatsapp:          process.env.FEATURE_WHATSAPP           === 'true',  // default OFF
    smsNotifications:  process.env.FEATURE_SMS                === 'true',  // default OFF
    razorpayOnline:    process.env.FEATURE_ONLINE_PAYMENT     === 'true',  // default OFF
    apiAccess:         process.env.FEATURE_API_ACCESS         === 'true',  // default OFF
    customDomain:      process.env.FEATURE_CUSTOM_DOMAIN      === 'true',  // default OFF

    // ── Add-on (any tier, charged separately) ─────────────────────
    calorieTracking:   process.env.FEATURE_CALORIE_TRACKING   === 'true',  // default OFF
    allergyAlerts:     process.env.FEATURE_ALLERGY_ALERTS     === 'true',  // default OFF
    liveTracking:      process.env.FEATURE_LIVE_TRACKING      === 'true',  // default OFF
    feedbackSystem:    process.env.FEATURE_FEEDBACK           === 'true',  // default OFF
    referralSystem:    process.env.FEATURE_REFERRAL           === 'true',  // default OFF
};

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'salad_caffe_secret_key_2026';

app.use(cors());
app.use(bodyParser.json({ limit: '50mb' }));
app.use(bodyParser.urlencoded({ extended: true, limit: '50mb' }));

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
});

const db = {
    query: (t, p) => pool.query(t, p),
    one:   async (t, p) => { const r = await pool.query(t, p); return r.rows[0] || null; },
    all:   async (t, p) => { const r = await pool.query(t, p); return r.rows; },
};

async function initDB() {
    // Core tables
    await db.query(`CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE,
        password TEXT NOT NULL, phone TEXT UNIQUE, authority TEXT DEFAULT 'customer',
        status TEXT DEFAULT 'active', created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS meal_categories (
        id SERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE, description TEXT,
        status TEXT DEFAULT 'active', created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS meal_items (
        id SERIAL PRIMARY KEY, name TEXT NOT NULL,
        category_id INTEGER NOT NULL REFERENCES meal_categories(id),
        veg_tag INTEGER DEFAULT 0, non_veg_tag INTEGER DEFAULT 0,
        eggetarian_tag INTEGER DEFAULT 0, vegan_tag INTEGER DEFAULT 0,
        description TEXT, ingredients TEXT, allergy_info TEXT,
        calories INTEGER, proteins DECIMAL(6,2), carbs DECIMAL(6,2),
        fiber DECIMAL(6,2), sugar DECIMAL(6,2), vitamins TEXT,
        mrp DECIMAL(10,2), image_base64 TEXT,
        status TEXT DEFAULT 'active', created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS states (
        id SERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE, status TEXT DEFAULT 'active', created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS territories (
        id SERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE, description TEXT,
        status TEXT DEFAULT 'active', created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await db.query(`ALTER TABLE territories ADD COLUMN IF NOT EXISTS state_id INTEGER REFERENCES states(id)`);
    await db.query(`INSERT INTO states (name) VALUES ('Kerala') ON CONFLICT (name) DO NOTHING`);
    await db.query(`UPDATE territories SET state_id=(SELECT id FROM states WHERE name='Kerala') WHERE state_id IS NULL`);
    await db.query(`CREATE TABLE IF NOT EXISTS kitchens (
        id SERIAL PRIMARY KEY, name TEXT NOT NULL,
        territory_id INTEGER NOT NULL REFERENCES territories(id),
        address TEXT, capacity INTEGER, status TEXT DEFAULT 'active',
        created_at TIMESTAMPTZ DEFAULT NOW()
    )`);

    // plan_menus: stores the 24-slot cycle definition
    // Each slot has: slot_number (1-24), day_type (veg/non_veg),
    //   primary_item_id (veg item on veg days, non-veg item on non-veg days)
    //   alternate_item_id (veg substitute on non-veg days, non-veg substitute on veg days)
    await db.query(`CREATE TABLE IF NOT EXISTS plan_menus (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        meal_type TEXT NOT NULL DEFAULT 'lunch',
        status TEXT DEFAULT 'active',
        created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS plan_menu_slots (
        id SERIAL PRIMARY KEY,
        plan_menu_id INTEGER NOT NULL REFERENCES plan_menus(id),
        slot_number INTEGER NOT NULL,
        weekday INTEGER NOT NULL DEFAULT 1,
        day_type TEXT NOT NULL CHECK (day_type IN ('veg','non_veg')),
        category_id INTEGER REFERENCES meal_categories(id),
        primary_item_id INTEGER REFERENCES meal_items(id),
        alternate_item_id INTEGER REFERENCES meal_items(id),
        UNIQUE(plan_menu_id, slot_number)
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS subscription_plans (
        id SERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE,
        duration_days INTEGER DEFAULT 28, num_deliveries INTEGER DEFAULT 24,
        diet_type TEXT, price DECIMAL(10,2), meal_types TEXT,
        delivery_days TEXT DEFAULT '1,2,3,4,5,6',
        plan_menu_id INTEGER REFERENCES plan_menus(id),
        status TEXT DEFAULT 'active', created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS delivery_boys (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id),
        kitchen_id INTEGER REFERENCES kitchens(id),
        territory_id INTEGER REFERENCES territories(id),
        name TEXT NOT NULL, phone TEXT, email TEXT,
        photo_base64 TEXT, vehicle_type TEXT DEFAULT 'bike',
        status TEXT DEFAULT 'active', created_at TIMESTAMPTZ DEFAULT NOW()
    )`)
    await db.query(`CREATE TABLE IF NOT EXISTS customers (
        id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id),
        name TEXT NOT NULL, phone TEXT NOT NULL,
        alternate_phone TEXT, email TEXT,
        address TEXT, address_2 TEXT, city TEXT,
        google_location_1 TEXT, google_location_2 TEXT,
        territory_id INTEGER, delivery_boy_id INTEGER,
        delivery_sequence INTEGER DEFAULT 0,
        height DECIMAL(5,2), weight DECIMAL(5,2),
        health_conditions TEXT, allergy_info TEXT,
        delivery_instructions TEXT, diet_goal TEXT,
        diet_preference TEXT DEFAULT 'non_veg',
        allergies TEXT, health_notes TEXT,
        status TEXT DEFAULT 'active', created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS orders (
        id SERIAL PRIMARY KEY,
        customer_id INTEGER NOT NULL REFERENCES customers(id),
        plan_id INTEGER NOT NULL REFERENCES subscription_plans(id),
        kitchen_id INTEGER REFERENCES kitchens(id),
        start_date DATE NOT NULL, end_date DATE NOT NULL,
        menu_start_slot INTEGER DEFAULT 1,
        total_amount DECIMAL(10,2), paid_amount DECIMAL(10,2) DEFAULT 0,
        payment_status TEXT DEFAULT 'pending',
        order_status TEXT DEFAULT 'active',
        pause_start DATE, pause_end DATE, extended_days INTEGER DEFAULT 0,
        notes TEXT, created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS deliveries (
        id SERIAL PRIMARY KEY,
        order_id INTEGER NOT NULL REFERENCES orders(id),
        customer_id INTEGER NOT NULL REFERENCES customers(id),
        kitchen_id INTEGER REFERENCES kitchens(id),
        delivery_boy_id INTEGER,
        delivery_sequence INTEGER DEFAULT 0,
        delivery_date DATE NOT NULL,
        meal_type TEXT NOT NULL,
        slot_number INTEGER,
        meal_item_id INTEGER REFERENCES meal_items(id),
        is_veg_customer INTEGER DEFAULT 0,
        status TEXT DEFAULT 'pending',
        delivery_agent TEXT, delivered_at TIMESTAMPTZ,
        skipped_reason TEXT, is_sunday_skip INTEGER DEFAULT 0,
        notes TEXT, created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS notifications (
        id SERIAL PRIMARY KEY, customer_id INTEGER NOT NULL, title TEXT NOT NULL, body TEXT,
        type TEXT DEFAULT 'info', created_at TIMESTAMPTZ DEFAULT NOW(), read_at TIMESTAMPTZ
    )`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_notif_cust ON notifications(customer_id, id DESC)`);
    await db.query(`ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS picked_up_at TIMESTAMPTZ`);
    await db.query(`CREATE TABLE IF NOT EXISTS meal_skip_log (
        id SERIAL PRIMARY KEY,
        delivery_id INTEGER NOT NULL REFERENCES deliveries(id),
        customer_id INTEGER NOT NULL REFERENCES customers(id),
        reason TEXT, skipped_at TIMESTAMPTZ DEFAULT NOW()
    )`);

    // Safe migrations for existing DBs
    // --- New columns for slot/weekday/category/delivery_days system ---
    const alters = [
        `ALTER TABLE meal_items ADD COLUMN IF NOT EXISTS eggetarian_tag INTEGER DEFAULT 0`,
        `ALTER TABLE meal_items ADD COLUMN IF NOT EXISTS vegan_tag INTEGER DEFAULT 0`,
        `ALTER TABLE meal_items ADD COLUMN IF NOT EXISTS ingredients TEXT`,
        `ALTER TABLE meal_items ADD COLUMN IF NOT EXISTS allergy_info TEXT`,
        `ALTER TABLE meal_items ADD COLUMN IF NOT EXISTS proteins DECIMAL(6,2)`,
        `ALTER TABLE meal_items ADD COLUMN IF NOT EXISTS carbs DECIMAL(6,2)`,
        `ALTER TABLE meal_items ADD COLUMN IF NOT EXISTS fiber DECIMAL(6,2)`,
        `ALTER TABLE meal_items ADD COLUMN IF NOT EXISTS sugar DECIMAL(6,2)`,
        `ALTER TABLE meal_items ADD COLUMN IF NOT EXISTS vitamins TEXT`,
        `ALTER TABLE meal_items ADD COLUMN IF NOT EXISTS image_base64 TEXT`,
        `ALTER TABLE subscription_plans ADD COLUMN IF NOT EXISTS plan_menu_id INTEGER`,
        `ALTER TABLE subscription_plans ADD COLUMN IF NOT EXISTS breakfast_menu_id INTEGER REFERENCES plan_menus(id)`,
        `ALTER TABLE subscription_plans ADD COLUMN IF NOT EXISTS dinner_menu_id INTEGER REFERENCES plan_menus(id)`,
        `ALTER TABLE subscription_plans ADD COLUMN IF NOT EXISTS meal_types TEXT`,
        `ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS slot_number INTEGER`,
        `ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS is_veg_customer INTEGER DEFAULT 0`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS diet_preference TEXT DEFAULT 'non_veg'`,
        `ALTER TABLE plan_menu_slots ADD COLUMN IF NOT EXISTS category_id INTEGER`,
        `ALTER TABLE plan_menu_slots ADD COLUMN IF NOT EXISTS weekday INTEGER DEFAULT 1`,
        `ALTER TABLE subscription_plans ADD COLUMN IF NOT EXISTS delivery_days TEXT DEFAULT '1,2,3,4,5,6'`,
        `ALTER TABLE orders ADD COLUMN IF NOT EXISTS menu_start_slot INTEGER DEFAULT 1`,
        `ALTER TABLE plan_menus ADD COLUMN IF NOT EXISTS meal_type TEXT DEFAULT 'lunch'`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS delivery_boy_id INTEGER`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS delivery_sequence INTEGER DEFAULT 0`,
        `ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS delivery_boy_id INTEGER`,
        `ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS delivery_sequence INTEGER DEFAULT 0`,
        `ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS food_ready INTEGER DEFAULT 0`,
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS kitchen_id INTEGER`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS alternate_phone TEXT`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS city TEXT`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS google_location_1 TEXT`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS google_location_2 TEXT`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS height DECIMAL(5,2)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS weight DECIMAL(5,2)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS health_conditions TEXT`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS delivery_instructions TEXT`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS diet_goal TEXT`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS allergy_info TEXT`,
        `ALTER TABLE customers ALTER COLUMN email DROP NOT NULL`,
        `ALTER TABLE customers ALTER COLUMN phone SET NOT NULL`,
        `ALTER TABLE users ALTER COLUMN email DROP NOT NULL`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS lat_1 DECIMAL(10,8)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS lng_1 DECIMAL(11,8)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS lat_2 DECIMAL(10,8)`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS lng_2 DECIMAL(11,8)`,
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT`,
        `CREATE TABLE IF NOT EXISTS delivery_boys (id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id), kitchen_id INTEGER REFERENCES kitchens(id), territory_id INTEGER REFERENCES territories(id), name TEXT NOT NULL, phone TEXT, email TEXT, photo_base64 TEXT, vehicle_type TEXT DEFAULT 'bike', status TEXT DEFAULT 'active', created_at TIMESTAMPTZ DEFAULT NOW())`,
        `ALTER TABLE plan_menu_slots ADD COLUMN IF NOT EXISTS dinner_item_id INTEGER REFERENCES meal_items(id)`,
        `ALTER TABLE plan_menu_slots ADD COLUMN IF NOT EXISTS dinner_veg_item_id INTEGER REFERENCES meal_items(id)`,
    ];
    alters.push(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS territory_id INTEGER`,
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS created_by INTEGER`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS terms_accepted_version INTEGER DEFAULT 0`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ`,
        `ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS item_override BOOLEAN DEFAULT FALSE`,
        `ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS partner_name TEXT`,
        `ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS partner_phone TEXT`,
        `ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS partner_track_url TEXT`,
        `ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS partner_cost NUMERIC`,
        `ALTER TABLE kitchens ADD COLUMN IF NOT EXISTS phone TEXT`
    );
    for (const sql of alters) { try { await db.query(sql); } catch(e) {} }
    // Hierarchy: a delivery executive's territory always equals his kitchen's territory
    try { await db.query(`UPDATE delivery_boys d SET territory_id=k.territory_id FROM kitchens k WHERE d.kitchen_id=k.id AND d.territory_id IS DISTINCT FROM k.territory_id`); } catch(e) {}
    // Backfill: upcoming unassigned deliveries get the customer's default rider
    try { await db.query(`UPDATE deliveries d SET delivery_boy_id=c.delivery_boy_id, delivery_sequence=COALESCE(NULLIF(c.delivery_sequence,0),d.delivery_sequence)
        FROM customers c WHERE d.customer_id=c.id AND d.delivery_boy_id IS NULL AND c.delivery_boy_id IS NOT NULL AND d.status='pending' AND d.delivery_date>=CURRENT_DATE AND d.is_sunday_skip=0`); } catch(e) {}
    // One-time cleanup: cancelled orders must not keep scheduled deliveries
    try {
        await db.query(`DELETE FROM deliveries WHERE status='pending' AND order_id IN (SELECT id FROM orders WHERE order_status='cancelled')`);
        await db.query(`DELETE FROM deliveries WHERE status='skipped' AND skipped_reason='Cancelled by customer' AND delivery_date>=CURRENT_DATE AND order_id IN (SELECT id FROM orders WHERE order_status='cancelled')`);
    } catch(e) { console.error('cancel cleanup', e.message); }

    // Seed super admin — uses env vars for white-label deployments
    const sa = await db.one(`SELECT id FROM users WHERE phone::text=$1`, [SEED.adminPhone]);
    if (!sa) {
        const h = bcrypt.hashSync(SEED.adminPassword, 10);
        await db.query(`INSERT INTO users (name,email,password,phone,authority,status) VALUES ($1,$2,$3,$4,'super_admin','active')`,
            [SEED.adminName, SEED.adminEmail, h, SEED.adminPhone]);
        console.log(`✅ Admin seeded: ${SEED.adminPhone}`);
    }
    // Seed kitchen user
    const ku = await db.one(`SELECT id FROM users WHERE email=$1`, ['kitchen@test.com']);
    if (!ku) {
        const h = bcrypt.hashSync('kitchen123', 10);
        await db.query(`INSERT INTO users (name,email,password,phone,authority) VALUES ($1,$2,$3,$4,'kitchen_manager')`,
            ['Kitchen Manager', 'kitchen@test.com', h, '9000000004']);
    } else if (!ku.phone) {
        await db.query(`UPDATE users SET phone=$1 WHERE email=$2`, ['9000000004', 'kitchen@test.com']);
    }
    // Seed sales manager
    const sm = await db.one(`SELECT id FROM users WHERE email=$1`, ['sales@test.com']);
    if (!sm) {
        const h = bcrypt.hashSync('sales123', 10);
        await db.query(`INSERT INTO users (name,email,password,phone,authority) VALUES ($1,$2,$3,$4,'sales_manager')`,
            ['Sales Manager', 'sales@test.com', h, '9000000002']);
    }
    // Seed kitchen manager
    const km = await db.one(`SELECT id FROM users WHERE email=$1`, ['km@test.com']);
    if (!km) {
        const h = bcrypt.hashSync('km123', 10);
        await db.query(`INSERT INTO users (name,email,password,phone,authority) VALUES ($1,$2,$3,$4,'kitchen_manager')`,
            ['Kitchen Manager', 'km@test.com', h, '9000000003']);
    }
    // Seed demo delivery executive
    const dbu = await db.one(`SELECT id FROM users WHERE email=$1`, ['delivery@test.com']);
    if (!dbu) {
        const h = bcrypt.hashSync('delivery123', 10);
        await db.query(`INSERT INTO users (name,email,password,phone,authority) VALUES ($1,$2,$3,$4,'delivery_boy')`,
            ['Demo Delivery Executive', 'delivery@test.com', h, '9000000005']);
    } else if (!dbu.phone) {
        await db.query(`UPDATE users SET phone=$1 WHERE email=$2`, ['9000000005', 'delivery@test.com']);
    }
    // Seed demo customer
    const dc = await db.one(`SELECT id FROM users WHERE email=$1`, ['customer@test.com']);
    if (!dc) {
        const h = bcrypt.hashSync('customer123', 10);
        const u = await db.one(`INSERT INTO users (name,email,password,phone,authority) VALUES ($1,$2,$3,$4,'customer') RETURNING id`,
            ['Demo Customer', 'customer@test.com', h, '9876543210']);
        await db.query(`INSERT INTO customers (user_id,name,email,phone,address,diet_preference) VALUES ($1,$2,$3,$4,$5,'non_veg')`,
            [u.id, 'Demo Customer', 'customer@test.com', '9876543210', '123 Demo Street, Kochi']);
    }
    console.log('✅ Database ready');
}

// ==================== HELPERS ====================

// Generate Mon-Sat dates (skip Sundays), returns array of YYYY-MM-DD
function genDates(startStr, count) {
    const dates = [];
    const d = new Date(startStr + 'T12:00:00Z');
    while (dates.length < count) {
        if (d.getUTCDay() !== 0) dates.push(d.toISOString().split('T')[0]);
        d.setUTCDate(d.getUTCDate() + 1);
    }
    return dates;
}

function nextWorkDay(ds) {
    const d = new Date(ds + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + 1);
    while (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().split('T')[0];
}

function toDS(v) {
    return v instanceof Date ? v.toISOString().split('T')[0] : String(v).split('T')[0];
}

// day_type now determined by actual delivery date's weekday, not slot number
// Veg weekdays configurable in admin Settings
// 0=Sun,1=Mon,2=Tue,3=Wed,4=Thu,5=Fri,6=Sat — default Mon,Wed,Fri = veg
async function getVegWeekdays() {
    try {
        const row = await db.one(`SELECT value FROM system_settings WHERE key='veg_weekdays'`).catch(()=>null);
        if (row && row.value) return row.value.split(',').map(Number);
    } catch(e) {}
    return [1, 3, 5];
}
function getDayTypeForDate(dateStr, vegWeekdays) {
    const d = new Date(dateStr + 'T12:00:00Z');
    return vegWeekdays.includes(d.getUTCDay()) ? 'veg' : 'non_veg';
}
function slotDayType(slotNumber) {
    return slotNumber % 2 === 1 ? 'veg' : 'non_veg'; // kept for menu generation only
}

// Given customer diet and slot day type, decide which item to assign
// pure_veg customer: always gets veg item regardless of day
// mixed customer: follows day_type (veg day=primary, non_veg day=alternate or vice versa)
// non_veg customer buying mixed plan: still follows day_type cycle
function pickItemForCustomer(slot, customerDiet, dayType) {
    // dayType passed from actual delivery date, not slot.day_type
    const dt = dayType || slot.day_type;
    const isVegCustomer = customerDiet === 'pure_veg' || customerDiet === 'vegan' || customerDiet === 'eggetarian';
    if (isVegCustomer) {
        // Always give veg item regardless of day type
        return dt === 'veg' ? slot.primary_item_id : slot.alternate_item_id;
    } else {
        // Mixed/non-veg: follows day cycle — non-veg day = primary, veg day = alternate
        return dt === 'non_veg' ? slot.primary_item_id : slot.alternate_item_id;
    }
}

function isVegCustomer(diet) {
    return ['pure_veg', 'vegan', 'eggetarian'].includes(diet);
}

// ==================== DATE-ANCHORED MENU SCHEDULE ====================
// Every customer gets the SAME menu slot on the same calendar date.
// Slot = f(date) only (4-week rotation from a fixed Monday). Diet only picks primary vs alternate.
const MENU_ANCHOR = '2026-01-05'; // a Monday — do not change after go-live
function slotForDate(ds) {
    const d = new Date(ds + 'T12:00:00Z');
    const dow = d.getUTCDay();
    if (dow === 0) return null; // Sunday
    const a = new Date(MENU_ANCHOR + 'T12:00:00Z');
    const weeks = Math.floor((d - a) / (7 * 86400000));
    const wk = ((weeks % 4) + 4) % 4;
    return wk * 6 + (dow - 1) + 1; // 1..24
}
// Resolve {slot_number, meal_item_id} for a plan + meal type + date + customer diet
async function resolveMenuForDelivery(plan, mt, ds, diet, vegWeekdays) {
    const slotNum = slotForDate(ds);
    if (!slotNum || !plan) return { slot_number: null, meal_item_id: null };
    let menuId = plan.plan_menu_id;
    if (mt === 'breakfast' && plan.breakfast_menu_id) menuId = plan.breakfast_menu_id;
    if (mt === 'dinner' && plan.dinner_menu_id) menuId = plan.dinner_menu_id;
    if (!menuId) return { slot_number: slotNum, meal_item_id: null };
    const slot = await db.one(`SELECT * FROM plan_menu_slots WHERE plan_menu_id=$1 AND slot_number=$2`, [menuId, slotNum]);
    if (!slot) return { slot_number: slotNum, meal_item_id: null };
    const dayType = getDayTypeForDate(ds, vegWeekdays);
    let item = null;
    const combo = (plan.meal_types || '').includes('lunch') && (plan.meal_types || '').includes('dinner');
    if (mt === 'dinner' && !plan.dinner_menu_id && combo) {
        const v = isVegCustomer(diet);
        item = v ? slot.dinner_veg_item_id : slot.dinner_item_id;
    }
    if (!item && diet === 'non_veg') {
        // Full non-veg customers always get the non-veg dish of the slot, whatever the day type
        const ids = [slot.primary_item_id, slot.alternate_item_id].filter(Boolean);
        if (ids.length) {
            const rows = await db.all(`SELECT id,non_veg_tag FROM meal_items WHERE id=ANY($1)`, [ids]);
            const nv = ids.find(id => rows.find(r => r.id === id && Number(r.non_veg_tag) === 1));
            if (nv) item = nv;
        }
    }
    if (!item) item = pickItemForCustomer(slot, diet, dayType);
    return { slot_number: slotNum, meal_item_id: item || null };
}
async function resolveForOrder(order, mt, ds) {
    const plan = await db.one(`SELECT * FROM subscription_plans WHERE id=$1`, [order.plan_id]);
    const cust = await db.one(`SELECT diet_preference FROM customers WHERE id=$1`, [order.customer_id]);
    return resolveMenuForDelivery(plan, mt, ds, cust?.diet_preference, await getVegWeekdays());
}
// Remove every not-yet-delivered row of a cancelled order so it vanishes from all views
async function cancelOrderDeliveries(orderId) {
    await db.query(`DELETE FROM deliveries WHERE order_id=$1 AND status='pending'`, [orderId]);
}

// ==================== MIDDLEWARE ====================

function verifyToken(req, res, next) {
    try {
        const t = req.headers['authorization']?.split(' ')[1];
        if (!t) return res.status(403).json({ error: 'Token required' });
        req.user = jwt.verify(t, JWT_SECRET);
        next();
    } catch(e) { res.status(401).json({ error: 'Invalid token' }); }
}

function reqCust(req, res, next) {
    if (!['customer','super_admin','admin'].includes(req.user.authority))
        return res.status(403).json({ error: 'Access denied' });
    next();
}

function reqKitchen(req, res, next) {
    if (!['kitchen_manager','kitchen_staff','super_admin','admin'].includes(req.user.authority))
        return res.status(403).json({ error: 'Access denied' });
    next();
}

function reqSales(req, res, next) {
    if (!['sales_manager','super_admin','admin'].includes(req.user.authority))
        return res.status(403).json({ error: 'Access denied' });
    next();
}

function reqDelivery(req, res, next) {
    if (!['delivery_boy','kitchen_manager','super_admin','admin'].includes(req.user.authority))
        return res.status(403).json({ error: 'Access denied' });
    next();
}


// ================================================================
//  ROLE GUARDS + SCOPING (server-side — the UI hiding is not security)
//  super_admin/admin: everything. territory_manager: own territory only.
//  kitchen_manager/staff: own kitchen only. sales_manager: sales APIs.
// ================================================================
async function loadScope(req) {
    const u = await db.one(`SELECT id,authority,status,kitchen_id,territory_id FROM users WHERE id=$1`, [req.user.id]);
    if (!u || u.status === 'inactive') return null;
    return { role: u.authority, kitchen_id: u.kitchen_id ? parseInt(u.kitchen_id) : null,
             territory_id: u.territory_id ? parseInt(u.territory_id) : null };
}
// Territory-manager may read these global lists but never change them
const TM_READONLY = /^\/(categories|meal-items|plan-menus?|subscription-plans|states|territories|kitchens|brand-settings|settings|resync-schedules|reset-password|fix-coordinates)(\/|$)/;
async function tmOwns(kind, id, tp) {
    id = parseInt(id); if (!id) return false;
    let r;
    if (kind === 'customer') r = await db.one(`SELECT 1 x FROM customers WHERE id=$1 AND territory_id=$2`, [id, tp]);
    else if (kind === 'order') r = await db.one(`SELECT 1 x FROM orders o JOIN customers c ON o.customer_id=c.id LEFT JOIN kitchens k ON o.kitchen_id=k.id WHERE o.id=$1 AND COALESCE(k.territory_id,c.territory_id)=$2`, [id, tp]);
    else if (kind === 'delivery') r = await db.one(`SELECT 1 x FROM deliveries d JOIN customers c ON d.customer_id=c.id LEFT JOIN kitchens k ON d.kitchen_id=k.id WHERE d.id=$1 AND COALESCE(k.territory_id,c.territory_id)=$2`, [id, tp]);
    else if (kind === 'boy') r = await db.one(`SELECT 1 x FROM delivery_boys WHERE id=$1 AND territory_id=$2`, [id, tp]);
    else if (kind === 'kitchen') r = await db.one(`SELECT 1 x FROM kitchens WHERE id=$1 AND territory_id=$2`, [id, tp]);
    return !!r;
}
app.use('/api/admin', verifyToken, async (req, res, next) => {
    try {
        const sc = await loadScope(req);
        if (!sc) return res.status(401).json({ error: 'Account inactive' });
        req.scope = sc;
        const role = sc.role, path = req.path, method = req.method;
        if (['super_admin','admin'].includes(role)) return next();
        if (role === 'sales_manager') {
            if (method === 'GET' && /^\/(territories|delivery-boys|kitchens)\/?$/.test(path)) return next();
            return res.status(403).json({ error: 'Not authorized' });
        }
        if (role !== 'territory_manager') return res.status(403).json({ error: 'Not authorized' });
        const tp = sc.territory_id;
        if (!tp) return res.status(403).json({ error: 'No territory assigned to this account' });
        if (method !== 'GET' && TM_READONLY.test(path)) return res.status(403).json({ error: 'Only admin can change this' });
        // ownership checks for anything addressed by id
        let m;
        const deny = () => res.status(403).json({ error: 'Outside your territory' });
        if ((m = path.match(/^\/customers\/(\d+)/)) && !(await tmOwns('customer', m[1], tp))) return deny();
        if ((m = path.match(/^\/orders\/renew\/(\d+)/)) && !(await tmOwns('order', m[1], tp))) return deny();
        else if ((m = path.match(/^\/orders\/(\d+)/)) && !(await tmOwns('order', m[1], tp))) return deny();
        if ((m = path.match(/^\/deliveries\/(\d+)/)) && !(await tmOwns('delivery', m[1], tp))) return deny();
        if ((m = path.match(/^\/delivery-boys\/(\d+)/)) && !(await tmOwns('boy', m[1], tp))) return deny();
        // writes that reference other records must stay inside the territory
        if (method !== 'GET' && req.body) {
            const b = req.body;
            if (path === '/customers' || /^\/customers\/\d+$/.test(path)) { if (method === 'POST' || b.territory_id !== undefined) b.territory_id = tp; }
            if (b.kitchen_id && !(await tmOwns('kitchen', b.kitchen_id, tp))) return deny();
            if (b.delivery_boy_id && !(await tmOwns('boy', b.delivery_boy_id, tp))) return deny();
            if (path === '/orders' && method === 'POST' && !(await tmOwns('customer', b.customer_id, tp))) return deny();
        }
        next();
    } catch(e) { res.status(500).json({ error: e.message }); }
});
// Kitchen staff are locked to the kitchen on their user record
app.use('/api/kitchen', verifyToken, async (req, res, next) => {
    try {
        const sc = await loadScope(req);
        if (!sc) return res.status(401).json({ error: 'Account inactive' });
        req.scope = sc;
        if (!['kitchen_manager','kitchen_staff'].includes(sc.role)) return next();
        const kid = sc.kitchen_id;
        if (!kid) return res.status(403).json({ error: 'No kitchen assigned to your account. Ask admin.' });
        req.query.kitchen_id = String(kid);
        if (req.body && typeof req.body === 'object' && req.method !== 'GET') {
            if ('kitchen_id' in req.body || /assign\/auto/.test(req.path)) req.body.kitchen_id = kid;
        }
        let m, ids = [];
        if ((m = req.path.match(/^\/assign\/(\d+)$/))) ids.push(m[1]);
        if ((m = req.path.match(/^\/delivery\/(\d+)\//))) ids.push(m[1]);
        if (req.path === '/assign/reorder' && Array.isArray(req.body?.assignments)) req.body.assignments.forEach(a => ids.push(a.delivery_id));
        for (const id of ids) {
            const d = await db.one(`SELECT 1 x FROM deliveries WHERE id=$1 AND kitchen_id=$2`, [parseInt(id), kid]);
            if (!d) return res.status(403).json({ error: 'Not your kitchen' });
        }
        const boyId = req.body?.delivery_boy_id;
        if (boyId) {
            const b = await db.one(`SELECT 1 x FROM delivery_boys WHERE id=$1 AND kitchen_id=$2`, [parseInt(boyId), kid]);
            if (!b) return res.status(403).json({ error: 'Delivery executive is not in your kitchen' });
        }
        if (req.path === '/assign/reorder') {
            for (const a of (req.body.assignments || [])) {
                if (!a.delivery_boy_id) continue;
                const b = await db.one(`SELECT 1 x FROM delivery_boys WHERE id=$1 AND kitchen_id=$2`, [parseInt(a.delivery_boy_id), kid]);
                if (!b) return res.status(403).json({ error: 'Delivery executive is not in your kitchen' });
            }
        }
        next();
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// ================================================================
//  BRAND + FEATURES — public endpoint for all frontends
// ================================================================
app.get('/api/brand', async (req, res) => {
    try {
        // Read brand overrides from DB (admin can change via settings page)
        await db.query(`CREATE TABLE IF NOT EXISTS brand_settings (
            key TEXT PRIMARY KEY, value TEXT, updated_at TIMESTAMPTZ DEFAULT NOW()
        )`);
        const rows = await db.all(`SELECT key, value FROM brand_settings`);
        const db_brand = {};
        rows.forEach(r => db_brand[r.key] = r.value);
        // DB values override env vars
        res.json({
            name:         db_brand.brand_name     || BRAND.name,
            tagline:      db_brand.brand_tagline   || BRAND.tagline,
            color:        db_brand.brand_color     || BRAND.color,
            colorLight:   BRAND.colorLight,
            supportPhone: db_brand.brand_phone     || BRAND.supportPhone,
            logoUrl:      db_brand.brand_logo      || BRAND.logoUrl,
            mapsKey:      BRAND.mapsKey,
            features:     FEATURES,
        });
    } catch(e) {
        res.json({ ...BRAND, features: FEATURES });
    }
});

// Save brand settings (admin panel)
app.post('/api/admin/brand-settings', verifyToken, async (req, res) => {
    try {
        if (!['super_admin','admin'].includes(req.user.authority))
            return res.status(403).json({ error: 'Not authorized' });
        await db.query(`CREATE TABLE IF NOT EXISTS brand_settings (
            key TEXT PRIMARY KEY, value TEXT, updated_at TIMESTAMPTZ DEFAULT NOW()
        )`);
        const { brand_name, brand_tagline, brand_phone, brand_color, brand_logo } = req.body;
        const updates = { brand_name, brand_tagline, brand_phone, brand_color };
        if (brand_logo) updates.brand_logo = brand_logo;
        for (const [key, value] of Object.entries(updates)) {
            if (value !== undefined && value !== null && value !== '') {
                await db.query(
                    `INSERT INTO brand_settings (key, value) VALUES ($1,$2)
                     ON CONFLICT (key) DO UPDATE SET value=$2, updated_at=NOW()`,
                    [key, value]
                );
            }
        }
        res.json({ message: 'Brand settings saved' });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// Customer in-app notification helper (never throws)
async function notifyCustomer(customerId, title, body, type) {
    try { await db.query(`INSERT INTO notifications (customer_id,title,body,type) VALUES ($1,$2,$3,$4)`, [customerId, title, body||null, type||'info']); } catch(e) { console.error('notify', e.message); }
}
const MEAL_LABEL = { breakfast:'Breakfast', lunch:'Lunch', dinner:'Dinner' };

// Per-app install manifests (distinct icon + start page for each portal)
const APPS = {
    customer: { name: 'Customer', start: '/customer', icon: 'customer' },
    delivery: { name: 'Rider',    start: '/delivery', icon: 'delivery' },
    kitchen:  { name: 'Kitchen',  start: '/kitchen',  icon: 'kitchen'  },
    admin:    { name: 'Admin',    start: '/',         icon: 'admin'    },
    sales:    { name: 'Sales',    start: '/sales',    icon: 'sales'    }
};
app.get('/manifest-:app.json', (req, res) => {
    const a = APPS[req.params.app];
    if (!a) return res.status(404).end();
    const long = a.name === 'Customer' ? BRAND.name : `${BRAND.name} ${a.name}`;
    res.type('application/manifest+json').json({
        id: a.start, name: long, short_name: a.name === 'Customer' ? BRAND.name : a.name,
        description: `${BRAND.name} ${a.name} app`,
        scope: a.start === '/' ? '/' : a.start + '/', start_url: a.start,
        display: 'standalone', orientation: 'portrait',
        background_color: '#050705', theme_color: '#050705',
        icons: [
            { src: `/icons/${a.icon}-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: `/icons/${a.icon}-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: `/icons/${a.icon}-maskable-192.png`, sizes: '192x192', type: 'image/png', purpose: 'maskable' },
            { src: `/icons/${a.icon}-maskable-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
    });
});

// Dynamic manifest.json
app.get('/manifest.json', (req, res) => {
    res.json({
        name: `${BRAND.name} - Meal Subscription`,
        short_name: BRAND.name,
        description: `${BRAND.name} meal subscription management`,
        scope: '/',
        start_url: '/customer',
        display: 'standalone',
        orientation: 'portrait-primary',
        background_color: '#ffffff',
        theme_color: BRAND.color || '#065f46',
        icons: [{
            src: BRAND.logoUrl || `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 192 192'><rect fill='${encodeURIComponent(BRAND.color||'#065f46')}' width='192' height='192'/><text x='50%' y='55%' font-size='100' fill='white' text-anchor='middle' dominant-baseline='central'>🍱</text></svg>`,
            sizes: '192x192',
            type: BRAND.logoUrl ? 'image/jpeg' : 'image/svg+xml',
            purpose: 'any maskable'
        }],
        prefer_related_applications: false
    });
});

// Feature guard middleware — use on any feature-flagged route
function requireFeature(featureKey) {
    return (req, res, next) => {
        if (!FEATURES[featureKey])
            return res.status(404).json({ error: 'Feature not available on your plan' });
        next();
    };
}

// ==================== AUTH ====================

app.post('/api/auth/login', async (req, res) => {
    try {
        const { email, password } = req.body;
        if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
        // Support login by phone OR email (cast phone to text for comparison)
        const user = await db.one(`SELECT * FROM users WHERE email=$1 OR phone::text=$1`, [email.toString().trim()]);
        if (!user || user.status === 'inactive') return res.status(401).json({ error: 'Invalid credentials' });
        const passOk = bcrypt.compareSync(password, user.password);
        console.log('Login attempt:', email, '| user found:', !!user, '| pass ok:', passOk);
        if (!passOk) return res.status(401).json({ error: 'Invalid credentials' });
        const token = jwt.sign(
            { id: user.id, email: user.email, authority: user.authority, name: user.name },
            JWT_SECRET, { expiresIn: '7d' }
        );
        let customer = null;
        if (user.authority === 'customer')
            customer = await db.one(`SELECT * FROM customers WHERE user_id=$1`, [user.id]);

        // Kitchen staff get their kitchen info
        let kitchenInfo = null;
        if (['kitchen_manager','kitchen_staff'].includes(user.authority)) {
            // Kitchen is linked by user — for now, return all kitchens if super
            kitchenInfo = user.kitchen_id
                ? await db.one(`SELECT k.* FROM kitchens k WHERE k.id=$1`, [user.kitchen_id])
                : await db.one(`SELECT k.* FROM kitchens k WHERE k.status='active' LIMIT 1`);
        }

        const redirectMap = {
            customer: '/customer',
            kitchen_manager: '/kitchen',
            kitchen_staff: '/kitchen',
            delivery_boy: '/delivery',
            sales_manager: '/sales',
            territory_manager: '/',
        };

        res.json({
            message: 'Login successful', token,
            user: { id: user.id, name: user.name, email: user.email, authority: user.authority, phone: user.phone },
            customer, kitchen: kitchenInfo,
            redirectTo: redirectMap[user.authority] || '/'
        });
    } catch(e) { console.error(e); res.status(500).json({ error: 'Login failed' }); }
});

app.post('/api/auth/register', async (req, res) => {
    try {
        const { name, email, password, phone, address, diet_preference } = req.body;
        if (!name || !email || !password) return res.status(400).json({ error: 'Name, email and password required' });
        const h = bcrypt.hashSync(password, 10);
        const u = await db.one(`INSERT INTO users (name,email,password,phone,authority) VALUES ($1,$2,$3,$4,'customer') RETURNING id`,
            [name, email, h, phone || '']);
        await db.query(`INSERT INTO customers (user_id,name,email,phone,address,diet_preference) VALUES ($1,$2,$3,$4,$5,$6)`,
            [u.id, name, email, phone || '', address || '', diet_preference || 'non_veg']);
        const token = jwt.sign({ id: u.id, email, authority: 'customer', name }, JWT_SECRET, { expiresIn: '7d' });
        res.status(201).json({ message: 'Registered', token, redirectTo: '/customer' });
    } catch(e) {
        if (e.code === '23505') return res.status(400).json({ error: 'Email already registered' });
        res.status(500).json({ error: e.message });
    }
});

// ==================== CUSTOMER APIs ====================

app.get('/api/customer/profile', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT c.*,t.name as territory_name FROM customers c LEFT JOIN territories t ON c.territory_id=t.id WHERE c.user_id=$1`, [req.user.id]);
        if (!c) return res.status(404).json({ error: 'Not found' });
        res.json(c);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/customer/profile', verifyToken, reqCust, async (req, res) => {
    try {
        const { name, phone, alternate_phone, email, address, address_2, city,
            google_location_1, google_location_2, height, weight,
            health_conditions, allergy_info, delivery_instructions, diet_goal,
            diet_preference, allergies, health_notes } = req.body;
        await db.query(`UPDATE customers SET name=$1,phone=$2,alternate_phone=$3,email=$4,
            address=$5,address_2=$6,city=$7,google_location_1=$8,google_location_2=$9,
            height=$10,weight=$11,health_conditions=$12,allergy_info=$13,
            delivery_instructions=$14,diet_goal=$15,diet_preference=$16,
            allergies=$17,health_notes=$18 WHERE user_id=$19`,
            [name,phone,alternate_phone||null,email||null,address||null,address_2||null,
            city||null,google_location_1||null,google_location_2||null,
            height||null,weight||null,health_conditions||null,allergy_info||null,
            delivery_instructions||null,diet_goal||null,diet_preference||'non_veg',
            allergies||null,health_notes||null,req.user.id]);
        await db.query(`UPDATE users SET name=$1,phone=$2 WHERE id=$3`, [name, phone, req.user.id]);
        res.json({ message: 'Updated' });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/customer/subscriptions', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT * FROM customers WHERE user_id=$1`, [req.user.id]);
        if (!c) return res.status(404).json({ error: 'Not found' });
        res.json(await db.all(`
            SELECT o.*,
                p.name as plan_name, p.diet_type, p.meal_types, p.duration_days, p.num_deliveries,
                k.name as kitchen_name,
                (SELECT COUNT(*)::int FROM deliveries WHERE order_id=o.id AND status='delivered') as delivered_count,
                (SELECT COUNT(*)::int FROM deliveries WHERE order_id=o.id AND status='pending') as pending_count,
                (SELECT COUNT(*)::int FROM deliveries WHERE order_id=o.id AND status='skipped' AND is_sunday_skip=0) as skipped_count
            FROM orders o
            LEFT JOIN subscription_plans p ON o.plan_id=p.id
            LEFT JOIN kitchens k ON o.kitchen_id=k.id
            WHERE o.customer_id=$1 ORDER BY o.created_at DESC
        `, [c.id]));
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/customer/calendar', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT * FROM customers WHERE user_id=$1`, [req.user.id]);
        const { month } = req.query;
        if (!month) return res.status(400).json({ error: 'month required (YYYY-MM)' });
        res.json(await db.all(`
            SELECT d.*, mi.name as meal_item_name, mi.calories, mi.veg_tag, mi.non_veg_tag,
                mc.name as category_name, p.name as plan_name, p.diet_type, k.name as kitchen_name
            FROM deliveries d
            LEFT JOIN meal_items mi ON d.meal_item_id=mi.id
            LEFT JOIN meal_categories mc ON mi.category_id=mc.id
            LEFT JOIN orders o ON d.order_id=o.id
            LEFT JOIN subscription_plans p ON o.plan_id=p.id
            LEFT JOIN kitchens k ON d.kitchen_id=k.id
            WHERE d.customer_id=$1 AND d.is_sunday_skip=0
              AND d.delivery_date>=(($2||'-01')::date) AND d.delivery_date<=((($2||'-01')::date + interval '1 month' - interval '1 day'))
            ORDER BY d.delivery_date ASC,
                CASE d.meal_type WHEN 'breakfast' THEN 1 WHEN 'lunch' THEN 2 WHEN 'dinner' THEN 3 ELSE 4 END
        `, [c.id, month]));
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/customer/upcoming-meals', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT * FROM customers WHERE user_id=$1`, [req.user.id]);
        // Include full item details for customer view + show up to 3 days ahead (handles extended last day)
        res.json(await db.all(`
            SELECT d.*, 
                mi.name as meal_item_name, mi.calories, mi.veg_tag, mi.non_veg_tag,
                mi.image_base64, mi.ingredients, mi.allergy_info, mi.description,
                mi.proteins, mi.carbs, mi.fiber,
                mc.name as category_name, p.name as plan_name, k.name as kitchen_name,
                CASE WHEN c.diet_preference IN ('pure_veg','vegan','eggetarian') THEN 1 ELSE 0 END as is_veg_customer
            FROM deliveries d
            LEFT JOIN meal_items mi ON d.meal_item_id=mi.id
            LEFT JOIN meal_categories mc ON mi.category_id=mc.id
            LEFT JOIN orders o ON d.order_id=o.id
            LEFT JOIN subscription_plans p ON o.plan_id=p.id
            LEFT JOIN kitchens k ON d.kitchen_id=k.id
            LEFT JOIN customers c ON d.customer_id=c.id
            WHERE d.customer_id=$1 AND d.is_sunday_skip=0
              AND d.delivery_date >= CURRENT_DATE
              AND d.delivery_date <= CURRENT_DATE + INTERVAL '2 days'
              AND d.status != 'skipped'
            ORDER BY d.delivery_date ASC,
                CASE d.meal_type WHEN 'breakfast' THEN 1 WHEN 'lunch' THEN 2 WHEN 'dinner' THEN 3 ELSE 4 END
        `, [c.id]));
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/customer/delivery-history', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT * FROM customers WHERE user_id=$1`, [req.user.id]);
        res.json(await db.all(`
            SELECT d.*, mi.name as meal_item_name, mc.name as category_name, p.name as plan_name
            FROM deliveries d
            LEFT JOIN meal_items mi ON d.meal_item_id=mi.id
            LEFT JOIN meal_categories mc ON mi.category_id=mc.id
            LEFT JOIN orders o ON d.order_id=o.id
            LEFT JOIN subscription_plans p ON o.plan_id=p.id
            WHERE d.customer_id=$1 AND d.delivery_date<CURRENT_DATE AND d.is_sunday_skip=0
            ORDER BY d.delivery_date DESC LIMIT 60
        `, [c.id]));
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/customer/skip-meal/:id', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT * FROM customers WHERE user_id=$1`, [req.user.id]);
        const d = await db.one(`SELECT * FROM deliveries WHERE id=$1 AND customer_id=$2`, [req.params.id, c.id]);
        if (!d) return res.status(404).json({ error: 'Delivery not found' });
        if (d.status !== 'pending') return res.status(400).json({ error: 'Cannot skip — already ' + d.status });
        const dl = new Date(toDS(d.delivery_date) + 'T22:00:00');
        dl.setDate(dl.getDate() - 1);
        if (new Date() > dl) return res.status(400).json({ error: 'Skip deadline passed (10 PM previous night)' });
        const { reason } = req.body;
        await db.query(`UPDATE deliveries SET status='skipped',skipped_reason=$1 WHERE id=$2`,
            [reason || 'Customer request', d.id]);
        await db.query(`INSERT INTO meal_skip_log (delivery_id,customer_id,reason) VALUES ($1,$2,$3)`,
            [d.id, c.id, reason || 'Customer request']);
        const order = await db.one(`SELECT * FROM orders WHERE id=$1`, [d.order_id]);
        if (order && order.extended_days < 45) {
            const ne = nextWorkDay(toDS(order.end_date));
            await db.query(`UPDATE orders SET end_date=$1,extended_days=extended_days+1 WHERE id=$2`, [ne, order.id]);
            const rr = await resolveForOrder(order, d.meal_type, ne);
            await db.query(
    `INSERT INTO deliveries (order_id,customer_id,kitchen_id,delivery_date,meal_type,
     slot_number,meal_item_id,is_veg_customer,status,is_sunday_skip,delivery_boy_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',0,$9)`,
    [d.order_id, c.id, d.kitchen_id, ne, d.meal_type,
     rr.slot_number, rr.meal_item_id, d.is_veg_customer, d.delivery_boy_id||null]
);
        }
        res.json({ message: `Meal skipped. Subscription extended by 1 working day. No refund.` });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/customer/pause-subscription/:id', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT * FROM customers WHERE user_id=$1`, [req.user.id]);
        const order = await db.one(`SELECT * FROM orders WHERE id=$1 AND customer_id=$2`, [req.params.id, c.id]);
        if (!order) return res.status(404).json({ error: 'Order not found' });
        if (order.order_status !== 'active') return res.status(400).json({ error: 'Order not active' });
        const { pause_start, pause_end } = req.body;
        if (!pause_start || !pause_end) return res.status(400).json({ error: 'Dates required' });
        const days = Math.ceil((new Date(pause_end) - new Date(pause_start)) / 86400000);
        if (days < 1 || days > 30) return res.status(400).json({ error: 'Pause must be 1-30 days' });
        let ext = 0;
        const cur = new Date(pause_start + 'T12:00:00Z');
        const ed = new Date(pause_end + 'T12:00:00Z');
        while (cur <= ed) { if (cur.getUTCDay() !== 0) ext++; cur.setUTCDate(cur.getUTCDate() + 1); }
        await db.query(`UPDATE deliveries SET status='skipped',skipped_reason='Subscription paused' WHERE order_id=$1 AND delivery_date>=$2 AND delivery_date<=$3 AND status='pending' AND is_sunday_skip=0`,
            [order.id, pause_start, pause_end]);
        let ne = new Date(toDS(order.end_date) + 'T12:00:00Z');
        let added = 0;
        while (added < ext) { ne.setUTCDate(ne.getUTCDate() + 1); if (ne.getUTCDay() !== 0) added++; }
        const newEndDate = ne.toISOString().split('T')[0];
        await db.query(`UPDATE orders SET order_status='paused',pause_start=$1,pause_end=$2,end_date=$3 WHERE id=$4`,
            [pause_start, pause_end, newEndDate, order.id]);

        // Insert new delivery rows for each extended working day
        // Get last slot_number used in this order to continue sequence
        const lastSlot = await db.one(`SELECT slot_number,meal_type,meal_item_id,is_veg_customer,kitchen_id,delivery_boy_id
            FROM deliveries WHERE order_id=$1 AND status!='skipped' ORDER BY delivery_date DESC LIMIT 1`, [order.id]);

        // Get skipped deliveries to know what slots were paused
        const skippedDels = await db.all(`SELECT * FROM deliveries
            WHERE order_id=$1 AND delivery_date>=$2 AND delivery_date<=$3
            AND skipped_reason='Subscription paused' ORDER BY delivery_date ASC`,
            [order.id, pause_start, pause_end]);

        // Create new rows after new end_date for each skipped delivery
        let insertDate = new Date(toDS(order.end_date) + 'T12:00:00Z');
        for (const skipped of skippedDels) {
            // Advance to next working day
            insertDate.setUTCDate(insertDate.getUTCDate() + 1);
            while (insertDate.getUTCDay() === 0) insertDate.setUTCDate(insertDate.getUTCDate() + 1);
            const ds = insertDate.toISOString().split('T')[0];
            const rr = await resolveForOrder(order, skipped.meal_type, ds);
            await db.query(
                `INSERT INTO deliveries (order_id,customer_id,kitchen_id,delivery_date,meal_type,
                 slot_number,meal_item_id,is_veg_customer,status,is_sunday_skip,delivery_boy_id)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',0,$9)`,
                [order.id, c.id, skipped.kitchen_id, ds, skipped.meal_type,
                 rr.slot_number, rr.meal_item_id, skipped.is_veg_customer, skipped.delivery_boy_id||null]
            );
        }

        res.json({ message: `Paused ${ext} days. Schedule extended to ${newEndDate}. New deliveries created.` });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/customer/cancel-subscription/:id', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT * FROM customers WHERE user_id=$1`, [req.user.id]);
        const order = await db.one(`SELECT * FROM orders WHERE id=$1 AND customer_id=$2`, [req.params.id, c.id]);
        if (!order) return res.status(404).json({ error: 'Order not found' });
        if (['cancelled','completed'].includes(order.order_status))
            return res.status(400).json({ error: 'Already ' + order.order_status });
        await db.query(`UPDATE orders SET order_status='cancelled' WHERE id=$1`, [order.id]);
        await cancelOrderDeliveries(order.id);
        res.json({ message: 'Cancelled. No refund as per policy.' });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/customer/plans', async (req, res) => {
    try { res.json(await db.all(`SELECT * FROM subscription_plans WHERE status='active' ORDER BY price ASC`)); }
    catch(e) { res.status(500).json({ error: e.message }); }
});

// ==================== KITCHEN DASHBOARD APIs ====================

// Kitchen daily summary — the main report
// Returns: per meal_type → items to prepare with counts, split by veg/non-veg
// Then: skipped breakdown by veg/non-veg
// Then: net to prepare
app.get('/api/kitchen/daily-summary', verifyToken, reqKitchen, async (req, res) => {
    try {
        const { date, kitchen_id } = req.query;
        const targetDate = date || new Date().toISOString().split('T')[0];

        // Params
        const params = [targetDate];
        let kitchenFilter = '';
        if (kitchen_id) {
            params.push(parseInt(kitchen_id));
            kitchenFilter = `AND d.kitchen_id=$${params.length}`;
        }

        // All deliveries for this date, excluding Sundays and sunday_skip rows
        const allDeliveries = await db.all(`
            SELECT
                d.id, d.meal_type, d.status, d.is_veg_customer,
                d.meal_item_id, mi.name as meal_item_name,
                mi.veg_tag, mi.non_veg_tag, mi.eggetarian_tag, mi.vegan_tag,
                mi.calories, mi.image_base64, mi.allergy_info as item_allergy,
                c.name as customer_name, c.phone as customer_phone,
                c.address as customer_address, c.diet_preference,
                c.allergy_info as customer_allergy, c.delivery_instructions
            FROM deliveries d
            LEFT JOIN meal_items mi ON d.meal_item_id=mi.id
            LEFT JOIN customers c ON d.customer_id=c.id
            WHERE d.delivery_date=$1 AND d.is_sunday_skip=0
            ${kitchenFilter}
            ORDER BY d.meal_type, mi.name, c.name
        `, params);

        // Group by meal_type
        const mealTypes = [...new Set(allDeliveries.map(d => d.meal_type))];
        const summary = {};

        for (const mt of mealTypes) {
            const rows = allDeliveries.filter(d => d.meal_type === mt);
            const pending = rows.filter(d => d.status === 'pending');
            const skipped = rows.filter(d => d.status === 'skipped');
            const delivered = rows.filter(d => d.status === 'delivered');

            // Group pending by meal item
            const itemGroups = {};
            for (const r of pending) {
                const key = r.meal_item_id || 'unassigned';
                if (!itemGroups[key]) {
                    itemGroups[key] = {
                        meal_item_id: r.meal_item_id,
                        meal_item_name: r.meal_item_name || 'Not assigned',
                        calories: r.calories,
                        image_base64: r.image_base64,
                        veg_tag: r.veg_tag,
                        non_veg_tag: r.non_veg_tag,
                        total: 0, veg_count: 0, non_veg_count: 0
                    };
                }
                itemGroups[key].total++;
                if (r.is_veg_customer) itemGroups[key].veg_count++;
                else itemGroups[key].non_veg_count++;
            }

            // Skipped breakdown
            const skippedVeg = skipped.filter(d => d.is_veg_customer).length;
            const skippedNonVeg = skipped.filter(d => !d.is_veg_customer).length;

            // Delivered breakdown
            const deliveredVeg = delivered.filter(d => d.is_veg_customer).length;
            const deliveredNonVeg = delivered.filter(d => !d.is_veg_customer).length;

            summary[mt] = {
                meal_type: mt,
                total_customers: rows.length,
                items_to_prepare: Object.values(itemGroups),
                pending_total: pending.length,
                pending_veg: pending.filter(d => d.is_veg_customer).length,
                pending_non_veg: pending.filter(d => !d.is_veg_customer).length,
                skipped_total: skipped.length,
                skipped_veg: skippedVeg,
                skipped_non_veg: skippedNonVeg,
                delivered_total: delivered.length,
                delivered_veg: deliveredVeg,
                delivered_non_veg: deliveredNonVeg,
                net_to_prepare: pending.length, // pending = not yet delivered or skipped
                net_veg: pending.filter(d => d.is_veg_customer).length,
                net_non_veg: pending.filter(d => !d.is_veg_customer).length,
                customer_list: rows.map(r => ({
                    name: r.customer_name,
                    phone: r.customer_phone,
                    address: r.customer_address,
                    diet: r.diet_preference,
                    item: r.meal_item_name || 'Not assigned',
                    status: r.status,
                    is_veg: !!r.is_veg_customer,
                    allergy_info: r.customer_allergy || r.item_allergy || null,
                    delivery_instructions: r.delivery_instructions || null
                }))
            };
        }

        res.json({ date: targetDate, summary, kitchen_id: kitchen_id || 'all' });
    } catch(e) { console.error(e); res.status(500).json({ error: e.message }); }
});

// Kitchen list of kitchens for the login dropdown
app.get('/api/kitchen/list', verifyToken, async (req, res) => {
    try {
        const own = ['kitchen_manager','kitchen_staff'].includes(req.scope?.role) ? req.scope.kitchen_id : null;
        res.json(await db.all(`SELECT id,name,address FROM kitchens WHERE status='active' ${own?'AND id=$1':''} ORDER BY name`, own?[own]:[]));
    }
    catch(e) { res.status(500).json({ error: e.message }); }
});

// Mark delivery as delivered (kitchen staff action)
app.put('/api/kitchen/delivery/:id/deliver', verifyToken, reqKitchen, async (req, res) => {
    try {
        const { delivery_agent, notes } = req.body;
        await db.query(`UPDATE deliveries SET status='delivered',delivery_agent=$1,notes=$2,delivered_at=NOW() WHERE id=$3`,
            [delivery_agent || null, notes || null, req.params.id]);
        res.json({ message: 'Marked as delivered' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// ==================== ADMIN STATS ====================

app.get('/api/admin/stats', verifyToken, async (req, res) => {
    try {
        if (req.scope?.role === 'territory_manager') {
            const t = parseInt(req.scope.territory_id);
            const one = async q => (await db.one(q)).c;
            const oc = `FROM orders o JOIN customers c ON o.customer_id=c.id WHERE c.territory_id=${t} AND o.order_status NOT IN ('website_pending','website_assigned')`;
            const dc = `FROM deliveries d JOIN customers c ON d.customer_id=c.id WHERE c.territory_id=${t} AND d.delivery_date=CURRENT_DATE AND d.is_sunday_skip=0`;
            return res.json({
                totalCustomers: await one(`SELECT COUNT(*)::int c FROM customers WHERE status='active' AND territory_id=${t}`),
                totalOrders: await one(`SELECT COUNT(*)::int c ${oc}`),
                activeOrders: await one(`SELECT COUNT(*)::int c ${oc} AND o.order_status='active'`),
                totalRevenue: await one(`SELECT COALESCE(SUM(o.paid_amount),0) c ${oc}`),
                pendingDeliveries: await one(`SELECT COUNT(*)::int c ${dc} AND d.status='pending'`),
                todayDeliveries: await one(`SELECT COUNT(*)::int c ${dc}`),
                totalMeals: await one(`SELECT COUNT(*)::int c FROM meal_items WHERE status='active'`),
                totalPlans: await one(`SELECT COUNT(*)::int c FROM subscription_plans WHERE status='active'`),
                recentOrders: await db.all(`SELECT o.*,c.name as customer_name,p.name as plan_name FROM orders o JOIN customers c ON o.customer_id=c.id LEFT JOIN subscription_plans p ON o.plan_id=p.id WHERE c.territory_id=${t} ORDER BY o.created_at DESC LIMIT 5`)
            });
        }
        const [tc,to,ao,tr,pd,td,tm,tp,ro] = await Promise.all([
            db.one(`SELECT COUNT(*)::int as c FROM customers WHERE status='active'`),
            db.one(`SELECT COUNT(*)::int as c FROM orders WHERE order_status NOT IN ('website_pending','website_assigned')`),
            db.one(`SELECT COUNT(*)::int as c FROM orders WHERE order_status='active'`),
            db.one(`SELECT COALESCE(SUM(paid_amount),0) as t FROM orders WHERE order_status NOT IN ('website_pending','website_assigned')`),
            db.one(`SELECT COUNT(*)::int as c FROM deliveries WHERE status='pending' AND delivery_date=CURRENT_DATE AND is_sunday_skip=0`),
            db.one(`SELECT COUNT(*)::int as c FROM deliveries WHERE delivery_date=CURRENT_DATE AND is_sunday_skip=0`),
            db.one(`SELECT COUNT(*)::int as c FROM meal_items WHERE status='active'`),
            db.one(`SELECT COUNT(*)::int as c FROM subscription_plans WHERE status='active'`),
            db.all(`SELECT o.*,c.name as customer_name,p.name as plan_name FROM orders o LEFT JOIN customers c ON o.customer_id=c.id LEFT JOIN subscription_plans p ON o.plan_id=p.id ORDER BY o.created_at DESC LIMIT 5`)
        ]);
        res.json({ totalCustomers:tc.c, totalOrders:to.c, activeOrders:ao.c, totalRevenue:tr.t, pendingDeliveries:pd.c, todayDeliveries:td.c, totalMeals:tm.c, totalPlans:tp.c, recentOrders:ro });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// ==================== ADMIN CATEGORIES ====================
app.get('/api/admin/categories', verifyToken, async (req, res) => {
    try { res.json(await db.all(`SELECT mc.*, 
  COUNT(mi.id) as total_items,
  SUM(CASE WHEN mi.veg_tag=1 THEN 1 ELSE 0 END) as veg_count,
  SUM(CASE WHEN mi.non_veg_tag=1 THEN 1 ELSE 0 END) as non_veg_count
FROM meal_categories mc
LEFT JOIN meal_items mi ON mi.category_id=mc.id AND mi.status='active'
WHERE mc.status='active'
GROUP BY mc.id
ORDER BY mc.name`)); }
    catch(e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/categories', verifyToken, async (req, res) => {
    try {
        const { name, description } = req.body;
        if (!name) return res.status(400).json({ error: 'Name required' });
        const r = await db.one(`INSERT INTO meal_categories (name,description) VALUES ($1,$2) RETURNING id`, [name, description || '']);
        res.status(201).json({ message: 'Created', categoryId: r.id });
    } catch(e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/admin/categories/:id', verifyToken, async (req, res) => {
    try { await db.query(`UPDATE meal_categories SET status='inactive' WHERE id=$1`, [req.params.id]); res.json({ message: 'Deleted' }); }
    catch(e) { res.status(500).json({ error: e.message }); }
});

// ==================== ADMIN MEAL ITEMS ====================
app.get('/api/admin/meal-items', verifyToken, async (req, res) => {
    try { res.json(await db.all(`SELECT m.*,c.name as category_name FROM meal_items m LEFT JOIN meal_categories c ON m.category_id=c.id WHERE m.status='active' ORDER BY c.name,m.name`)); }
    catch(e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/meal-items', verifyToken, async (req, res) => {
    try {
        const { name,category_id,veg_tag,non_veg_tag,eggetarian_tag,vegan_tag,description,ingredients,allergy_info,calories,proteins,carbs,fiber,sugar,vitamins,mrp,image_base64 } = req.body;
        if (!name || !category_id) return res.status(400).json({ error: 'Name and category required' });
        const r = await db.one(`INSERT INTO meal_items (name,category_id,veg_tag,non_veg_tag,eggetarian_tag,vegan_tag,description,ingredients,allergy_info,calories,proteins,carbs,fiber,sugar,vitamins,mrp,image_base64) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
            [name,category_id,veg_tag?1:0,non_veg_tag?1:0,eggetarian_tag?1:0,vegan_tag?1:0,description||'',ingredients||'',allergy_info||'',calories||0,proteins||null,carbs||null,fiber||null,sugar||null,vitamins||'',mrp||0,image_base64||null]);
        res.status(201).json({ message: 'Created', mealItemId: r.id });
    } catch(e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/admin/meal-items/:id', verifyToken, async (req, res) => {
    try { await db.query(`UPDATE meal_items SET status='inactive' WHERE id=$1`, [req.params.id]); res.json({ message: 'Deleted' }); }
    catch(e) { res.status(500).json({ error: e.message }); }
});

// ==================== ADMIN TERRITORIES ====================
app.get('/api/admin/states', verifyToken, async (req, res) => {
    try {
        res.json(await db.all(`SELECT s.*, (SELECT COUNT(*)::int FROM territories t WHERE t.state_id=s.id AND t.status='active') as territory_count
            FROM states s WHERE s.status='active' ORDER BY s.name`));
    } catch(e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/states', verifyToken, async (req, res) => {
    try {
        const name = (req.body.name || '').trim();
        if (!name) return res.status(400).json({ error: 'Name required' });
        const r = await db.one(`INSERT INTO states (name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET status='active' RETURNING id`, [name]);
        res.status(201).json({ message: 'Created', stateId: r.id });
    } catch(e) { res.status(400).json({ error: e.message }); }
});
app.put('/api/admin/states/:id', verifyToken, async (req, res) => {
    try {
        const name = (req.body.name || '').trim();
        if (!name) return res.status(400).json({ error: 'Name required' });
        await db.query(`UPDATE states SET name=$1 WHERE id=$2`, [name, req.params.id]);
        res.json({ message: 'Updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/admin/states/:id', verifyToken, async (req, res) => {
    try {
        const n = await db.one(`SELECT COUNT(*)::int n FROM territories WHERE state_id=$1 AND status='active'`, [req.params.id]);
        if (n.n > 0) return res.status(400).json({ error: `Move or delete its ${n.n} territor${n.n>1?'ies':'y'} first` });
        await db.query(`UPDATE territories SET state_id=NULL WHERE state_id=$1`, [req.params.id]);
        await db.query(`DELETE FROM states WHERE id=$1`, [req.params.id]);
        res.json({ message: 'Deleted' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

app.get('/api/admin/territories', verifyToken, async (req, res) => {
    try {
        const tr = await db.all(`SELECT t.*, s.name as state_name,
            (SELECT COUNT(*)::int FROM kitchens k WHERE k.territory_id=t.id AND k.status='active') as kitchen_count
            FROM territories t LEFT JOIN states s ON t.state_id=s.id WHERE t.status='active' ORDER BY s.name NULLS LAST, t.name`);
        const tpt = req.scope?.role === 'territory_manager' ? req.scope.territory_id : null;
        res.json(tpt ? tr.filter(t => t.id == tpt) : tr);
    }
    catch(e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/territories', verifyToken, async (req, res) => {
    try {
        const { name, description, state_id } = req.body;
        if (!name) return res.status(400).json({ error: 'Name required' });
        if (!state_id) return res.status(400).json({ error: 'State required' });
        const r = await db.one(`INSERT INTO territories (name,description,state_id) VALUES ($1,$2,$3) RETURNING id`, [name, description || '', parseInt(state_id)]);
        res.status(201).json({ message: 'Created', territoryId: r.id });
    } catch(e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/admin/territories/:id', verifyToken, async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        const k = await db.one(`SELECT COUNT(*)::int n FROM kitchens WHERE territory_id=$1 AND status='active'`, [id]);
        if (k.n > 0) return res.status(400).json({ error: `Delete or move its ${k.n} kitchen${k.n>1?'s':''} first` });
        const c = await db.one(`SELECT COUNT(*)::int n FROM customers WHERE territory_id=$1 AND status='active'`, [id]).catch(() => ({ n: 0 }));
        if (c.n > 0) return res.status(400).json({ error: `${c.n} active customer(s) still belong to this territory` });
        try { await db.query(`DELETE FROM kitchens WHERE territory_id=$1 AND status<>'active'`, [id]); await db.query(`DELETE FROM territories WHERE id=$1`, [id]); res.json({ message: 'Deleted' }); }
        catch (e) { if (e.code === '23503') { await db.query(`UPDATE territories SET status='inactive', name=name||' (removed '||id||')' WHERE id=$1`, [id]); return res.json({ message: 'Removed (history kept)' }); } throw e; }
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// ==================== ADMIN KITCHENS ====================
app.get('/api/admin/kitchens', verifyToken, async (req, res) => {
    try {
        const territory_id = req.query.territory_id;
        const query = territory_id
            ? `SELECT k.*,t.name as territory_name,t.state_id,st.name as state_name FROM kitchens k LEFT JOIN territories t ON k.territory_id=t.id LEFT JOIN states st ON t.state_id=st.id WHERE k.status='active' AND k.territory_id=$1 ORDER BY k.name`
            : `SELECT k.*,t.name as territory_name,t.state_id,st.name as state_name FROM kitchens k LEFT JOIN territories t ON k.territory_id=t.id LEFT JOIN states st ON t.state_id=st.id WHERE k.status='active' ORDER BY st.name NULLS LAST,t.name,k.name`;
        const kr = await db.all(query, territory_id ? [territory_id] : []);
        const tpk = req.scope?.role === 'territory_manager' ? req.scope.territory_id : null;
        res.json(tpk ? kr.filter(k => k.territory_id == tpk) : kr);
    }
    catch(e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/kitchens', verifyToken, async (req, res) => {
    try {
        const { name, territory_id, address, capacity } = req.body;
        if (!name || !territory_id) return res.status(400).json({ error: 'Name and territory required' });
        const r = await db.one(`INSERT INTO kitchens (name,territory_id,address,capacity) VALUES ($1,$2,$3,$4) RETURNING id`, [name, territory_id, address || '', capacity || 100]);
        res.status(201).json({ message: 'Created', kitchenId: r.id });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// ==================== PLAN MENUS (28-day cycle) ====================

// Get all plan menus with their 24 slots
app.get('/api/admin/plan-menus', verifyToken, async (req, res) => {
    try {
        const menus = await db.all(`SELECT * FROM plan_menus WHERE status='active' ORDER BY created_at DESC`);
        // Attach slot counts
        for (const m of menus) {
            const slots = await db.all(`
                SELECT pms.*,
                    mc.name as category_name,
                    pi.name as primary_item_name, pi.veg_tag as primary_veg, pi.non_veg_tag as primary_non_veg, pi.image_base64 as primary_image, pi.calories as primary_calories,
                    ai.name as alternate_item_name, ai.veg_tag as alt_veg, ai.non_veg_tag as alt_non_veg, ai.calories as alt_calories,
                    di.name as dinner_item_name, di.calories as dinner_calories, di.veg_tag as dinner_veg,
                    dvi.name as dinner_veg_item_name, dvi.calories as dinner_veg_calories
                FROM plan_menu_slots pms
                LEFT JOIN meal_categories mc ON pms.category_id=mc.id
                LEFT JOIN meal_items pi ON pms.primary_item_id=pi.id
                LEFT JOIN meal_items ai ON pms.alternate_item_id=ai.id
                LEFT JOIN meal_items di ON pms.dinner_item_id=di.id
                LEFT JOIN meal_items dvi ON pms.dinner_veg_item_id=dvi.id
                WHERE pms.plan_menu_id=$1 ORDER BY pms.slot_number
            `, [m.id]);
            m.slots = slots;
            m.slots_filled = slots.filter(s => s.primary_item_id).length;
        }
        res.json(menus);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// Create a new plan menu (just the header — slots added separately)
app.post('/api/admin/plan-menus', verifyToken, async (req, res) => {
    try {
        const { name, meal_type } = req.body;
        if (!name) return res.status(400).json({ error: 'Name required' });
        const r = await db.one(`INSERT INTO plan_menus (name,meal_type) VALUES ($1,$2) RETURNING id`,
            [name, meal_type || 'lunch']);
        // Pre-create 24 empty slots with weekday
        for (let i = 1; i <= 24; i++) {
            const dayType = i % 2 === 1 ? 'veg' : 'non_veg';
            const weekday = ((i - 1) % 6) + 1;
            await db.query(`INSERT INTO plan_menu_slots (plan_menu_id,slot_number,weekday,day_type) VALUES ($1,$2,$3,$4)`,
                [r.id, i, weekday, dayType]);
        }
        res.status(201).json({ message: 'Plan menu created with 24 slots', menuId: r.id });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// Update a single slot (assign primary + alternate items)
app.put('/api/admin/plan-menus/:menuId/slots/:slotNum', verifyToken, async (req, res) => {
    try {
        const { primary_item_id, alternate_item_id, category_id } = req.body;
        await db.query(`UPDATE plan_menu_slots SET primary_item_id=$1,alternate_item_id=$2,category_id=COALESCE($3,category_id) WHERE plan_menu_id=$4 AND slot_number=$5`,
            [primary_item_id || null, alternate_item_id || null, category_id || null, req.params.menuId, req.params.slotNum]);
        // Dinner items (Lunch+Dinner combo plans) - only touched when the keys are sent
        if ('dinner_item_id' in req.body || 'dinner_veg_item_id' in req.body) {
            await db.query(`UPDATE plan_menu_slots SET dinner_item_id=$1,dinner_veg_item_id=$2 WHERE plan_menu_id=$3 AND slot_number=$4`,
                [req.body.dinner_item_id || null, req.body.dinner_veg_item_id || null, req.params.menuId, req.params.slotNum]);
        }
        res.json({ message: 'Slot updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

app.delete('/api/admin/plan-menus/:id', verifyToken, async (req, res) => {
    try {
        await db.query(`DELETE FROM plan_menu_slots WHERE plan_menu_id=$1`, [req.params.id]);
        await db.query(`UPDATE plan_menus SET status='inactive' WHERE id=$1`, [req.params.id]);
        res.json({ message: 'Deleted' });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// ==================== ADMIN PLANS ====================
app.get('/api/admin/subscription-plans', verifyToken, async (req, res) => {
    try {
        res.json(await db.all(`
            SELECT sp.*, pm.name as plan_menu_name, pm.meal_type as plan_menu_meal_type,
                (SELECT COUNT(*) FROM plan_menu_slots WHERE plan_menu_id=pm.id AND primary_item_id IS NOT NULL) as slots_filled
            FROM subscription_plans sp
            LEFT JOIN plan_menus pm ON sp.plan_menu_id=pm.id
            WHERE sp.status='active' ORDER BY sp.price ASC
        `));
    } catch(e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/subscription-plans', verifyToken, async (req, res) => {
    try {
        const { name, duration_days, num_deliveries, diet_type, price, meal_types, plan_menu_id, delivery_days } = req.body;
        if (!name || !duration_days || !num_deliveries || !diet_type || !price || !meal_types)
            return res.status(400).json({ error: 'Missing required fields' });
        const deliveryDaysStr = Array.isArray(delivery_days) ? delivery_days.join(',') : (delivery_days || '1,2,3,4,5,6');
        const { breakfast_menu_id, dinner_menu_id } = req.body;
        const r = await db.one(`INSERT INTO subscription_plans (name,duration_days,num_deliveries,diet_type,price,meal_types,plan_menu_id,breakfast_menu_id,dinner_menu_id,delivery_days) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
            [name, duration_days, num_deliveries, diet_type, price, meal_types, plan_menu_id||null, breakfast_menu_id||null, dinner_menu_id||null, deliveryDaysStr]);
        res.status(201).json({ message: 'Created', planId: r.id });
    } catch(e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/admin/subscription-plans/:id', verifyToken, async (req, res) => {
    try { await db.query(`UPDATE subscription_plans SET status='inactive' WHERE id=$1`, [req.params.id]); res.json({ message: 'Deleted' }); }
    catch(e) { res.status(500).json({ error: e.message }); }
});

// ==================== ADMIN CUSTOMERS ====================
app.get('/api/admin/customers', verifyToken, async (req, res) => {
    try {
        const tp = req.scope?.role === 'territory_manager' ? req.scope.territory_id : null;
        res.json(await db.all(`SELECT c.*,t.name as territory_name,COUNT(o.id)::int as total_orders FROM customers c LEFT JOIN territories t ON c.territory_id=t.id LEFT JOIN orders o ON o.customer_id=c.id WHERE c.status='active' ${tp?'AND c.territory_id=$1':''} GROUP BY c.id,t.name ORDER BY c.created_at DESC`, tp?[tp]:[]));
    } catch(e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/customers', verifyToken, async (req, res) => {
    try {
        const { name, phone, alternate_phone, email, address, address_2, city, territory_id, diet_preference, delivery_instructions } = req.body;
        if (!name || !phone) return res.status(400).json({ error: 'Name and phone required' });
        const existC = await db.one(`SELECT id FROM customers WHERE phone=$1`, [phone]);
        if (existC) return res.status(400).json({ error: 'Customer with this phone already exists' });
        let userId = null;
        const existU = await db.one(`SELECT id FROM users WHERE phone=$1`, [phone]);
        if (!existU) {
            const h = bcrypt.hashSync(phone, 10);
            const u = await db.one(`INSERT INTO users (name,phone,email,password,authority) VALUES ($1,$2,$3,$4,'customer') RETURNING id`,
                [name, phone, email||null, h]);
            userId = u.id;
        } else { userId = existU.id; }
        const r = await db.one(`INSERT INTO customers (user_id,name,phone,alternate_phone,email,address,address_2,city,territory_id,diet_preference,delivery_instructions) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
            [userId,name,phone,alternate_phone||null,email||null,address||null,address_2||null,city||null,territory_id||null,diet_preference||'non_veg',delivery_instructions||null]);
        res.status(201).json({ message: 'Created', customerId: r.id, defaultPassword: phone });
    } catch(e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/admin/customers/:id', verifyToken, async (req, res) => {
    try { await db.query(`UPDATE customers SET status='inactive' WHERE id=$1`, [req.params.id]); res.json({ message: 'Deleted' }); }
    catch(e) { res.status(500).json({ error: e.message }); }
});

// ==================== ADMIN ORDERS ====================
app.get('/api/admin/orders', verifyToken, async (req, res) => {
    try {
        const tp = req.scope?.role === 'territory_manager' ? req.scope.territory_id : null;
        res.json(await db.all(`SELECT o.*,c.name as customer_name,c.phone as customer_phone,c.diet_preference,p.name as plan_name,k.name as kitchen_name FROM orders o LEFT JOIN customers c ON o.customer_id=c.id LEFT JOIN subscription_plans p ON o.plan_id=p.id LEFT JOIN kitchens k ON o.kitchen_id=k.id ${tp?'WHERE COALESCE(k.territory_id,c.territory_id)=$1':''} ORDER BY o.created_at DESC`, tp?[tp]:[]));
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// ============================================================
// Shared order-creation logic — used by both /api/admin/orders
// (below) and /api/external/subscriptions (the website's checkout).
// This is the exact same logic that used to live inline in
// /api/admin/orders, extracted so both call paths generate
// deliveries identically and never drift apart.
// ============================================================

// Keep upcoming pending deliveries in step with the customer's default rider
async function syncCustomerRider(customerId) {
    await db.query(`UPDATE deliveries d SET delivery_boy_id=c.delivery_boy_id, delivery_sequence=COALESCE(NULLIF(c.delivery_sequence,0),d.delivery_sequence)
        FROM customers c WHERE d.customer_id=c.id AND c.id=$1 AND d.status='pending' AND d.delivery_date>=CURRENT_DATE AND d.is_sunday_skip=0`, [customerId]);
}
async function createOrderWithDeliveries({ customer_id, plan_id, kitchen_id, start_date, paid_amount, notes, menu_start_slot }) {
    if (!customer_id || !plan_id || !start_date) {
        const e = new Error('Customer, plan and start date required');
        e.statusCode = 400;
        throw e;
    }

    const plan = await db.one(`SELECT * FROM subscription_plans WHERE id=$1`, [plan_id]);
    if (!plan) { const e = new Error('Plan not found'); e.statusCode = 404; throw e; }

    const customer = await db.one(`SELECT * FROM customers WHERE id=$1`, [customer_id]);
    if (!customer) { const e = new Error('Customer not found'); e.statusCode = 404; throw e; }

    const vegCustomer = isVegCustomer(customer.diet_preference);

    // Parse delivery days for this plan (e.g. [1,3,6] = Mon,Wed,Sat)
    const deliveryDays = (plan.delivery_days || '1,2,3,4,5,6').split(',').map(Number);

    // Load slots per meal type — each meal type can have its own menu
    // breakfast_menu_id, plan_menu_id (lunch), dinner_menu_id
    const getSlots = async (menuId) => {
        if (!menuId) return [];
        return db.all(`SELECT * FROM plan_menu_slots WHERE plan_menu_id=$1 ORDER BY slot_number`, [menuId]);
    };
    const breakfastSlots = await getSlots(plan.breakfast_menu_id);
    const lunchSlots     = await getSlots(plan.plan_menu_id);       // plan_menu_id = lunch menu
    const dinnerSlots    = await getSlots(plan.dinner_menu_id || plan.plan_menu_id); // fallback to lunch menu if no dinner menu

    // For backwards compat — allMenuSlots = lunch slots
    let allMenuSlots = lunchSlots;

    // Filter master slots to only those matching plan delivery days
    // A slot's weekday = ((slot_number-1) % 6) + 1
    const planSlots = allMenuSlots.filter(s => deliveryDays.includes(s.weekday));
    // planSlots is now ordered by slot_number, only matching weekdays
    // e.g. Mon/Wed/Sat plan: slots [1,3,6, 7,9,12, 13,15,18, 19,21,24]

    // startSlot: which index in planSlots to begin from (0-based)
    // Auto-calculate start slot from start_date weekday
    // Mon=slot1, Tue=slot2, Wed=slot3, Thu=slot4, Fri=slot5, Sat=slot6
    // If menu_start_slot passed explicitly use that, otherwise derive from date
    let startSlotNum = parseInt(menu_start_slot) || 0;
    if (!startSlotNum && start_date && planSlots.length > 0) {
        const startDow = new Date(start_date + 'T12:00:00Z').getUTCDay(); // 0=Sun,1=Mon..6=Sat
        // Map weekday to slot offset within a week (Mon=0,Tue=1...Sat=5)
        const dowToOffset = {1:0,2:1,3:2,4:3,5:4,6:5};
        const weekOffset = dowToOffset[startDow] ?? 0;
        // Find the slot that matches this weekday offset
        // Slots cycle weekly: slot 1-6=week1, 7-12=week2 etc
        // Just use weekday offset directly as starting slot index
        startSlotNum = (weekOffset % planSlots.length) + 1;
    }
    startSlotNum = startSlotNum || 1;

    // Find starting index in planSlots
    let startIdx = 0;
    if (planSlots.length > 0) {
        const found = planSlots.findIndex(s => s.slot_number >= startSlotNum);
        startIdx = found >= 0 ? found : 0;
    }

    const mealTypes = plan.meal_types ? plan.meal_types.split(',').map(s => s.trim()) : ['lunch'];
    const numDeliveries = plan.num_deliveries || 24;

    // Generate actual calendar dates for this plan's delivery days
    // We need numDeliveries dates that match the plan's delivery days (no Sundays ever)
    function genDatesForDays(startStr, count, allowedWeekdays) {
        const dates = [];
        const d = new Date(startStr + 'T12:00:00Z');
        while (dates.length < count) {
            const dow = d.getUTCDay(); // 0=Sun,1=Mon...6=Sat
            if (dow !== 0 && allowedWeekdays.includes(dow)) {
                dates.push(d.toISOString().split('T')[0]);
            }
            d.setUTCDate(d.getUTCDate() + 1);
        }
        return dates;
    }

    const dates = genDatesForDays(start_date, numDeliveries, deliveryDays);
    const end_date = dates[dates.length - 1];

    // Calculate next_start_slot for renewal:
    // After using numDeliveries slots from planSlots starting at startIdx,
    // next order should start at (startIdx + numDeliveries) % planSlots.length
    let nextStartSlot = 1;
    if (planSlots.length > 0) {
        const nextIdx = (startIdx + numDeliveries) % planSlots.length;
        nextStartSlot = planSlots[nextIdx]?.slot_number || 1;
    }

    const ord = await db.one(
        `INSERT INTO orders (customer_id,plan_id,kitchen_id,start_date,end_date,menu_start_slot,total_amount,paid_amount,notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [customer_id, plan_id, kitchen_id||null, start_date, end_date, startSlotNum, plan.price, paid_amount||0, notes||'']
    );

    // Date-anchored: item depends only on the calendar date (same for every customer)
    const vegWeekdays = await getVegWeekdays();
    for (const ds of dates) {
        for (const mt of mealTypes) {
            const r = await resolveMenuForDelivery(plan, mt, ds, customer.diet_preference, vegWeekdays);
            await db.query(
                `INSERT INTO deliveries (order_id,customer_id,kitchen_id,delivery_date,meal_type,slot_number,meal_item_id,is_veg_customer,status,is_sunday_skip,delivery_boy_id,delivery_sequence) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',0,$9,$10)`,
                [ord.id, customer_id, kitchen_id||null, ds, mt, r.slot_number, r.meal_item_id, vegCustomer?1:0, customer.delivery_boy_id||null, customer.delivery_sequence||0]
            );
        }
    }

    return {
        orderId: ord.id,
        deliveries: dates.length * mealTypes.length,
        vegCustomer, nextStartSlot,
        startSlot: startSlotNum, endDate: end_date,
    };
}

app.post('/api/admin/orders', verifyToken, async (req, res) => {
    try {
        const { customer_id, plan_id, kitchen_id, start_date, paid_amount, notes, menu_start_slot } = req.body;
        const result = await createOrderWithDeliveries({ customer_id, plan_id, kitchen_id, start_date, paid_amount, notes, menu_start_slot });
        res.status(201).json({ message: 'Order created', ...result });
    } catch(e) {
        console.error(e);
        res.status(e.statusCode || 400).json({ error: e.message });
    }
});

// ============================================================
// External order intake — called by the Salad Caffe website's
// PHP checkout backend (verify-payment.php) right after a
// Razorpay payment is verified. Protected by a shared API key,
// NOT the JWT-based verifyToken used by the admin/customer UIs —
// this is a server-to-server call, not a logged-in session.
// ============================================================
const EXTERNAL_ORDERS_API_KEY = process.env.EXTERNAL_ORDERS_API_KEY;

function requireApiKey(req, res, next) {
    const key = req.headers['x-api-key'];
    if (!EXTERNAL_ORDERS_API_KEY || key !== EXTERNAL_ORDERS_API_KEY) {
        return res.status(401).json({ error: 'Unauthorized' });
    }
    next();
}

// Website diet type -> customers.diet_preference (personal identity used
// for item selection). Keys match the website's dietType values exactly,
// which also match subscription_plans.diet_type exactly ('Veg','Mixed','Non-Veg').
const DIET_PREFERENCE_MAP = {
    'Veg': 'pure_veg',
    'Mixed': 'non_veg',
    'Non-Veg': 'non_veg',
};

// Website meals object -> mealbox's comma meal_types string.
function mealsToMealTypes(meals) {
    const order = ['breakfast', 'lunch', 'dinner'];
    return order.filter(m => meals && meals[m]).join(',');
}

// The plan admin creates once via the SQL snippet handed over separately —
// a 0-delivery placeholder plan that just satisfies orders.plan_id's
// NOT NULL constraint. Set as a Railway env var once created.
const WEBSITE_PENDING_PLAN_ID = parseInt(process.env.WEBSITE_PENDING_PLAN_ID, 10);

app.post('/api/external/subscriptions', requireApiKey, async (req, res) => {
    const {
        name, phone, email, address,
        dietType,       // 'Veg' | 'Mixed' | 'Non-Veg'
        meals,          // { breakfast, lunch, dinner }
        durationDays,   // 7 | 12 | 24 | 30
        location,       // 'Trivandrum' | 'Kochi' — matched against territories.name
        preferredStartDate, // 'YYYY-MM-DD', customer-chosen on the website (never a Sunday)
        amountPaid, amountDue, paymentMethod, // paymentMethod: 'online' (default) | 'cod'
        razorpayOrderId, razorpayPaymentId, referralCode,
    } = req.body;

    if (!name || !phone) {
        return res.status(400).json({ error: 'Missing required fields' });
    }
    if (!WEBSITE_PENDING_PLAN_ID) {
        console.error('WEBSITE_PENDING_PLAN_ID env var not set — run the one-time SQL setup first.');
        return res.status(500).json({ error: 'Server not configured for website orders yet' });
    }

    const isCod = paymentMethod === 'cod';

    try {
        // ---- Look up territory_id from the website's location name ----
        // Falls back to NULL if no match — logged so it's easy to spot a
        // naming mismatch (e.g. website says "Trivandrum" but the
        // territories table has "Thiruvananthapuram").
        let territoryId = null;
        if (location) {
            const territory = await db.one(`SELECT id FROM territories WHERE name ILIKE $1 LIMIT 1`, [location]);
            if (territory) {
                territoryId = territory.id;
            } else {
                console.error(`No territory match for location="${location}" — customer will be created with no territory.`);
            }
        }

        // ---- Find or create the user + customer ----
        let userId;
        const existingUser = await db.one(`SELECT id FROM users WHERE phone=$1`, [phone]);
        if (existingUser) {
            userId = existingUser.id;
        } else {
            const hashedPhone = bcrypt.hashSync(phone, 10); // same default-password convention as admin/customers
            const newUser = await db.one(
                `INSERT INTO users (name,phone,email,password,authority) VALUES ($1,$2,$3,$4,'customer') RETURNING id`,
                [name, phone, email || null, hashedPhone]
            );
            userId = newUser.id;
        }

        let customerId;
        const existingCustomer = await db.one(`SELECT id FROM customers WHERE phone=$1`, [phone]);
        if (existingCustomer) {
            customerId = existingCustomer.id;
            // Backfill territory if the existing record doesn't have one yet
            if (territoryId) {
                await db.query(`UPDATE customers SET territory_id=COALESCE(territory_id,$1) WHERE id=$2`, [territoryId, customerId]);
            }
        } else {
            const dietPreference = DIET_PREFERENCE_MAP[dietType] || 'non_veg';
            const newCustomer = await db.one(
                `INSERT INTO customers (user_id,name,phone,email,address,diet_preference,territory_id)
                 VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
                [userId, name, phone, email || null, address || null, dietPreference, territoryId]
            );
            customerId = newCustomer.id;
        }

        // ---- Log a placeholder order for manual review/assignment ----
        // No deliveries are generated here at all — deliberately. Once you
        // (admin) look at this and create the real order via the existing
        // "New Order" flow (picking this same customer + the real plan +
        // the right kitchen, which still needs a human — territory alone
        // doesn't determine kitchen), update THIS order's status to
        // 'website_assigned' via Update, so it stays as a record of the
        // original website transaction rather than being deleted.
        const mealTypesStr = mealsToMealTypes(meals);
        // Fall back to tomorrow if the website didn't send a preferred date
        // for some reason; the website itself should never offer a Sunday.
        let orderDate = preferredStartDate;
        if (!orderDate) {
            const tomorrow = new Date();
            tomorrow.setDate(tomorrow.getDate() + 1);
            orderDate = tomorrow.toISOString().split('T')[0];
        }

        // COD orders have NOT been paid — total_amount records what's owed,
        // paid_amount stays 0, and payment_status is flagged distinctly so
        // nobody mistakes this for money already collected.
        const totalAmount = isCod ? (amountDue || 0) : (amountPaid || 0);
        const paidAmount = isCod ? 0 : (amountPaid || 0);
        const paymentStatus = isCod ? 'cod_pending' : 'paid';

        const noteText = (isCod
                ? `WEBSITE ORDER (CASH ON DELIVERY) — needs plan assignment.\n`
                : `WEBSITE ORDER — needs plan assignment.\n`)
            + `Diet: ${dietType} | Meals: ${mealTypesStr} | Duration: ${durationDays} days | Location: ${location || ''} (territory_id: ${territoryId || 'none'})\n`
            + `Customer's preferred start date: ${orderDate}\n`
            + (isCod
                ? `Amount due on delivery: Rs.${totalAmount} | Referral: ${referralCode || ''}\n`
                : `Amount paid: Rs.${totalAmount} | Referral: ${referralCode || ''}\n`
                  + `Razorpay: ${razorpayOrderId} / ${razorpayPaymentId}`);

        const ord = await db.one(
            `INSERT INTO orders (customer_id,plan_id,start_date,end_date,total_amount,paid_amount,payment_status,order_status,notes)
             VALUES ($1,$2,$3,$3,$4,$5,$6,'website_pending',$7) RETURNING id`,
            [customerId, WEBSITE_PENDING_PLAN_ID, orderDate, totalAmount, paidAmount, paymentStatus, noteText]
        );

        res.status(201).json({ success: true, customerId, orderId: ord.id });
    } catch (err) {
        console.error('External subscription creation failed:', err);
        res.status(500).json({ error: 'Could not create subscription record' });
    }
});

// Edit order — change plan, kitchen, notes, paid_amount
app.put('/api/admin/orders/:id', verifyToken, async (req, res) => {
    try {
        if (!['super_admin','admin','sales_manager'].includes(req.user.authority))
            return res.status(403).json({ error: 'Not authorized' });
        const { plan_id, kitchen_id, notes, paid_amount, status } = req.body;
        const order = await db.one(`SELECT * FROM orders WHERE id=$1`, [req.params.id]);
        if (!order) return res.status(404).json({ error: 'Order not found' });
        await db.query(`UPDATE orders SET 
            plan_id=COALESCE($1,plan_id),
            kitchen_id=COALESCE($2,kitchen_id),
            notes=COALESCE($3,notes),
            paid_amount=COALESCE($4,paid_amount),
            order_status=COALESCE($5,order_status)
            WHERE id=$6`,
            [plan_id||null, kitchen_id||null, notes||null, paid_amount||null, status||null, req.params.id]);
        if (status === 'cancelled') await cancelOrderDeliveries(req.params.id);
        res.json({ message: 'Order updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// Adjust pending deliveries — remove or add delivery rows
app.post('/api/admin/orders/:id/adjust-deliveries', verifyToken, async (req, res) => {
    try {
        if (!['super_admin','admin'].includes(req.user.authority))
            return res.status(403).json({ error: 'Not authorized' });
        const { pending_count } = req.body;
        if (pending_count === undefined || pending_count < 0)
            return res.status(400).json({ error: 'pending_count required (>= 0)' });

        // Get current pending deliveries ordered by date desc
        const currentPending = await db.all(
            `SELECT id, delivery_date, meal_type FROM deliveries
             WHERE order_id=$1 AND status='pending'
             ORDER BY delivery_date DESC`,
            [req.params.id]
        );
        const current = currentPending.length;
        const target = parseInt(pending_count);
        const diff = target - current;

        if (diff === 0) return res.json({ message: 'No change needed' });

        if (diff < 0) {
            // Remove last N pending rows (most future ones)
            const toRemove = currentPending.slice(0, Math.abs(diff)).map(d => d.id);
            await db.query(
                `DELETE FROM deliveries WHERE id = ANY($1::int[])`,
                [toRemove]
            );
            // Update end_date to last remaining pending or last delivered
            await db.query(
                `UPDATE orders SET end_date = COALESCE(
                    (SELECT MAX(delivery_date) FROM deliveries WHERE order_id=$1 AND status='pending'),
                    (SELECT MAX(delivery_date) FROM deliveries WHERE order_id=$1 AND status='delivered'),
                    end_date
                ) WHERE id=$1`,
                [req.params.id]
            );
            return res.json({ message: `Removed ${Math.abs(diff)} pending deliveries. ${target} pending remaining.` });
        } else {
            // Add N delivery rows after current end date
            // Copy pattern from last pending delivery
            const lastPending = currentPending[currentPending.length - 1] ||
                await db.one(`SELECT * FROM deliveries WHERE order_id=$1 ORDER BY delivery_date DESC LIMIT 1`, [req.params.id]);
            if (!lastPending) return res.status(400).json({ error: 'No deliveries found to copy pattern from' });

            // Get all meal_types for this order (lunch, dinner, etc.)
            const mealTypes = await db.all(
                `SELECT DISTINCT meal_type, kitchen_id, delivery_boy_id, is_veg_customer, meal_item_id, slot_number
                 FROM deliveries WHERE order_id=$1 AND delivery_date=(
                   SELECT MAX(delivery_date) FROM deliveries WHERE order_id=$1
                 )`, [req.params.id]
            );

            const order = await db.one(`SELECT * FROM orders WHERE id=$1`, [req.params.id]);
            let insertDate = new Date(order.end_date + 'T12:00:00Z');

            for (let i = 0; i < diff; i++) {
                // Advance to next working day (skip Sunday)
                insertDate.setUTCDate(insertDate.getUTCDate() + 1);
                while (insertDate.getUTCDay() === 0) insertDate.setUTCDate(insertDate.getUTCDate() + 1);
                const ds = insertDate.toISOString().split('T')[0];
                for (const mt of mealTypes) {
                    const rr = await resolveForOrder(order, mt.meal_type, ds);
                    await db.query(
                        `INSERT INTO deliveries (order_id, customer_id, kitchen_id, delivery_date, meal_type,
                         slot_number, meal_item_id, is_veg_customer, status, is_sunday_skip, delivery_boy_id)
                         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',0,$9)`,
                        [req.params.id, order.customer_id, mt.kitchen_id, ds, mt.meal_type,
                         rr.slot_number, rr.meal_item_id, mt.is_veg_customer, mt.delivery_boy_id||null]
                    );
                }
            }
            // Update end_date
            await db.query(
                `UPDATE orders SET end_date=$1 WHERE id=$2`,
                [insertDate.toISOString().split('T')[0], req.params.id]
            );
            return res.json({ message: `Added ${diff} pending deliveries. ${target} pending total.` });
        }
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// Renew order — creates a new order starting from next slot window
app.post('/api/admin/orders/renew/:id', verifyToken, async (req, res) => {
    try {
        const prevOrder = await db.one(`SELECT o.*,p.delivery_days,p.num_deliveries FROM orders o LEFT JOIN subscription_plans p ON o.plan_id=p.id WHERE o.id=$1`, [req.params.id]);
        if (!prevOrder) return res.status(404).json({ error: 'Order not found' });

        // Get all plan slots filtered by delivery_days
        const allMenuSlots = await db.all(`SELECT * FROM plan_menu_slots WHERE plan_menu_id=(SELECT plan_menu_id FROM subscription_plans WHERE id=$1) ORDER BY slot_number`, [prevOrder.plan_id]);
        const deliveryDays = (prevOrder.delivery_days || '1,2,3,4,5,6').split(',').map(Number);
        const planSlots = allMenuSlots.filter(s => deliveryDays.includes(s.weekday));

        if (!planSlots.length) return res.status(400).json({ error: 'Plan has no menu slots configured' });

        // Find where previous order started, calculate next start
        const prevStartIdx = planSlots.findIndex(s => s.slot_number >= (prevOrder.menu_start_slot || 1));
        const nextIdx = (Math.max(prevStartIdx,0) + (prevOrder.num_deliveries || 24)) % planSlots.length;
        const nextStartSlot = planSlots[nextIdx].slot_number;

        // New order starts day after previous end date
        const prevEnd = toDS(prevOrder.end_date);
        const newStart = nextWorkDay(prevEnd);

        // Delegate to main order creation
        req.body = {
            customer_id: prevOrder.customer_id,
            plan_id: prevOrder.plan_id,
            kitchen_id: prevOrder.kitchen_id,
            start_date: newStart,
            paid_amount: 0,
            notes: `Renewal of order #${prevOrder.id}`,
            menu_start_slot: nextStartSlot
        };

        // Re-run order creation logic by calling itself recursively via internal fetch isn't clean
        // Instead return the params so admin can confirm
        res.json({
            message: 'Renewal ready',
            suggestedStart: newStart,
            nextStartSlot,
            planId: prevOrder.plan_id,
            customerId: prevOrder.customer_id
        });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

app.put('/api/admin/orders/:id/status', verifyToken, async (req, res) => {
    try {
        const { order_status, payment_status, paid_amount } = req.body;
        await db.query(`UPDATE orders SET order_status=COALESCE($1,order_status),payment_status=COALESCE($2,payment_status),paid_amount=COALESCE($3,paid_amount) WHERE id=$4`,
            [order_status || null, payment_status || null, paid_amount || null, req.params.id]);
        if (order_status === 'cancelled') await cancelOrderDeliveries(req.params.id);
        res.json({ message: 'Updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// ==================== ADMIN DELIVERIES ====================
app.get('/api/admin/deliveries', verifyToken, async (req, res) => {
    try {
        const { date, status, kitchen_id } = req.query;
        const params = [];
        let where = 'WHERE d.is_sunday_skip=0';
        if (req.scope?.role === 'territory_manager') { params.push(req.scope.territory_id); where += ` AND COALESCE(k.territory_id,c.territory_id)=$${params.length}`; }
        if (date) { params.push(date); where += ` AND d.delivery_date=$${params.length}`; }
        if (status) { params.push(status); where += ` AND d.status=$${params.length}`; }
        if (kitchen_id) { params.push(parseInt(kitchen_id)); where += ` AND d.kitchen_id=$${params.length}`; }
        res.json(await db.all(`
            SELECT d.*,c.name as customer_name,c.phone as customer_phone,c.address as customer_address,
                c.diet_preference,k.name as kitchen_name,
                mi.name as meal_item_name,mc.name as category_name,COALESCE(dbx.name, CASE WHEN d.partner_name IS NOT NULL THEN 'Third-party: '||d.partner_name END) as rider_name
            FROM deliveries d
            LEFT JOIN delivery_boys dbx ON d.delivery_boy_id=dbx.id
            LEFT JOIN customers c ON d.customer_id=c.id
            LEFT JOIN kitchens k ON d.kitchen_id=k.id
            LEFT JOIN meal_items mi ON d.meal_item_id=mi.id
            LEFT JOIN meal_categories mc ON mi.category_id=mc.id
            ${where}
            ORDER BY d.delivery_date DESC,
                CASE d.meal_type WHEN 'breakfast' THEN 1 WHEN 'lunch' THEN 2 WHEN 'dinner' THEN 3 ELSE 4 END
        `, params));
    } catch(e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/admin/deliveries/:id/status', verifyToken, async (req, res) => {
    try {
        const { status, delivery_agent, notes, delivery_boy_id } = req.body;
        const da = status === 'delivered' ? new Date().toISOString() : null;
        if ('partner_name' in req.body) {
            const pn = String(req.body.partner_name || '').trim() || null;
            await db.query(`UPDATE deliveries SET partner_name=$1,partner_phone=$2,partner_track_url=$3,partner_cost=$4${pn ? ',delivery_boy_id=NULL' : ''} WHERE id=$5`,
                [pn, pn ? (req.body.partner_phone || null) : null, pn ? (req.body.partner_track_url || null) : null, pn && req.body.partner_cost ? parseFloat(req.body.partner_cost) : null, req.params.id]);
        }
        let agent = delivery_agent || null, dbid = null;
        if (delivery_boy_id) {
            const b = await db.one(`SELECT id,name FROM delivery_boys WHERE id=$1`, [parseInt(delivery_boy_id)]);
            if (!b) return res.status(400).json({ error: 'Delivery executive not found' });
            dbid = b.id; agent = b.name;
        }
        await db.query(`UPDATE deliveries SET status=$1,delivery_agent=COALESCE($2,delivery_agent),delivery_boy_id=COALESCE($3,delivery_boy_id),notes=COALESCE($4,notes),delivered_at=COALESCE($5,delivered_at) WHERE id=$6`,
            [status, agent, dbid, notes || null, da, req.params.id]);
        res.json({ message: 'Updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// ==================== HEALTH ====================

// ==================== ADMIN: DELIVERY EXECUTIVES ====================

app.get('/api/admin/delivery-boys/:id/customers', verifyToken, async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        const date = req.query.date || new Date(Date.now() + 5.5*3600*1000).toISOString().slice(0,10);
        const rider = await db.one(`SELECT id,name,phone FROM delivery_boys WHERE id=$1`, [id]);
        if (!rider) return res.status(404).json({ error: 'Not found' });
        const customers = await db.all(`SELECT id,name,phone,address,delivery_sequence FROM customers WHERE delivery_boy_id=$1 AND COALESCE(status,'active')='active' ORDER BY delivery_sequence NULLS LAST, name`, [id]);
        const today = await db.all(`SELECT d.id,d.meal_type,d.status,d.food_ready,d.picked_up_at,c.name as customer_name,c.phone as customer_phone,c.address as customer_address
            FROM deliveries d JOIN customers c ON d.customer_id=c.id
            WHERE d.delivery_boy_id=$1 AND d.delivery_date=$2 AND d.is_sunday_skip=0
            ORDER BY c.delivery_sequence NULLS LAST, d.meal_type`, [id, date]);
        res.json({ rider, date, customers, today });
    } catch(e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/admin/delivery-boys', verifyToken, async (req, res) => {
    try {
        const { kitchen_id } = req.query;
        let q = `SELECT db.*,
            k.name as kitchen_name, t.name as territory_name,
            u.email as login_email,
            (SELECT COUNT(*)::int FROM customers WHERE delivery_boy_id=db.id AND status='active') as customer_count
            FROM delivery_boys db
            LEFT JOIN kitchens k ON db.kitchen_id=k.id
            LEFT JOIN territories t ON db.territory_id=t.id
            LEFT JOIN users u ON db.user_id=u.id
            WHERE db.status='active'`;
        const params = [];
        if (req.scope?.role === 'territory_manager') { params.push(req.scope.territory_id); q += ` AND db.territory_id=$${params.length}`; }
        if (kitchen_id) { params.push(kitchen_id); q += ` AND db.kitchen_id=$${params.length}`; }
        q += ' ORDER BY db.name';
        res.json(await db.all(q, params));
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/delivery-boys', verifyToken, async (req, res) => {
    try {
        const { name, phone, email, kitchen_id, territory_id, vehicle_type, photo_base64, create_login, password } = req.body;
        if (!name || !kitchen_id) return res.status(400).json({ error: 'Name and kitchen required' });
        const kit = await db.one(`SELECT territory_id FROM kitchens WHERE id=$1`, [kitchen_id]);
        if (!kit) return res.status(400).json({ error: 'Kitchen not found' });
        if (territory_id && String(territory_id) !== String(kit.territory_id)) return res.status(400).json({ error: 'Kitchen does not belong to that territory' });
        let user_id = null;
        if (create_login && email && password) {
            const existing = await db.one(`SELECT id FROM users WHERE email=$1`, [email]);
            if (existing) return res.status(400).json({ error: 'Email already registered' });
            const h = bcrypt.hashSync(password, 10);
            const u = await db.one(`INSERT INTO users (name,email,password,phone,authority,kitchen_id) VALUES ($1,$2,$3,$4,'delivery_boy',$5) RETURNING id`,
                [name, email||phone, h, phone||'', kitchen_id]);
            user_id = u.id;
        }
        const r = await db.one(`INSERT INTO delivery_boys (name,phone,email,kitchen_id,territory_id,vehicle_type,photo_base64,user_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
            [name, phone||'', email||'', kitchen_id, kit.territory_id, vehicle_type||'bike', photo_base64||null, user_id]);
        res.status(201).json({ message: 'Delivery executive created', id: r.id });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

app.put('/api/admin/delivery-boys/:id', verifyToken, async (req, res) => {
    try {
        const { name, phone, email, kitchen_id, vehicle_type, photo_base64, status } = req.body;
        let territory_id = null;
        if (kitchen_id) {
            const kit = await db.one(`SELECT territory_id FROM kitchens WHERE id=$1`, [kitchen_id]);
            if (!kit) return res.status(400).json({ error: 'Kitchen not found' });
            if (req.body.territory_id && String(req.body.territory_id) !== String(kit.territory_id)) return res.status(400).json({ error: 'Kitchen does not belong to that territory' });
            territory_id = kit.territory_id;
        }
        await db.query(`UPDATE delivery_boys SET name=COALESCE($1,name),phone=COALESCE($2,phone),email=COALESCE($3,email),kitchen_id=COALESCE($4,kitchen_id),territory_id=COALESCE($5,territory_id),vehicle_type=COALESCE($6,vehicle_type),photo_base64=COALESCE($7,photo_base64),status=COALESCE($8,status) WHERE id=$9`,
            [name||null,phone||null,email||null,kitchen_id||null,territory_id||null,vehicle_type||null,photo_base64||null,status||null,req.params.id]);
        res.json({ message: 'Updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

app.delete('/api/admin/delivery-boys/:id', verifyToken, async (req, res) => {
    try {
        await db.query(`UPDATE delivery_boys SET status='inactive' WHERE id=$1`, [req.params.id]);
        res.json({ message: 'Deleted' });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// Assign default delivery executive to customer
app.put('/api/admin/customers/:id/assign-db', verifyToken, async (req, res) => {
    try {
        const { delivery_boy_id, delivery_sequence } = req.body;
        await db.query(`UPDATE customers SET delivery_boy_id=$1,delivery_sequence=COALESCE($2,delivery_sequence) WHERE id=$3`,
            [delivery_boy_id||null, delivery_sequence||null, req.params.id]);
        await syncCustomerRider(req.params.id);
        res.json({ message: 'Assigned' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// ==================== KITCHEN: ASSIGN VIEW ====================

// Get assignment board for a date — per DB with their customers
app.get('/api/kitchen/assign-board', verifyToken, reqKitchen, async (req, res) => {
    try {
        const { date, kitchen_id } = req.query;
        const targetDate = date || new Date().toISOString().split('T')[0];
        const kid = parseInt(kitchen_id) || null;

        // Get all delivery executives for this kitchen
        const boys = await db.all(`SELECT db.*,
            (SELECT COUNT(*)::int FROM deliveries d WHERE d.delivery_boy_id=db.id AND d.delivery_date=$1 AND d.is_sunday_skip=0 AND d.status!='skipped') as delivery_count
            FROM delivery_boys db WHERE db.kitchen_id=$2 AND db.status='active' ORDER BY db.name`,
            [targetDate, kid]);

        // Get all deliveries for this date+kitchen with customer info
        const deliveries = await db.all(`
            SELECT d.id, d.customer_id, d.delivery_boy_id, d.delivery_sequence, d.status,
                d.meal_type, d.is_veg_customer,
                c.name as customer_name, c.phone as customer_phone,
                c.address as customer_address, c.delivery_sequence as default_sequence,
                mi.name as meal_item_name, mi.veg_tag, mi.non_veg_tag
            FROM deliveries d
            LEFT JOIN customers c ON d.customer_id=c.id
            LEFT JOIN meal_items mi ON d.meal_item_id=mi.id
            WHERE d.delivery_date=$1 AND d.kitchen_id=$2 AND d.is_sunday_skip=0
            ORDER BY d.delivery_boy_id NULLS LAST, d.delivery_sequence ASC, c.name ASC
        `, [targetDate, kid]);

        // Group deliveries by delivery_boy_id
        const board = {
            date: targetDate,
            delivery_boys: boys.map(b => ({
                ...b,
                deliveries: deliveries.filter(d => d.delivery_boy_id === b.id)
            })),
            unassigned: deliveries.filter(d => !d.delivery_boy_id)
        };

        res.json(board);
    } catch(e) { console.error(e); res.status(500).json({ error: e.message }); }
});

// Reassign a delivery to a different delivery executive
app.put('/api/kitchen/assign/:deliveryId', verifyToken, reqKitchen, async (req, res) => {
    try {
        const { delivery_boy_id, delivery_sequence } = req.body;
        await db.query(`UPDATE deliveries SET delivery_boy_id=$1, delivery_sequence=COALESCE($2,delivery_sequence) WHERE id=$3`,
            [delivery_boy_id||null, delivery_sequence||null, req.params.deliveryId]);
        res.json({ message: 'Reassigned' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// Bulk reorder — save sequence after drag-drop
app.post('/api/kitchen/assign/reorder', verifyToken, reqKitchen, async (req, res) => {
    try {
        const { assignments } = req.body;
        // assignments: [{delivery_id, delivery_boy_id, delivery_sequence}]
        for (const a of assignments) {
            await db.query(`UPDATE deliveries SET delivery_boy_id=$1, delivery_sequence=$2 WHERE id=$3`,
                [a.delivery_boy_id||null, a.delivery_sequence||0, a.delivery_id]);
        }
        res.json({ message: 'Reordered', count: assignments.length });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// Auto-assign all unassigned deliveries based on customer default DB
app.post('/api/kitchen/assign/auto', verifyToken, reqKitchen, async (req, res) => {
    try {
        const { date, kitchen_id } = req.body;
        const result = await db.query(`
            UPDATE deliveries d SET delivery_boy_id = c.delivery_boy_id,
                delivery_sequence = c.delivery_sequence
            FROM customers c
            WHERE d.customer_id = c.id
              AND d.delivery_date = $1
              AND d.kitchen_id = $2
              AND d.delivery_boy_id IS NULL
              AND d.is_sunday_skip = 0
              AND c.delivery_boy_id IS NOT NULL
        `, [date, kitchen_id]);
        res.json({ message: 'Auto-assigned', count: result.rowCount });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// ==================== DELIVERY EXECUTIVE PORTAL ====================

app.get('/api/delivery/profile', verifyToken, reqDelivery, async (req, res) => {
    try {
        const db_row = await db.one(`SELECT db.*, k.name as kitchen_name, t.name as territory_name
            FROM delivery_boys db
            LEFT JOIN kitchens k ON db.kitchen_id=k.id
            LEFT JOIN territories t ON db.territory_id=t.id
            WHERE db.user_id=$1`, [req.user.id]);
        if (!db_row) return res.status(404).json({ error: 'Delivery executive profile not found' });
        res.json(db_row);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/delivery/today', verifyToken, reqDelivery, async (req, res) => {
    try {
        const db_row = await db.one(`SELECT id FROM delivery_boys WHERE user_id=$1`, [req.user.id]);
        if (!db_row) return res.status(404).json({ error: 'Profile not found' });
        const date = req.query.date || new Date().toISOString().split('T')[0];
        const deliveries = await db.all(`
            SELECT d.*, c.name as customer_name, c.phone as customer_phone,
                c.address as customer_address,
                c.lat_1, c.lng_1, c.google_location_1,
                c.allergy_info as customer_allergy, c.delivery_instructions,
                mi.name as meal_item_name, mi.calories,
                mi.veg_tag, mi.non_veg_tag, mi.image_base64 as item_image,
                mi.allergy_info as item_allergy,
                p.name as plan_name
            FROM deliveries d
            LEFT JOIN customers c ON d.customer_id=c.id
            LEFT JOIN meal_items mi ON d.meal_item_id=mi.id
            LEFT JOIN orders o ON d.order_id=o.id
            LEFT JOIN subscription_plans p ON o.plan_id=p.id
            WHERE d.delivery_boy_id=$1 AND d.delivery_date=$2
            AND d.is_sunday_skip=0
            AND d.status != 'skipped'
            ORDER BY d.delivery_sequence ASC, c.name ASC
        `, [db_row.id, date]);

        const stats = {
            total: deliveries.length,
            delivered: deliveries.filter(d=>d.status==='delivered').length,
            pending: deliveries.filter(d=>d.status==='pending').length,
            skipped: deliveries.filter(d=>d.status==='skipped').length,
        };
        res.json({ deliveries, stats, date });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/delivery/mark/:id', verifyToken, reqDelivery, async (req, res) => {
    try {
        const db_row = await db.one(`SELECT id FROM delivery_boys WHERE user_id=$1`, [req.user.id]);
        if (!db_row) return res.status(403).json({ error: 'Not authorized' });
        const { status, notes } = req.body;
        if (!['delivered','skipped'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
        const delivery = await db.one(`SELECT * FROM deliveries WHERE id=$1 AND delivery_boy_id=$2`, [req.params.id, db_row.id]);
        if (!delivery) return res.status(404).json({ error: 'Delivery not found or not assigned to you' });
        const da = status==='delivered' ? new Date().toISOString() : null;
        await db.query(`UPDATE deliveries SET status=$1,delivered_at=COALESCE($2,delivered_at),notes=COALESCE($3,notes),delivery_agent=$4 WHERE id=$5`,
            [status, da, notes||null, req.user.name, req.params.id]);
        if (status==='delivered') await notifyCustomer(delivery.customer_id, 'Delivered \u2705', `Your ${MEAL_LABEL[delivery.meal_type]||delivery.meal_type} has been delivered. Enjoy your meal!`, 'delivered');
        res.json({ message: status==='delivered' ? 'Marked as delivered' : 'Marked as skipped' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// Rider picked up the food and is on the way
app.put('/api/delivery/pickup/:id', verifyToken, reqDelivery, async (req, res) => {
    try {
        const r = await db.one(`SELECT id,name FROM delivery_boys WHERE user_id=$1`, [req.user.id]);
        if (!r) return res.status(403).json({ error: 'Not authorized' });
        const d = await db.one(`SELECT * FROM deliveries WHERE id=$1 AND delivery_boy_id=$2`, [req.params.id, r.id]);
        if (!d) return res.status(404).json({ error: 'Delivery not found or not assigned to you' });
        if (d.status !== 'pending') return res.status(400).json({ error: 'Already ' + d.status });
        if (d.picked_up_at) return res.json({ message: 'Already marked on the way' });
        await db.query(`UPDATE deliveries SET picked_up_at=NOW() WHERE id=$1`, [d.id]);
        await notifyCustomer(d.customer_id, 'On the way \ud83d\udef5', `${r.name||'Your rider'} has picked up your ${MEAL_LABEL[d.meal_type]||d.meal_type} and is on the way.`, 'picked_up');
        res.json({ message: 'Marked on the way' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

app.put('/api/kitchen/mark-ready/:date/:mealType', verifyToken, reqKitchen, async (req, res) => {
    try {
        // kitchen_id passed as query param from dashboard (most reliable)
        // fallback: lookup from users.kitchen_id
        let kitchenId = req.query.kitchen_id;
        if (!kitchenId) {
            const u = await db.one(`SELECT kitchen_id FROM users WHERE id=$1`, [req.user.id]);
            kitchenId = u?.kitchen_id;
        }
        // Also try kitchen linked to delivery_boys table
        if (!kitchenId) {
            const dbrow = await db.one(`SELECT kitchen_id FROM delivery_boys WHERE user_id=$1`, [req.user.id]);
            kitchenId = dbrow?.kitchen_id;
        }
        // If still no kitchen, mark ALL pending deliveries for this date/meal regardless of kitchen
        if (kitchenId) {
            const fresh = await db.all(
                `UPDATE deliveries SET food_ready=1
                 WHERE kitchen_id=$1 AND delivery_date=$2 AND meal_type=$3 AND status='pending' AND COALESCE(food_ready,0)<>1
                 RETURNING customer_id`,
                [kitchenId, req.params.date, req.params.mealType]
            );
            for (const f of fresh) await notifyCustomer(f.customer_id, 'Food is ready \ud83c\udf71', `Your ${MEAL_LABEL[req.params.mealType]||req.params.mealType} is freshly prepared and will be handed to the rider shortly.`, 'ready');
        } else {
            // Fallback: mark all deliveries for this date/meal (single kitchen setup)
            const fresh = await db.all(
                `UPDATE deliveries SET food_ready=1
                 WHERE delivery_date=$1 AND meal_type=$2 AND status='pending' AND COALESCE(food_ready,0)<>1
                 RETURNING customer_id`,
                [req.params.date, req.params.mealType]
            );
            for (const f of fresh) await notifyCustomer(f.customer_id, 'Food is ready \ud83c\udf71', `Your ${MEAL_LABEL[req.params.mealType]||req.params.mealType} is freshly prepared and will be handed to the rider shortly.`, 'ready');
        }
        res.json({ message: `${req.params.mealType} marked ready — delivery executives can now see orders` });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// KM: get delivery executives in their kitchen
app.get('/api/kitchen/delivery-boys', verifyToken, reqKitchen, async (req, res) => {
    try {
        const { kitchen_id } = req.query;
        res.json(await db.all(`SELECT db.*,t.name as territory_name,
            (SELECT COUNT(*)::int FROM customers WHERE delivery_boy_id=db.id AND status='active') as customer_count
            FROM delivery_boys db LEFT JOIN territories t ON db.territory_id=t.id
            WHERE db.kitchen_id=$1 AND db.status='active' ORDER BY db.name`, [kitchen_id]));
    } catch(e) { res.status(500).json({ error: e.message }); }
});


// ==================== SALES MANAGER APIs ====================

// Sales: get all customers with subscription status
app.get('/api/sales/customers', verifyToken, reqSales, async (req, res) => {
    try {
        const { search } = req.query;
        let q = `SELECT c.*,
            t.name as territory_name,
            db.name as delivery_boy_name, db.phone as delivery_boy_phone,
            (SELECT COUNT(*)::int FROM orders WHERE customer_id=c.id) as total_orders,
            (SELECT o.order_status FROM orders o WHERE o.customer_id=c.id ORDER BY o.created_at DESC LIMIT 1) as latest_status,
            (SELECT p.name FROM orders o JOIN subscription_plans p ON o.plan_id=p.id WHERE o.customer_id=c.id ORDER BY o.created_at DESC LIMIT 1) as latest_plan
            FROM customers c
            LEFT JOIN territories t ON c.territory_id=t.id
            LEFT JOIN delivery_boys db ON c.delivery_boy_id=db.id
            WHERE c.status='active'`;
        const params = [];
        if (search) {
            params.push(`%${search}%`);
            q += ` AND (c.name ILIKE $1 OR c.phone ILIKE $1)`;
        }
        q += ' ORDER BY c.created_at DESC';
        res.json(await db.all(q, params));
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// Sales: create customer (phone mandatory)
app.post('/api/sales/customers', verifyToken, reqSales, async (req, res) => {
    try {
        const { name, phone, alternate_phone, email, address, address_2, city, territory_id, diet_preference, delivery_instructions } = req.body;
        if (!name || !phone) return res.status(400).json({ error: 'Name and phone are required' });
        // Check phone not already used
        const existingC = await db.one(`SELECT id FROM customers WHERE phone=$1`, [phone]);
        if (existingC) return res.status(400).json({ error: 'A customer with this phone number already exists' });
        const existingU = await db.one(`SELECT id FROM users WHERE phone=$1`, [phone]);
        if (existingU) return res.status(400).json({ error: 'Phone already registered' });
        // Create user account — phone as username, phone as default password (customer changes later)
        const defaultPwd = bcrypt.hashSync(phone, 10);
        const u = await db.one(`INSERT INTO users (name,phone,email,password,authority) VALUES ($1,$2,$3,$4,'customer') RETURNING id`,
            [name, phone, email||null, defaultPwd]);
        const r = await db.one(`INSERT INTO customers (user_id,name,phone,alternate_phone,email,address,address_2,city,territory_id,diet_preference,delivery_instructions)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
            [u.id,name,phone,alternate_phone||null,email||null,address||null,address_2||null,city||null,territory_id||null,diet_preference||'non_veg',delivery_instructions||null]);
        res.status(201).json({ message: 'Customer created', customerId: r.id, userId: u.id, defaultPassword: phone });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// Sales: edit customer
app.put('/api/sales/customers/:id', verifyToken, reqSales, async (req, res) => {
    try {
        const { name, phone, alternate_phone, email, address, address_2, city,
            google_location_1, google_location_2, territory_id, diet_preference,
            delivery_boy_id, delivery_instructions, height, weight,
            health_conditions, allergy_info, diet_goal } = req.body;
        await db.query(`UPDATE customers SET
            name=COALESCE($1,name), phone=COALESCE($2,phone),
            alternate_phone=$3, email=$4, address=$5, address_2=$6, city=$7,
            google_location_1=$8, google_location_2=$9,
            territory_id=COALESCE($10,territory_id),
            diet_preference=COALESCE($11,diet_preference),
            delivery_boy_id=$12, delivery_instructions=$13,
            height=$14, weight=$15, health_conditions=$16,
            allergy_info=$17, diet_goal=$18
            WHERE id=$19`,
            [name||null,phone||null,alternate_phone||null,email||null,
            address||null,address_2||null,city||null,
            google_location_1||null,google_location_2||null,
            territory_id||null,diet_preference||null,
            delivery_boy_id||null,delivery_instructions||null,
            height||null,weight||null,health_conditions||null,
            allergy_info||null,diet_goal||null,req.params.id]);
        res.json({ message: 'Updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// Admin: edit customer (same fields)
app.put('/api/admin/customers/:id', verifyToken, async (req, res) => {
    try {
        const { name, phone, alternate_phone, email, address, address_2, city,
            territory_id, diet_preference, delivery_boy_id, delivery_instructions,
            height, weight, health_conditions, allergy_info, diet_goal, health_notes,
            google_location_1, google_location_2, lat_1, lng_1, lat_2, lng_2 } = req.body;
        await db.query(`UPDATE customers SET
            name=COALESCE($1,name), phone=COALESCE($2,phone),
            alternate_phone=$3, email=$4, address=$5, address_2=$6, city=$7,
            territory_id=COALESCE($8,territory_id),
            diet_preference=COALESCE($9,diet_preference),
            delivery_boy_id=$10, delivery_instructions=$11,
            height=$12, weight=$13, health_conditions=$14,
            allergy_info=$15, diet_goal=$16, health_notes=$17,
            google_location_1=COALESCE($18,google_location_1),
            lat_1=COALESCE($19::decimal,lat_1),
            lng_1=COALESCE($20::decimal,lng_1),
            google_location_2=COALESCE($21,google_location_2),
            lat_2=COALESCE($22::decimal,lat_2),
            lng_2=COALESCE($23::decimal,lng_2)
            WHERE id=$24`,
            [name||null,phone||null,alternate_phone||null,email||null,
            address||null,address_2||null,city||null,
            territory_id||null,diet_preference||null,
            delivery_boy_id||null,delivery_instructions||null,
            height||null,weight||null,health_conditions||null,
            allergy_info||null,diet_goal||null,health_notes||null,
            google_location_1||null,lat_1||null,lng_1||null,
            google_location_2||null,lat_2||null,lng_2||null,
            req.params.id]);
        await syncCustomerRider(req.params.id);
        res.json({ message: 'Updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// Sales: get plans for sale
app.get('/api/sales/plans', verifyToken, reqSales, async (req, res) => {
    try {
        res.json(await db.all(`SELECT sp.*, pm.name as menu_name FROM subscription_plans sp
            LEFT JOIN plan_menus pm ON sp.plan_menu_id=pm.id
            WHERE sp.status='active' ORDER BY sp.price`));
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// Sales: create order — same shared logic as admin (date-anchored menu, default rider)
app.post('/api/sales/orders', verifyToken, reqSales, async (req, res) => {
    try {
        const { customer_id, plan_id, kitchen_id, start_date, paid_amount, notes, menu_start_slot } = req.body;
        const result = await createOrderWithDeliveries({ customer_id, plan_id, kitchen_id, start_date, paid_amount, notes, menu_start_slot });
        res.status(201).json({ message: 'Order created', orderId: result.orderId, deliveries: result.deliveries });
    } catch(e) { console.error(e); res.status(e.statusCode || 400).json({ error: e.message }); }
});

// Sales: daily delivery status
app.get('/api/sales/daily-status', verifyToken, reqSales, async (req, res) => {
    try {
        const { date } = req.query;
        const targetDate = date || new Date().toISOString().split('T')[0];
        const deliveries = await db.all(`
            SELECT d.id, d.status, d.meal_type, d.is_veg_customer, d.delivery_sequence,
                d.delivery_date,
                c.name as customer_name, c.phone as customer_phone, c.address,
                db.name as delivery_boy_name, db.phone as delivery_boy_phone,
                db.vehicle_type,
                mi.name as meal_item_name,
                k.name as kitchen_name,
                p.name as plan_name
            FROM deliveries d
            LEFT JOIN customers c ON d.customer_id=c.id
            LEFT JOIN delivery_boys db ON d.delivery_boy_id=db.id
            LEFT JOIN meal_items mi ON d.meal_item_id=mi.id
            LEFT JOIN kitchens k ON d.kitchen_id=k.id
            LEFT JOIN orders o ON d.order_id=o.id
            LEFT JOIN subscription_plans p ON o.plan_id=p.id
            WHERE d.delivery_date=$1 AND d.is_sunday_skip=0
            ORDER BY k.name, db.name, d.delivery_sequence
        `, [targetDate]);
        const total = deliveries.length;
        const delivered = deliveries.filter(d=>d.status==='delivered').length;
        const skipped = deliveries.filter(d=>d.status==='skipped').length;
        const pending = deliveries.filter(d=>d.status==='pending').length;
        res.json({ date: targetDate, deliveries, stats: { total, delivered, skipped, pending } });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// Customer: update profile (full fields)
app.put('/api/customer/profile/full', verifyToken, reqCust, async (req, res) => {
    try {
        const { name, phone, alternate_phone, email, address, address_2, city,
            google_location_1, google_location_2, height, weight,
            health_conditions, allergy_info, delivery_instructions, diet_goal, diet_preference } = req.body;
        await db.query(`UPDATE customers SET name=$1,phone=$2,alternate_phone=$3,email=$4,
            address=$5,address_2=$6,city=$7,google_location_1=$8,google_location_2=$9,
            height=$10,weight=$11,health_conditions=$12,allergy_info=$13,
            delivery_instructions=$14,diet_goal=$15,diet_preference=$16
            WHERE user_id=$17`,
            [name,phone,alternate_phone||null,email||null,address||null,address_2||null,
            city||null,google_location_1||null,google_location_2||null,
            height||null,weight||null,health_conditions||null,allergy_info||null,
            delivery_instructions||null,diet_goal||null,diet_preference||'non_veg',req.user.id]);
        // Location is updated via separate /api/customer/location endpoint
        await db.query(`UPDATE users SET name=$1,phone=$2,email=COALESCE($3,email) WHERE id=$4`,
            [name,phone,email||null,req.user.id]);
        res.json({ message: 'Profile updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// Customer: get today's delivery executive
async function todaysExecutive(customerId) {
    const today = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    return db.one(`SELECT db.name, db.phone, db.photo_base64, db.vehicle_type, del.status, del.delivery_sequence,
        del.partner_name, del.partner_phone, del.partner_track_url, del.kitchen_id
        FROM deliveries del LEFT JOIN delivery_boys db ON del.delivery_boy_id=db.id
        WHERE del.customer_id=$1 AND del.delivery_date=$2 AND del.is_sunday_skip=0 AND del.status!='skipped'
          AND (del.delivery_boy_id IS NOT NULL OR del.partner_name IS NOT NULL)
        ORDER BY (del.partner_name IS NOT NULL) DESC, del.id LIMIT 1`, [customerId, today]);
}
app.get('/api/customer/my-delivery-boy', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT * FROM customers WHERE user_id=$1`, [req.user.id]);
        if (!c) return res.status(404).json({ error: 'Not found' });
        const d = await todaysExecutive(c.id);
        if (!d) return res.json(null);
        const k = d.kitchen_id ? await db.one(`SELECT phone FROM kitchens WHERE id=$1`, [d.kitchen_id]) : null;
        res.json({ ...d, kitchen_phone: k?.phone || null });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/customer/support-contacts', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT * FROM customers WHERE user_id=$1`, [req.user.id]);
        if (!c) return res.status(404).json({ error: 'Not found' });
        const rows = await db.all(`SELECT key,value FROM system_settings WHERE key IN ('support_phone','support_whatsapp','support_hours')`).catch(() => []);
        const st = {}; rows.forEach(r => st[r.key] = r.value);
        const k = await db.one(`SELECT k.name,k.phone FROM kitchens k WHERE k.id=(SELECT kitchen_id FROM orders WHERE customer_id=$1 AND kitchen_id IS NOT NULL AND order_status IN ('active','paused') ORDER BY created_at DESC LIMIT 1)`, [c.id]).catch(() => null);
        const ex = await todaysExecutive(c.id).catch(() => null);
        res.json({
            kitchen_name: k?.name || null, kitchen_phone: k?.phone || null,
            delivery_boy_name: ex ? (ex.partner_name ? ex.partner_name + ' (partner)' : ex.name) : null,
            delivery_boy_phone: ex ? (ex.partner_name ? ex.partner_phone : ex.phone) : null,
            support_phone: st.support_phone || null, support_whatsapp: st.support_whatsapp || null, support_hours: st.support_hours || null
        });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/customer/meal-item/:id', verifyToken, reqCust, async (req, res) => {
    try {
        const m = await db.one(`SELECT name as meal_item_name, description, calories, proteins, carbs, fiber, image_base64, ingredients, allergy_info FROM meal_items WHERE id=$1`, [parseInt(req.params.id)]);
        res.json(m || {});
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/customer/change-password', verifyToken, reqCust, async (req, res) => {
    try {
        const { current_password, new_password } = req.body;
        if (!new_password || String(new_password).length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters' });
        const u = await db.one(`SELECT password FROM users WHERE id=$1`, [req.user.id]);
        if (!u || !bcrypt.compareSync(String(current_password || ''), u.password)) return res.status(400).json({ error: 'Current password is wrong' });
        await db.query(`UPDATE users SET password=$1 WHERE id=$2`, [bcrypt.hashSync(String(new_password), 10), req.user.id]);
        res.json({ message: 'Password changed' });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// Fix: delivery executives API — include kitchen filter for admin dropdown
app.get('/api/admin/delivery-boys-by-kitchen', verifyToken, async (req, res) => {
    try {
        const { kitchen_id } = req.query;
        if (!kitchen_id) return res.json([]);
        res.json(await db.all(`SELECT id,name,phone,vehicle_type FROM delivery_boys WHERE kitchen_id=$1 AND status='active' ORDER BY name`, [kitchen_id]));
    } catch(e) { res.status(500).json({ error: e.message }); }
});


// ==================== LOCATION & MAP APIs ====================

// Extract lat/lng from Google Maps URL (follows redirects for short links)
app.get('/api/util/extract-location', async (req, res) => {
    try {
        let url = req.query.url;
        if (!url) return res.status(400).json({ error: 'URL required' });

        // Follow redirects for short URLs (maps.app.goo.gl)
        if (url.includes('goo.gl') || url.includes('maps.app')) {
            try {
                const http = require('http');
                const https = require('https');
                const followRedirect = (u, depth = 0) => new Promise((resolve, reject) => {
                    if (depth > 5) return reject(new Error('Too many redirects'));
                    const mod = u.startsWith('https') ? https : http;
                    const req2 = mod.get(u, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (r) => {
                        if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
                            resolve(followRedirect(r.headers.location, depth + 1));
                        } else {
                            resolve(u);
                        }
                        r.resume();
                    });
                    req2.on('error', reject);
                    req2.setTimeout(5000, () => { req2.destroy(); reject(new Error('Timeout')); });
                });
                url = await followRedirect(url);
            } catch(e) {
                // If redirect fails, try to extract from original URL
            }
        }

        // Extract lat/lng from various Google Maps URL formats
        let lat = null, lng = null;

        // Format: @lat,lng,zoom
        let m = url.match(/@(-?\d+\.?\d*),(-?\d+\.?\d*)/);
        if (m) { lat = parseFloat(m[1]); lng = parseFloat(m[2]); }

        // Format: ?q=lat,lng
        if (!lat) { m = url.match(/[?&]q=(-?\d+\.?\d*),(-?\d+\.?\d*)/); if (m) { lat = parseFloat(m[1]); lng = parseFloat(m[2]); } }

        // Format: ll=lat,lng
        if (!lat) { m = url.match(/ll=(-?\d+\.?\d*),(-?\d+\.?\d*)/); if (m) { lat = parseFloat(m[1]); lng = parseFloat(m[2]); } }

        // Format: place/.../@lat,lng
        if (!lat) { m = url.match(/place\/[^/]+\/@(-?\d+\.?\d*),(-?\d+\.?\d*)/); if (m) { lat = parseFloat(m[1]); lng = parseFloat(m[2]); } }

        if (!lat || !lng) return res.status(400).json({ error: 'Could not extract location from this URL. Try sharing the full Google Maps link.' });

        // Validate coordinates (Kerala roughly: lat 8-13, lng 74-78)
        const formatted = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
        res.json({ lat, lng, formatted, url });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// Resolve lat/lng from any Google Maps link (follows short-link redirects)
async function resolveLocation(url) {
    if (!url) return null;
    url = String(url).trim();
    if (/goo\.gl|maps\.app/.test(url)) {
        try {
            const https = require('https'), http = require('http');
            const follow = (u, depth = 0) => new Promise((resolve, reject) => {
                if (depth > 5) return reject(new Error('redirects'));
                const mod = u.startsWith('https') ? https : http;
                const r2 = mod.get(u, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (r) => {
                    if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) resolve(follow(new URL(r.headers.location, u).toString(), depth + 1));
                    else resolve(u);
                    r.resume();
                });
                r2.on('error', reject);
                r2.setTimeout(6000, () => { r2.destroy(); reject(new Error('timeout')); });
            });
            url = await follow(url);
        } catch (e) { /* fall through with original url */ }
    }
    for (const re of [/@(-?\d+\.\d+),(-?\d+\.\d+)/, /[?&](?:q|ll|query|destination)=(-?\d+\.\d+)(?:,|%2C)(-?\d+\.\d+)/, /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/]) {
        const m = url.match(re);
        if (m) return { lat: parseFloat(m[1]), lng: parseFloat(m[2]) };
    }
    return null;
}

// Map data — all active customers with locations
app.get('/api/admin/map-data', verifyToken, async (req, res) => {
    try {
        const { type, date, kitchen_id, territory_id } = req.query;
        const targetDate = date || new Date().toISOString().split('T')[0];

        if (type === 'deliveries') {
            // Today's deliveries with location
            let q = `SELECT d.id, d.status, d.meal_type, d.is_veg_customer,
                c.name as customer_name, c.phone as customer_phone,
                c.lat_1 as lat, c.lng_1 as lng,
                c.address, c.lat_2, c.lng_2,
                mi.name as meal_item_name,
                db.name as delivery_boy_name, db.phone as db_phone,
                k.name as kitchen_name, t.name as territory_name
                FROM deliveries d
                LEFT JOIN customers c ON d.customer_id=c.id
                LEFT JOIN meal_items mi ON d.meal_item_id=mi.id
                LEFT JOIN delivery_boys db ON d.delivery_boy_id=db.id
                LEFT JOIN kitchens k ON d.kitchen_id=k.id
                LEFT JOIN territories t ON k.territory_id=t.id
                WHERE d.delivery_date=$1 AND d.is_sunday_skip=0
                AND (c.lat_1 IS NOT NULL OR c.lat_2 IS NOT NULL)`;
            const params = [targetDate];
            if (req.scope?.role === 'territory_manager') q += ` AND COALESCE(k.territory_id,c.territory_id)=${parseInt(req.scope.territory_id)}`;
            if (kitchen_id) { params.push(kitchen_id); q += ` AND d.kitchen_id=$${params.length}`; }
            if (territory_id) { params.push(territory_id); q += ` AND k.territory_id=$${params.length}`; }
            const rows = await db.all(q, params);
            res.json({ type: 'deliveries', date: targetDate, points: rows });
        } else {
            // All active customers with locations
            let q = `SELECT c.id, c.name, c.phone, c.address, c.city,
                c.lat_1, c.lng_1, c.lat_2, c.lng_2,
                c.status as customer_status,
                c.diet_preference, c.delivery_boy_id,
                t.name as territory_name, t.id as territory_id,
                k.name as kitchen_name,
                db.name as delivery_boy_name,
                COALESCE(
                  (SELECT o.order_status FROM orders o WHERE o.customer_id=c.id ORDER BY o.created_at DESC LIMIT 1),
                  'no_plan'
                ) as order_status,
                (SELECT p.name FROM orders o JOIN subscription_plans p ON o.plan_id=p.id WHERE o.customer_id=c.id AND o.order_status='active' LIMIT 1) as active_plan
                FROM customers c
                LEFT JOIN territories t ON c.territory_id=t.id
                LEFT JOIN delivery_boys db ON c.delivery_boy_id=db.id
                LEFT JOIN kitchens k ON db.kitchen_id=k.id
                WHERE (c.lat_1 IS NOT NULL OR c.lat_2 IS NOT NULL)`;
            const params = [];
            if (req.scope?.role === 'territory_manager') q += ` AND c.territory_id=${parseInt(req.scope.territory_id)}`;
            if (territory_id) { params.push(territory_id); q += ` AND c.territory_id=$${params.length}`; }
            if (kitchen_id) { params.push(kitchen_id); q += ` AND db.kitchen_id=$${params.length}`; }
            const rows = await db.all(q, params);
            let mq = `SELECT c.id,c.name,c.phone,(c.google_location_1 IS NOT NULL AND c.google_location_1<>'') AS has_link FROM customers c
                WHERE c.lat_1 IS NULL AND c.lat_2 IS NULL AND COALESCE(c.status,'active')<>'inactive'`;
            const mp = [];
            if (req.scope?.role === 'territory_manager') mq += ` AND c.territory_id=${parseInt(req.scope.territory_id)}`;
            if (territory_id) { mp.push(territory_id); mq += ` AND c.territory_id=$${mp.length}`; }
            const missing = await db.all(mq + ' ORDER BY c.name LIMIT 200', mp).catch(() => []);
            res.json({ type: 'customers', points: rows, missing });
        }
    } catch(e) { console.error(e); res.status(500).json({ error: e.message }); }
});

// Kitchens filtered by territory
app.get('/api/kitchens-by-territory', verifyToken, async (req, res) => {
    try {
        const { territory_id } = req.query;
        if (!territory_id) return res.json([]);
        res.json(await db.all(`SELECT id,name,address FROM kitchens WHERE territory_id=$1 AND status='active' ORDER BY name`, [territory_id]));
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// Update customer location
app.put('/api/admin/customers/:id/location', verifyToken, async (req, res) => {
    try {
        const { lat_1, lng_1, lat_2, lng_2, google_location_1, google_location_2 } = req.body;
        await db.query(`UPDATE customers SET lat_1=$1,lng_1=$2,lat_2=$3,lng_2=$4,google_location_1=COALESCE($5,google_location_1),google_location_2=COALESCE($6,google_location_2) WHERE id=$7`,
            [lat_1||null, lng_1||null, lat_2||null, lng_2||null, google_location_1||null, google_location_2||null, req.params.id]);
        res.json({ message: 'Location updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// Update customer profile location (customer self-update)
app.put('/api/customer/location', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT id FROM customers WHERE user_id=$1`, [req.user.id]);
        if (!c) return res.status(404).json({ error: 'Not found' });
        const { lat_1, lng_1, lat_2, lng_2, google_location_1, google_location_2 } = req.body;
        await db.query(`UPDATE customers SET lat_1=$1,lng_1=$2,lat_2=$3,lng_2=$4,google_location_1=COALESCE($5,google_location_1),google_location_2=COALESCE($6,google_location_2) WHERE id=$7`,
            [lat_1||null, lng_1||null, lat_2||null, lng_2||null, google_location_1||null, google_location_2||null, c.id]);
        res.json({ message: 'Location saved' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});


// ==================== EDIT (PUT) ENDPOINTS ====================

app.put('/api/admin/categories/:id', verifyToken, async (req, res) => {
    try {
        const { name, description } = req.body;
        if (!name) return res.status(400).json({ error: 'Name required' });
        await db.query(`UPDATE meal_categories SET name=$1,description=$2 WHERE id=$3`, [name, description||'', req.params.id]);
        res.json({ message: 'Updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

app.put('/api/admin/meal-items/:id', verifyToken, async (req, res) => {
    try {
        const { name,category_id,veg_tag,non_veg_tag,eggetarian_tag,vegan_tag,mrp,calories,ingredients,allergy_info,proteins,carbs,fiber,sugar,vitamins,image_base64,status } = req.body;
        await db.query(`UPDATE meal_items SET name=COALESCE($1,name),category_id=COALESCE($2,category_id),veg_tag=COALESCE($3,veg_tag),non_veg_tag=COALESCE($4,non_veg_tag),eggetarian_tag=COALESCE($5,eggetarian_tag),mrp=COALESCE($6,mrp),calories=COALESCE($7,calories),ingredients=COALESCE($8,ingredients),allergy_info=COALESCE($9,allergy_info),proteins=COALESCE($10,proteins),carbs=COALESCE($11,carbs),fiber=COALESCE($12,fiber),image_base64=COALESCE($13,image_base64),status=COALESCE($14,status) WHERE id=$15`,
            [name||null,category_id||null,veg_tag??null,non_veg_tag??null,eggetarian_tag??null,mrp||null,calories||null,ingredients||null,allergy_info||null,proteins||null,carbs||null,fiber||null,image_base64||null,status||null,req.params.id]);
        res.json({ message: 'Updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

app.put('/api/admin/territories/:id', verifyToken, async (req, res) => {
    try {
        const { name, description, state_id } = req.body;
        await db.query(`UPDATE territories SET name=COALESCE($1,name),description=COALESCE($2,description),state_id=COALESCE($3,state_id) WHERE id=$4`, [name||null, description||null, state_id ? parseInt(state_id) : null, req.params.id]);
        res.json({ message: 'Updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

app.put('/api/admin/kitchens/:id', verifyToken, async (req, res) => {
    try {
        const { name, address, capacity, status, territory_id } = req.body;
        await db.query(`UPDATE kitchens SET name=COALESCE($1,name),address=COALESCE($2,address),capacity=COALESCE($3,capacity),status=COALESCE($4,status),territory_id=COALESCE($5,territory_id) WHERE id=$6`,
            [name||null, address||null, capacity||null, status||null, territory_id ? parseInt(territory_id) : null, req.params.id]);
        if ('phone' in req.body) await db.query(`UPDATE kitchens SET phone=$1 WHERE id=$2`, [String(req.body.phone || '').trim() || null, req.params.id]);
        if (territory_id) await db.query(`UPDATE delivery_boys SET territory_id=$1 WHERE kitchen_id=$2`, [parseInt(territory_id), req.params.id]);
        res.json({ message: 'Updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/admin/kitchens/:id', verifyToken, async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        const b = await db.one(`SELECT COUNT(*)::int n FROM delivery_boys WHERE kitchen_id=$1 AND status='active'`, [id]);
        if (b.n > 0) return res.status(400).json({ error: `Reassign or remove its ${b.n} delivery executive${b.n>1?'s':''} first` });
        const u = await db.one(`SELECT COUNT(*)::int n FROM users WHERE kitchen_id=$1 AND status<>'inactive'`, [id]).catch(() => ({ n: 0 }));
        if (u.n > 0) return res.status(400).json({ error: `${u.n} kitchen user(s) are assigned to it - unassign them first` });
        const p = await db.one(`SELECT COUNT(*)::int n FROM deliveries WHERE kitchen_id=$1 AND status='pending'`, [id]);
        if (p.n > 0) return res.status(400).json({ error: `${p.n} pending deliveries still use this kitchen` });
        try { await db.query(`DELETE FROM delivery_boys WHERE kitchen_id=$1`, [id]); await db.query(`DELETE FROM kitchens WHERE id=$1`, [id]); res.json({ message: 'Deleted' }); }
        catch (e) { if (e.code === '23503') { await db.query(`UPDATE kitchens SET status='inactive' WHERE id=$1`, [id]); return res.json({ message: 'Removed (history kept)' }); } throw e; }
    } catch(e) { res.status(400).json({ error: e.message }); }
});

app.put('/api/admin/subscription-plans/:id', verifyToken, async (req, res) => {
    try {
        const b = req.body;
        const has = k => Object.prototype.hasOwnProperty.call(b, k);
        const toId = v => (v === '' || v === null || v === undefined) ? null : parseInt(v);
        await db.query(`UPDATE subscription_plans SET name=COALESCE($1,name),price=COALESCE($2,price),num_deliveries=COALESCE($3,num_deliveries),status=COALESCE($4,status),diet_type=COALESCE($5,diet_type),meal_types=COALESCE($6,meal_types) WHERE id=$7`,
            [b.name||null, b.price||null, b.num_deliveries||null, b.status||null, b.diet_type||null, b.meal_types||null, req.params.id]);
        for (const k of ['plan_menu_id','breakfast_menu_id','dinner_menu_id']) {
            if (has(k)) await db.query(`UPDATE subscription_plans SET ${k}=$1 WHERE id=$2`, [toId(b[k]), req.params.id]);
        }
        res.json({ message: 'Updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// Customer signup — create user + customer from customer portal
app.post('/api/auth/customer-signup', async (req, res) => {
    try {
        const { name, phone, password, diet_preference, email } = req.body;
        if (!name || !phone || !password) return res.status(400).json({ error: 'Name, phone and password required' });
        if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
        const existU = await db.one(`SELECT id FROM users WHERE phone=$1`, [phone]);
        if (existU) return res.status(400).json({ error: 'Phone number already registered. Please login.' });
        const h = bcrypt.hashSync(password, 10);
        const u = await db.one(`INSERT INTO users (name,phone,email,password,authority) VALUES ($1,$2,$3,$4,'customer') RETURNING id`,
            [name, phone, email||null, h]);
        await db.query(`INSERT INTO customers (user_id,name,phone,email,diet_preference) VALUES ($1,$2,$3,$4,$5)`,
            [u.id, name, phone, email||null, diet_preference||'non_veg']);
        const token = require('jsonwebtoken').sign({ id:u.id, email:phone, authority:'customer', name }, process.env.JWT_SECRET || 'salad_caffe_secret_key_2026', { expiresIn:'7d' });
        res.status(201).json({ message:'Account created', token, redirectTo:'/customer' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});


// ==================== ADMIN CUSTOMER DETAIL ====================

// Get single customer full profile + subscription status + calendar
app.get('/api/admin/customers/:id/detail', verifyToken, async (req, res) => {
    try {
        const c = await db.one(`
            SELECT c.*,
                t.name as territory_name,
                db.name as delivery_boy_name, db.phone as db_phone, db.vehicle_type,
                (SELECT COUNT(*)::int FROM orders WHERE customer_id=c.id) as total_orders
            FROM customers c
            LEFT JOIN territories t ON c.territory_id=t.id
            LEFT JOIN delivery_boys db ON c.delivery_boy_id=db.id
            WHERE c.id=$1`, [req.params.id]);
        if (!c) return res.status(404).json({ error: 'Customer not found' });

        // Active subscription with delivery counts
        const orders = await db.all(`
            SELECT o.*,
                p.name as plan_name, p.diet_type, p.meal_types, p.num_deliveries,
                (SELECT COUNT(*)::int FROM deliveries WHERE order_id=o.id AND status='delivered') as delivered_count,
                (SELECT COUNT(*)::int FROM deliveries WHERE order_id=o.id AND status='pending' AND is_sunday_skip=0) as pending_count,
                (SELECT COUNT(*)::int FROM deliveries WHERE order_id=o.id AND status='skipped' AND is_sunday_skip=0) as skipped_count
            FROM orders o
            LEFT JOIN subscription_plans p ON o.plan_id=p.id
            WHERE o.customer_id=$1 ORDER BY o.created_at DESC`, [req.params.id]);

        // Calendar for current month
        const month = new Date().toISOString().slice(0, 7);
        const calendar = await db.all(`
            SELECT d.*,
                mi.name as meal_item_name, mi.calories, mi.veg_tag, mi.non_veg_tag,
                mi.image_base64, mi.proteins, mi.carbs, mi.ingredients, mi.allergy_info,
                mc.name as category_name,
                db2.name as delivery_boy_name, db2.phone as db_phone
            FROM deliveries d
            LEFT JOIN meal_items mi ON d.meal_item_id=mi.id
            LEFT JOIN meal_categories mc ON mi.category_id=mc.id
            LEFT JOIN delivery_boys db2 ON d.delivery_boy_id=db2.id
            WHERE d.customer_id=$1 AND d.is_sunday_skip=0
              AND d.delivery_date >= ($2||'-01')::date
              AND d.delivery_date <= (($2||'-01')::date + interval '1 month' - interval '1 day')
            ORDER BY d.delivery_date ASC`, [req.params.id, month]);

        res.json({ customer: c, orders, calendar, month });
    } catch(e) { console.error(e); res.status(500).json({ error: e.message }); }
});

// Admin: skip a delivery on behalf of customer
app.post('/api/admin/deliveries/:id/skip', verifyToken, async (req, res) => {
    try {
        const { reason } = req.body;
        const d = await db.one(`SELECT * FROM deliveries WHERE id=$1`, [req.params.id]);
        if (!d) return res.status(404).json({ error: 'Delivery not found' });
        if (d.status !== 'pending') return res.status(400).json({ error: 'Already ' + d.status });
        await db.query(`UPDATE deliveries SET status='skipped',skipped_reason=$1 WHERE id=$2`,
            [reason||'Admin skip', d.id]);
        await db.query(`INSERT INTO meal_skip_log (delivery_id,customer_id,reason) VALUES ($1,$2,$3)`,
            [d.id, d.customer_id, reason||'Admin skip']);
        // Extend subscription end date
        const order = await db.one(`SELECT * FROM orders WHERE id=$1`, [d.order_id]);
        if (order) {
            const ne = nextWorkDay(toDS(order.end_date));
            await db.query(`UPDATE orders SET end_date=$1,extended_days=extended_days+1 WHERE id=$2`, [ne, order.id]);
            await db.query(
    `INSERT INTO deliveries (order_id,customer_id,kitchen_id,delivery_date,meal_type,
     slot_number,meal_item_id,is_veg_customer,status,is_sunday_skip,delivery_boy_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',0,$9)`,
    [d.order_id, d.customer_id, d.kitchen_id, ne, d.meal_type,
     d.slot_number, d.meal_item_id, d.is_veg_customer, d.delivery_boy_id||null]
);
        }
        res.json({ message: 'Delivery skipped, subscription extended 1 day' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// ---- Mass cancel (holiday / emergency): all pending deliveries on a date, optional scope ----
async function massCancelSelect(req) {
    const { date, meal_types, territory_id, kitchen_id } = req.body;
    if (!date) throw new Error('Date required');
    const params = [date]; let where = `d.delivery_date=$1 AND d.status='pending' AND d.is_sunday_skip=0`;
    const tp = req.scope?.role === 'territory_manager' ? req.scope.territory_id : territory_id;
    if (tp) { params.push(parseInt(tp)); where += ` AND COALESCE(k.territory_id,c.territory_id)=$${params.length}`; }
    if (kitchen_id) { params.push(parseInt(kitchen_id)); where += ` AND d.kitchen_id=$${params.length}`; }
    if (Array.isArray(meal_types) && meal_types.length) { params.push(meal_types); where += ` AND d.meal_type=ANY($${params.length})`; }
    return db.all(`SELECT d.* FROM deliveries d LEFT JOIN kitchens k ON d.kitchen_id=k.id LEFT JOIN customers c ON d.customer_id=c.id WHERE ${where}`, params);
}
app.post('/api/admin/mass-cancel/preview', verifyToken, async (req, res) => {
    try {
        const rows = await massCancelSelect(req);
        const by = {}; rows.forEach(r => by[r.meal_type] = (by[r.meal_type] || 0) + 1);
        res.json({ total: rows.length, customers: new Set(rows.map(r => r.customer_id)).size, by_meal: by });
    } catch(e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/admin/mass-cancel', verifyToken, async (req, res) => {
    try {
        const { date, reason, extend, notify } = req.body;
        if (!reason || !String(reason).trim()) return res.status(400).json({ error: 'Reason required' });
        const rows = await massCancelSelect(req);
        if (!rows.length) return res.json({ message: 'No pending deliveries matched', cancelled: 0 });
        const why = String(reason).trim();
        const orders = {};
        for (const d of rows) {
            await db.query(`UPDATE deliveries SET status='skipped',skipped_reason=$1 WHERE id=$2 AND status='pending'`, ['Cancelled: ' + why, d.id]);
            await db.query(`INSERT INTO meal_skip_log (delivery_id,customer_id,reason) VALUES ($1,$2,$3)`, [d.id, d.customer_id, 'Cancelled: ' + why]).catch(() => {});
            (orders[d.order_id] = orders[d.order_id] || []).push(d);
        }
        let extended = 0;
        if (extend !== false) {
            for (const oid of Object.keys(orders)) {
                const order = await db.one(`SELECT * FROM orders WHERE id=$1`, [oid]);
                if (!order || ['cancelled','completed'].includes(order.order_status)) continue;
                const ne = nextWorkDay(toDS(order.end_date));
                await db.query(`UPDATE orders SET end_date=$1,extended_days=COALESCE(extended_days,0)+1 WHERE id=$2`, [ne, order.id]);
                for (const d of orders[oid]) {
                    const x = await resolveForOrder(order, d.meal_type, ne).catch(() => ({ slot_number: d.slot_number, meal_item_id: d.meal_item_id }));
                    await db.query(`INSERT INTO deliveries (order_id,customer_id,kitchen_id,delivery_date,meal_type,slot_number,meal_item_id,is_veg_customer,status,is_sunday_skip,delivery_boy_id)
                        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',0,$9)`,
                        [d.order_id, d.customer_id, d.kitchen_id, ne, d.meal_type, x.slot_number, x.meal_item_id, d.is_veg_customer, d.delivery_boy_id || null]);
                    extended++;
                }
            }
        }
        if (notify !== false) {
            const seen = new Set();
            for (const d of rows) {
                if (seen.has(d.customer_id)) continue; seen.add(d.customer_id);
                await notifyCustomer(d.customer_id, 'Delivery cancelled', `Deliveries on ${date} are cancelled: ${why}.` + (extend !== false ? ' Your plan has been extended so you do not lose any meal.' : ''), 'cancelled');
            }
        }
        res.json({ message: `Cancelled ${rows.length} deliveries for ${new Set(rows.map(r => r.customer_id)).size} customers` + (extend !== false ? ` - plans extended by 1 working day` : ''), cancelled: rows.length, extended });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// Admin: pause subscription on behalf of customer
app.post('/api/admin/orders/:id/pause', verifyToken, async (req, res) => {
    try {
        const { pause_start, pause_end, reason } = req.body;
        if (!pause_start || !pause_end) return res.status(400).json({ error: 'Dates required' });
        const order = await db.one(`SELECT * FROM orders WHERE id=$1`, [req.params.id]);
        if (!order) return res.status(404).json({ error: 'Order not found' });
        if (order.order_status !== 'active') return res.status(400).json({ error: 'Order not active' });
        // Count working days being paused
        let ext = 0;
        const cur = new Date(pause_start + 'T12:00:00Z');
        const ed = new Date(pause_end + 'T12:00:00Z');
        while (cur <= ed) { if (cur.getUTCDay() !== 0) ext++; cur.setUTCDate(cur.getUTCDate() + 1); }
        // Mark deliveries as skipped
        await db.query(`UPDATE deliveries SET status='skipped',skipped_reason=$1 WHERE order_id=$2 AND delivery_date>=$3 AND delivery_date<=$4 AND status='pending' AND is_sunday_skip=0`,
            [reason||'Paused by admin', order.id, pause_start, pause_end]);
        // Extend end date
        let ne = new Date(toDS(order.end_date) + 'T12:00:00Z');
        let added = 0;
        while (added < ext) { ne.setUTCDate(ne.getUTCDate() + 1); if (ne.getUTCDay() !== 0) added++; }
        await db.query(`UPDATE orders SET order_status='paused',pause_start=$1,pause_end=$2,end_date=$3 WHERE id=$4`,
            [pause_start, pause_end, ne.toISOString().split('T')[0], order.id]);
        res.json({ message: `Paused ${ext} working days. End date extended.` });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// Admin: update customer location
app.put('/api/admin/customers/:id/location', verifyToken, async (req, res) => {
    try {
        const { lat_1, lng_1, lat_2, lng_2, google_location_1, google_location_2 } = req.body;
        await db.query(`UPDATE customers SET lat_1=$1,lng_1=$2,lat_2=$3,lng_2=$4,
            google_location_1=COALESCE($5,google_location_1),
            google_location_2=COALESCE($6,google_location_2) WHERE id=$7`,
            [lat_1||null,lng_1||null,lat_2||null,lng_2||null,
            google_location_1||null,google_location_2||null,req.params.id]);
        res.json({ message: 'Location updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// Enhanced customers list with subscription status
app.get('/api/admin/customers/status', verifyToken, async (req, res) => {
    try {
        const rows = await db.all(`
            SELECT c.*,
                t.name as territory_name,
                db.name as delivery_boy_name, db.phone as db_phone,
                o.id as order_id, o.order_status, o.end_date,
                o.pause_start, o.pause_end,
                p.name as plan_name,
                COUNT(d.id) FILTER (WHERE d.status='pending' AND d.is_sunday_skip=0)::int as pending_count,
                COUNT(d.id) FILTER (WHERE d.status='delivered')::int as delivered_count,
                COUNT(d.id) FILTER (WHERE d.status='skipped' AND d.is_sunday_skip=0)::int as skipped_count
            FROM customers c
            LEFT JOIN territories t ON c.territory_id=t.id
            LEFT JOIN delivery_boys db ON c.delivery_boy_id=db.id
            LEFT JOIN LATERAL (
                SELECT * FROM orders WHERE customer_id=c.id ORDER BY created_at DESC LIMIT 1
            ) o ON true
            LEFT JOIN subscription_plans p ON o.plan_id=p.id
            LEFT JOIN deliveries d ON d.order_id=o.id
            WHERE ($1::text = 'all' OR c.status=$1) ${req.scope?.role === 'territory_manager' ? 'AND c.territory_id=' + parseInt(req.scope.territory_id) : ''}
            GROUP BY c.id,t.name,db.name,db.phone,o.id,o.order_status,o.end_date,o.pause_start,o.pause_end,p.name
            ORDER BY c.name ASC`, [req.query.status || 'active']);
        res.json(rows);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/health', (req, res) => res.json({ status: 'ok', ts: new Date().toISOString(), maps: !!process.env.GOOGLE_MAPS_KEY }));

// ==================== STATIC FILES ====================
app.use(express.static(path.join(__dirname, 'public')));

app.get('/customer-detail', (req, res) => {
    const f = path.join(__dirname, 'public', 'customer_detail.html');
    if (fs.existsSync(f)) return res.sendFile(f);
    res.status(404).send('Not found');
});
app.get('/customer', (req, res) => {
    const f = path.join(__dirname, 'public', 'customer.html');
    if (fs.existsSync(f)) return res.sendFile(f);
    res.status(404).send('Not found');
});
app.get('/kitchen', (req, res) => {
    const f = path.join(__dirname, 'public', 'kitchen.html');
    if (fs.existsSync(f)) return res.sendFile(f);
    res.status(404).send('Kitchen portal not found');
});
app.get('/sales', (req, res) => {
    const f = path.join(__dirname, 'public', 'sales.html');
    if (fs.existsSync(f)) return res.sendFile(f);
    res.status(404).send('Sales portal not found');
});
app.get('/delivery', (req, res) => {
    const f = path.join(__dirname, 'public', 'delivery.html');
    if (fs.existsSync(f)) return res.sendFile(f);
    res.status(404).send('Delivery portal not found');
});
app.get('/', (req, res) => {
    const f = path.join(__dirname, 'public', 'index.html');
    if (fs.existsSync(f)) return res.sendFile(f);
    res.send('<h1>Salad Caffe</h1>');
});
app.use((req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    const f = path.join(__dirname, 'public', 'index.html');
    if (fs.existsSync(f)) return res.sendFile(f);
    next();
});


// ==================== CHANGE A DAY'S DISH / THIRD-PARTY DELIVERY ====================
async function changeItemSelect(req) {
    const rows = await massCancelSelect(req);
    const from = req.body.from_item_id ? parseInt(req.body.from_item_id) : null;
    return from ? rows.filter(r => r.meal_item_id === from) : rows;
}
const changeItemPreviewH = async (req, res) => {
    try {
        const rows = await massCancelSelect(req);
        const by = {}; rows.forEach(r => { const k = r.meal_item_id || 0; by[k] = (by[k] || 0) + 1; });
        const ids = Object.keys(by).map(Number).filter(Boolean);
        const names = ids.length ? await db.all(`SELECT id,name FROM meal_items WHERE id=ANY($1)`, [ids]) : [];
        const items = Object.keys(by).map(k => ({ id: +k || null, name: names.find(n => n.id === +k)?.name || 'No dish set', count: by[k] }));
        const sel = await changeItemSelect(req);
        res.json({ total: sel.length, customers: new Set(sel.map(r => r.customer_id)).size, items });
    } catch(e) { res.status(400).json({ error: e.message }); }
};
app.post('/api/admin/deliveries/change-item/preview', verifyToken, changeItemPreviewH);
const changeItemH = async (req, res) => {
    try {
        const { to_item_id, notify, date } = req.body;
        if (!to_item_id) return res.status(400).json({ error: 'Pick the new dish' });
        const item = await db.one(`SELECT id,name FROM meal_items WHERE id=$1`, [parseInt(to_item_id)]);
        if (!item) return res.status(400).json({ error: 'Dish not found' });
        const rows = await changeItemSelect(req);
        if (!rows.length) return res.json({ message: 'No pending deliveries matched', changed: 0 });
        for (const d of rows) await db.query(`UPDATE deliveries SET meal_item_id=$1,item_override=TRUE WHERE id=$2 AND status='pending'`, [item.id, d.id]);
        if (notify !== false) {
            const seen = new Set();
            for (const d of rows) {
                const key = d.customer_id + '|' + d.meal_type; if (seen.has(key)) continue; seen.add(key);
                await notifyCustomer(d.customer_id, 'Menu update', `Your ${MEAL_LABEL[d.meal_type] || 'meal'} on ${date} is now ${item.name}.`, 'info');
            }
        }
        res.json({ message: `Changed ${rows.length} deliveries to ${item.name}`, changed: rows.length });
    } catch(e) { res.status(400).json({ error: e.message }); }
};
app.post('/api/admin/deliveries/change-item', verifyToken, changeItemH);
const thirdPartyH = async (req, res) => {
    try {
        const { partner_name, partner_phone, track_url, cost, notify, clear } = req.body;
        let date = req.body.date;
        let rows;
        if (Array.isArray(req.body.delivery_ids) && req.body.delivery_ids.length) {
            const ids = req.body.delivery_ids.map(x => parseInt(x)).filter(Boolean);
            const tp = req.scope?.role === 'territory_manager' ? req.scope.territory_id : null;
            rows = await db.all(`SELECT d.id,d.customer_id,d.meal_type,to_char(d.delivery_date,'DD Mon') AS dlabel FROM deliveries d LEFT JOIN kitchens k ON d.kitchen_id=k.id LEFT JOIN customers c ON d.customer_id=c.id
                WHERE d.id=ANY($1) AND d.status='pending' AND ($2::int IS NULL OR COALESCE(k.territory_id,c.territory_id)=$2) AND ($3::int IS NULL OR d.kitchen_id=$3)`, [ids, tp, req.kitchenLock || null]);
            if (rows.length) date = rows[0].dlabel;
        } else rows = await massCancelSelect(req);
        if (!rows.length) return res.json({ message: 'No pending deliveries matched', changed: 0 });
        if (clear) {
            await db.query(`UPDATE deliveries SET partner_name=NULL,partner_phone=NULL,partner_track_url=NULL,partner_cost=NULL WHERE id=ANY($1)`, [rows.map(r => r.id)]);
            return res.json({ message: `Third-party removed from ${rows.length} deliveries`, changed: rows.length });
        }
        if (!partner_name || !String(partner_name).trim()) return res.status(400).json({ error: 'Partner name required' });
        const each = cost ? Math.round(parseFloat(cost) / rows.length * 100) / 100 : null;
        await db.query(`UPDATE deliveries SET partner_name=$1,partner_phone=$2,partner_track_url=$3,partner_cost=$4,delivery_boy_id=NULL WHERE id=ANY($5)`,
            [String(partner_name).trim(), partner_phone || null, track_url || null, each, rows.map(r => r.id)]);
        if (notify !== false) {
            const seen = new Set();
            for (const d of rows) {
                const key = d.customer_id + '|' + d.meal_type; if (seen.has(key)) continue; seen.add(key);
                await notifyCustomer(d.customer_id, 'Delivery partner', `Your ${MEAL_LABEL[d.meal_type] || 'meal'} on ${date} will be delivered by ${String(partner_name).trim()}` + (partner_phone ? ` (${partner_phone})` : '') + '.', 'info');
            }
        }
        res.json({ message: `${rows.length} deliveries assigned to ${String(partner_name).trim()}`, changed: rows.length });
    } catch(e) { res.status(400).json({ error: e.message }); }
};
app.post('/api/admin/deliveries/third-party', verifyToken, thirdPartyH);

// Kitchen portal: same tools, locked to the kitchen's own deliveries
const kitchenLocked = (h) => (req, res) => {
    const own = ['kitchen_manager', 'kitchen_staff'].includes(req.scope?.role) ? req.scope.kitchen_id : null;
    const kid = own || parseInt(req.body.kitchen_id) || null;
    if (!kid) return res.status(400).json({ error: 'Select a kitchen first' });
    req.body.kitchen_id = kid; req.body.territory_id = null; req.kitchenLock = kid;
    return h(req, res);
};
app.post('/api/kitchen/day/change-item/preview', verifyToken, reqKitchen, kitchenLocked(changeItemPreviewH));
app.post('/api/kitchen/day/change-item', verifyToken, reqKitchen, kitchenLocked(changeItemH));
app.post('/api/kitchen/day/third-party', verifyToken, reqKitchen, kitchenLocked(thirdPartyH));
app.get('/api/kitchen/day/dishes', verifyToken, reqKitchen, async (req, res) => {
    try { res.json(await db.all(`SELECT id,name FROM meal_items WHERE COALESCE(status,'active')<>'inactive' ORDER BY name`)); }
    catch(e) { res.status(500).json({ error: e.message }); }
});

// ==================== SYSTEM SETTINGS ====================
app.get('/api/admin/settings', verifyToken, async (req, res) => {
    try {
        await db.query(`CREATE TABLE IF NOT EXISTS system_settings (
            key TEXT PRIMARY KEY, value TEXT, updated_at TIMESTAMPTZ DEFAULT NOW()
        )`);
        const rows = await db.all(`SELECT key, value FROM system_settings`);
        const s = {};
        rows.forEach(r => s[r.key] = r.value);
        res.json({
            breakfast_time: s.breakfast_time || '07:00',
            lunch_time: s.lunch_time || '12:00',
            dinner_time: s.dinner_time || '19:00',
            breakfast_deadline: s.breakfast_deadline || '07:00',
            lunch_deadline: s.lunch_deadline || '10:00',
            dinner_deadline: s.dinner_deadline || '15:00',
            breakfast_show: s.breakfast_show || '05:00',
            veg_weekdays: s.veg_weekdays || '1,3,5',
            lunch_show: s.lunch_show || '07:00',
            dinner_show: s.dinner_show || '13:00',
            terms_and_conditions: s.terms_and_conditions || '',
            terms_version: parseInt(s.terms_version || '0'),
            support_phone: s.support_phone || '', support_whatsapp: s.support_whatsapp || '', support_hours: s.support_hours || '',
        });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/settings', verifyToken, async (req, res) => {
    try {
        await db.query(`CREATE TABLE IF NOT EXISTS system_settings (
            key TEXT PRIMARY KEY, value TEXT, updated_at TIMESTAMPTZ DEFAULT NOW()
        )`);
        const fields = ['breakfast_time','lunch_time','dinner_time','breakfast_deadline','lunch_deadline','dinner_deadline','breakfast_show','lunch_show','dinner_show','veg_weekdays','support_phone','support_whatsapp','support_hours'];
        for (const key of fields) {
            if (req.body[key] !== undefined) {
                await db.query(`INSERT INTO system_settings (key, value) VALUES ($1, $2)
                    ON CONFLICT (key) DO UPDATE SET value=$2, updated_at=NOW()`, [key, req.body[key]]);
            }
        }
        if (req.body.terms_and_conditions !== undefined) {
            if (!['super_admin','admin'].includes(req.user.authority)) return res.status(403).json({ error: 'Not authorized' });
            const cur = await db.one(`SELECT value FROM system_settings WHERE key='terms_and_conditions'`);
            if ((cur?.value || '') !== req.body.terms_and_conditions) {
                await db.query(`INSERT INTO system_settings (key,value) VALUES ('terms_and_conditions',$1) ON CONFLICT (key) DO UPDATE SET value=$1, updated_at=NOW()`, [req.body.terms_and_conditions]);
                await db.query(`INSERT INTO system_settings (key,value) VALUES ('terms_version','1') ON CONFLICT (key) DO UPDATE SET value=(COALESCE(NULLIF(system_settings.value,''),'0')::int+1)::text, updated_at=NOW()`);
            }
        }
        res.json({ message: 'Settings saved' });
    } catch(e) { res.status(500).json({ error: e.message }); }
});


// ==================== RESYNC SCHEDULES (existing customers) ====================
app.post('/api/admin/resync-schedules', verifyToken, async (req, res) => {
    try {
        if (!['super_admin','admin'].includes(req.user.authority)) return res.status(403).json({ error: 'Not authorized' });
        const vw = await getVegWeekdays();
        const rows = await db.all(`SELECT d.id, d.delivery_date, d.meal_type, o.plan_id, c.diet_preference
            FROM deliveries d JOIN orders o ON d.order_id=o.id JOIN customers c ON d.customer_id=c.id
            WHERE d.status='pending' AND o.order_status IN ('active','paused') AND d.delivery_date>=CURRENT_DATE
              AND COALESCE(d.item_override,false)=false`);
        const plans = {}; let n = 0;
        for (const r of rows) {
            if (!plans[r.plan_id]) plans[r.plan_id] = await db.one(`SELECT * FROM subscription_plans WHERE id=$1`, [r.plan_id]);
            const x = await resolveMenuForDelivery(plans[r.plan_id], r.meal_type, toDS(r.delivery_date), r.diet_preference, vw);
            await db.query(`UPDATE deliveries SET slot_number=$1, meal_item_id=$2 WHERE id=$3`, [x.slot_number, x.meal_item_id, r.id]);
            n++;
        }
        const miss = await db.all(`SELECT sp.id, sp.name, sp.plan_menu_id, sp.breakfast_menu_id, sp.dinner_menu_id, COUNT(*)::int n
            FROM deliveries d JOIN orders o ON d.order_id=o.id JOIN subscription_plans sp ON o.plan_id=sp.id
            WHERE d.status='pending' AND d.meal_item_id IS NULL AND d.delivery_date>=CURRENT_DATE AND d.is_sunday_skip=0
            GROUP BY sp.id ORDER BY n DESC`);
        let warn = '';
        if (miss.length) warn = ' | STILL NO MENU ITEM: ' + miss.map(m => `${m.name} (${m.n}) - ` + (!m.plan_menu_id && !m.breakfast_menu_id && !m.dinner_menu_id ? 'no Plan Menu attached to this plan' : 'Plan Menu has empty slots for these dates')).join('; ');
        res.json({ message: `Re-synced ${n} upcoming deliveries` + warn });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// ==================== TERMS & CONDITIONS (customer) ====================
app.get('/api/terms', async (req, res) => {
    try {
        const rows = await db.all(`SELECT key,value FROM system_settings WHERE key IN ('terms_and_conditions','terms_version')`).catch(()=>[]);
        const s = {}; rows.forEach(r => s[r.key] = r.value);
        res.json({ terms: s.terms_and_conditions || '', version: parseInt(s.terms_version || '0') });
    } catch(e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/customer/onboarding', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT terms_accepted_version FROM customers WHERE user_id=$1`, [req.user.id]);
        const u = await db.one(`SELECT password, phone FROM users WHERE id=$1`, [req.user.id]);
        const rows = await db.all(`SELECT key,value FROM system_settings WHERE key IN ('terms_and_conditions','terms_version')`).catch(()=>[]);
        const s = {}; rows.forEach(r => s[r.key] = r.value);
        const version = parseInt(s.terms_version || '0');
        res.json({
            terms: s.terms_and_conditions || '', version,
            needs_terms: !!(s.terms_and_conditions) && (c?.terms_accepted_version || 0) < version,
            needs_password: !!u && bcrypt.compareSync(String(u.phone || ''), u.password)
        });
    } catch(e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/customer/notifications', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT id FROM customers WHERE user_id=$1`, [req.user.id]);
        if (!c) return res.json({ unread: 0, items: [] });
        const items = await db.all(`SELECT id,title,body,type,created_at,read_at FROM notifications WHERE customer_id=$1 ORDER BY id DESC LIMIT 40`, [c.id]);
        const u = await db.one(`SELECT COUNT(*)::int n FROM notifications WHERE customer_id=$1 AND read_at IS NULL`, [c.id]);
        res.json({ unread: u.n, items });
    } catch(e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/customer/notifications/read', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT id FROM customers WHERE user_id=$1`, [req.user.id]);
        if (c) await db.query(`UPDATE notifications SET read_at=NOW() WHERE customer_id=$1 AND read_at IS NULL`, [c.id]);
        res.json({ ok: true });
    } catch(e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/customer/accept-terms', verifyToken, reqCust, async (req, res) => {
    try {
        const { new_password } = req.body;
        const rows = await db.all(`SELECT value FROM system_settings WHERE key='terms_version'`).catch(()=>[]);
        const version = parseInt(rows[0]?.value || '0');
        await db.query(`UPDATE customers SET terms_accepted_version=$1, terms_accepted_at=NOW() WHERE user_id=$2`, [version, req.user.id]);
        if (new_password) {
            if (String(new_password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
            await db.query(`UPDATE users SET password=$1 WHERE id=$2`, [bcrypt.hashSync(String(new_password), 10), req.user.id]);
        }
        res.json({ message: 'Saved' });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// ==================== MANAGERS (kitchen / territory / sales) ====================
// super_admin/admin create territory_manager, kitchen_manager, sales_manager.
// territory_manager can create kitchen_manager only inside own territory.
const MANAGER_ROLES = ['admin','territory_manager','kitchen_manager','sales_manager'];
function canCreateRole(creator, role) {
    if (['super_admin','admin'].includes(creator)) return role !== 'admin' || creator === 'super_admin';
    if (creator === 'territory_manager') return role === 'kitchen_manager';
    return false;
}
app.get('/api/admin/managers', verifyToken, async (req, res) => {
    try {
        if (!['super_admin','admin','territory_manager'].includes(req.user.authority)) return res.status(403).json({ error: 'Not authorized' });
        let where = `u.authority = ANY($1)`; const p = [MANAGER_ROLES];
        if (req.user.authority === 'territory_manager') {
            const me = await db.one(`SELECT territory_id FROM users WHERE id=$1`, [req.user.id]);
            p.push(me?.territory_id || 0); where += ` AND u.territory_id=$2 AND u.authority='kitchen_manager'`;
        }
        res.json(await db.all(`SELECT u.id,u.name,u.phone,u.email,u.authority,u.status,u.kitchen_id,u.territory_id,
            k.name AS kitchen_name, t.name AS territory_name FROM users u
            LEFT JOIN kitchens k ON u.kitchen_id=k.id LEFT JOIN territories t ON u.territory_id=t.id
            WHERE ${where} ORDER BY u.authority,u.name`, p));
    } catch(e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/managers', verifyToken, async (req, res) => {
    try {
        const { name, phone, email, password, authority, kitchen_id, territory_id } = req.body;
        if (!canCreateRole(req.user.authority, authority)) return res.status(403).json({ error: 'You cannot create this role' });
        if (!name || !phone || !password || password.length < 6) return res.status(400).json({ error: 'Name, phone and password (min 6) required' });
        let terr = territory_id || null, kit = kitchen_id || null;
        if (req.user.authority === 'territory_manager') {
            const me = await db.one(`SELECT territory_id FROM users WHERE id=$1`, [req.user.id]);
            terr = me?.territory_id;
            const k = kit && await db.one(`SELECT territory_id FROM kitchens WHERE id=$1`, [kit]);
            if (!k || k.territory_id !== terr) return res.status(403).json({ error: 'Kitchen is outside your territory' });
        }
        if (authority === 'territory_manager' && !terr) return res.status(400).json({ error: 'Territory required' });
        if (authority === 'kitchen_manager' && !kit) return res.status(400).json({ error: 'Kitchen required' });
        if (authority === 'kitchen_manager' && !terr) {
            const k = await db.one(`SELECT territory_id FROM kitchens WHERE id=$1`, [kit]); terr = k?.territory_id || null;
        }
        const u = await db.one(`INSERT INTO users (name,phone,email,password,authority,kitchen_id,territory_id,created_by)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
            [name, phone, email||null, bcrypt.hashSync(password, 10), authority, kit, terr, req.user.id]);
        res.status(201).json({ message: 'Created', id: u.id });
    } catch(e) { res.status(400).json({ error: e.message }); }
});
app.put('/api/admin/managers/:id', verifyToken, async (req, res) => {
    try {
        if (!['super_admin','admin'].includes(req.user.authority)) return res.status(403).json({ error: 'Not authorized' });
        const { kitchen_id, territory_id } = req.body;
        const t = await db.one(`SELECT authority FROM users WHERE id=$1`, [req.params.id]);
        if (!t || !MANAGER_ROLES.includes(t.authority)) return res.status(404).json({ error: 'Manager not found' });
        let terr = territory_id || null;
        if (kitchen_id) { const k = await db.one(`SELECT territory_id FROM kitchens WHERE id=$1`, [kitchen_id]); if (!k) return res.status(400).json({ error: 'Kitchen not found' }); terr = k.territory_id; }
        await db.query(`UPDATE users SET kitchen_id=$1, territory_id=COALESCE($2,territory_id) WHERE id=$3`, [kitchen_id||null, terr, req.params.id]);
        res.json({ message: 'Updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/admin/managers/:id', verifyToken, async (req, res) => {
    try {
        const t = await db.one(`SELECT authority,territory_id FROM users WHERE id=$1`, [req.params.id]);
        if (!t || !canCreateRole(req.user.authority, t.authority)) return res.status(403).json({ error: 'Not authorized' });
        if (req.user.authority === 'territory_manager') {
            const me = await db.one(`SELECT territory_id FROM users WHERE id=$1`, [req.user.id]);
            if (me?.territory_id !== t.territory_id) return res.status(403).json({ error: 'Outside your territory' });
        }
        await db.query(`UPDATE users SET status='inactive' WHERE id=$1`, [req.params.id]);
        res.json({ message: 'Deactivated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// ==================== FIND USER (for password reset) ====================
app.get('/api/admin/find-user', verifyToken, async (req, res) => {
    try {
        const q = req.query.q;
        if (!q) return res.status(400).json({ error: 'Query required' });
        const user = await db.one(`SELECT id, name, email, phone, authority FROM users WHERE email=$1 OR phone::text=$1`, [q.trim()]);
        if (!user) return res.json({ error: 'Not found' });
        res.json(user);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// ==================== RESET PASSWORD ====================
app.post('/api/admin/reset-password', verifyToken, async (req, res) => {
    try {
        if (!['super_admin','admin'].includes(req.user.authority))
            return res.status(403).json({ error: 'Not authorized' });
        const { user_id, password } = req.body;
        if (!user_id || !password || password.length < 6)
            return res.status(400).json({ error: 'user_id and password (min 6 chars) required' });
        const hash = bcrypt.hashSync(password, 10);
        await db.query(`UPDATE users SET password=$1 WHERE id=$2`, [hash, user_id]);
        res.json({ message: 'Password reset successfully' });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// ==================== EDIT DELIVERY EXECUTIVE ====================
app.put('/api/admin/delivery-boys/:id', verifyToken, async (req, res) => {
    try {
        const { name, phone, kitchen_id, territory_id, vehicle_type } = req.body;
        await db.query(`UPDATE delivery_boys SET 
            name=COALESCE($1,name), phone=COALESCE($2,phone),
            kitchen_id=COALESCE($3,kitchen_id), territory_id=COALESCE($4,territory_id),
            vehicle_type=COALESCE($5,vehicle_type)
            WHERE id=$6`,
            [name||null, phone||null, kitchen_id||null, territory_id||null, vehicle_type||null, req.params.id]);
        // Also update user name if linked
        const boy = await db.one(`SELECT user_id FROM delivery_boys WHERE id=$1`, [req.params.id]);
        if (boy && boy.user_id && name) {
            await db.query(`UPDATE users SET name=$1${phone?', phone=$2':''}  WHERE id=${phone?'$3':'$2'}`,
                phone ? [name, phone, boy.user_id] : [name, boy.user_id]);
        }
        res.json({ message: 'Updated' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

// ==================== PUBLIC SETTINGS (for customer skip deadlines) ====================
app.get('/api/settings', async (req, res) => {
    try {
        const rows = await db.all(`SELECT key, value FROM system_settings`).catch(()=>[]);
        const s = {};
        rows.forEach(r => s[r.key] = r.value);
        res.json({
            breakfast_deadline: s.breakfast_deadline || '07:00',
            lunch_deadline: s.lunch_deadline || '10:00',
            dinner_deadline: s.dinner_deadline || '15:00',
            breakfast_time: s.breakfast_time || '07:00',
            lunch_time: s.lunch_time || '12:00',
            dinner_time: s.dinner_time || '19:00',
        });
    } catch(e) { res.json({ breakfast_deadline:'07:00', lunch_deadline:'10:00', dinner_deadline:'15:00' }); }
});

// ==================== DELIVERY FEEDBACK ====================
app.post('/api/customer/feedback', verifyToken, reqCust, async (req, res) => {
    try {
        await db.query(`CREATE TABLE IF NOT EXISTS delivery_feedback (
            id SERIAL PRIMARY KEY,
            delivery_id INTEGER REFERENCES deliveries(id) UNIQUE,
            customer_id INTEGER REFERENCES customers(id),
            rating INTEGER CHECK(rating BETWEEN 1 AND 5),
            feedback TEXT,
            created_at TIMESTAMPTZ DEFAULT NOW()
        )`);
        const { delivery_id, rating, feedback } = req.body;
        if (!delivery_id || !rating) return res.status(400).json({ error: 'delivery_id and rating required' });
        // Check delivery belongs to this customer
        const c = await db.one(`SELECT id FROM customers WHERE user_id=$1`, [req.user.id]);
        const del = await db.one(`SELECT id,status FROM deliveries WHERE id=$1 AND customer_id=$2`, [delivery_id, c.id]);
        if (!del) return res.status(403).json({ error: 'Delivery not found' });
        if (del.status !== 'delivered') return res.status(400).json({ error: 'Can only rate delivered meals' });
        // Upsert feedback
        await db.query(`INSERT INTO delivery_feedback (delivery_id,customer_id,rating,feedback)
            VALUES ($1,$2,$3,$4)
            ON CONFLICT (delivery_id) DO UPDATE SET rating=$3,feedback=$4,created_at=NOW()`,
            [delivery_id, c.id, rating, feedback || null]);
        res.json({ message: 'Feedback saved' });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/customer/feedback/:deliveryId', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT id FROM customers WHERE user_id=$1`, [req.user.id]);
        const f = await db.one(`SELECT * FROM delivery_feedback WHERE delivery_id=$1 AND customer_id=$2`,
            [req.params.deliveryId, c.id]);
        res.json(f || {});
    } catch(e) { res.json({}); }
});

// ── Bulk re-extract coordinates from stored google_location URLs ────
app.get('/api/admin/fix-coordinates', verifyToken, async (req, res) => {
    try {
        if (!['super_admin', 'admin'].includes(req.user.authority))
            return res.status(403).json({ error: 'Admin only' });
        const custs = await db.all(`SELECT id, google_location_1, google_location_2, lat_1, lat_2 FROM customers
            WHERE (google_location_1 IS NOT NULL AND google_location_1<>'' AND lat_1 IS NULL)
               OR (google_location_2 IS NOT NULL AND google_location_2<>'' AND lat_2 IS NULL) LIMIT 150`);
        let fixed = 0, failed = 0;
        for (const c of custs) {
            const loc1 = c.lat_1 == null ? await resolveLocation(c.google_location_1) : null;
            const loc2 = c.lat_2 == null ? await resolveLocation(c.google_location_2) : null;
            if (loc1 || loc2) {
                await db.query(`UPDATE customers SET lat_1=COALESCE($1,lat_1), lng_1=COALESCE($2,lng_1), lat_2=COALESCE($3,lat_2), lng_2=COALESCE($4,lng_2) WHERE id=$5`,
                    [loc1?.lat || null, loc1?.lng || null, loc2?.lat || null, loc2?.lng || null, c.id]);
                fixed++;
            } else failed++;
        }
        res.json({ message: `Fixed ${fixed} customers, ${failed} could not be read`, fixed, failed, total: custs.length });
    } catch(e) { res.status(500).json({ error: e.message }); }
});


// ================================================================
//  LIVE DELIVERY TRACKING (FEATURE_LIVE_TRACKING)
// ================================================================
// In-memory store — latest position per delivery executive user_id
const riderLocations = {};

// Delivery executive posts location (called silently from app every 30s)
app.post('/api/delivery/location', verifyToken, async (req, res) => {
    try {
        const { lat, lng, accuracy } = req.body;
        if (!lat || !lng) return res.status(400).json({ error: 'lat/lng required' });
        const dbrow = await db.one(`SELECT db.id, db.name, db.phone, db.kitchen_id,
            db.territory_id, db.vehicle_type
            FROM delivery_boys db WHERE db.user_id=$1`, [req.user.id]);
        if (!dbrow) return res.status(404).json({ error: 'Not found' });
        riderLocations[req.user.id] = {
            user_id:      req.user.id,
            rider_id:     dbrow.id,
            name:         dbrow.name,
            phone:        dbrow.phone,
            kitchen_id:   dbrow.kitchen_id,
            territory_id: dbrow.territory_id,
            vehicle_type: dbrow.vehicle_type,
            lat:          parseFloat(lat),
            lng:          parseFloat(lng),
            accuracy:     accuracy || null,
            updated_at:   new Date().toISOString(),
        };
        res.json({ ok: true });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// Delivery executive clears location on logout
app.delete('/api/delivery/location', verifyToken, async (req, res) => {
    delete riderLocations[req.user.id];
    res.json({ ok: true });
});

// Admin polls all active rider locations (stale >5min filtered out)
app.get('/api/admin/rider-locations', verifyToken, async (req, res) => {
    try {
        if (!['super_admin','admin','kitchen_manager','sales_manager'].includes(req.user.authority))
            return res.status(403).json({ error: 'Not authorized' });
        const now = Date.now();
        const tpr = req.scope?.role === 'territory_manager' ? req.scope.territory_id : null;
        const active = Object.values(riderLocations).filter(r =>
            (now - new Date(r.updated_at).getTime()) < 5 * 60 * 1000 && (!tpr || r.territory_id == tpr)
        );
        res.json(active);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Emergency reseed endpoint ──────────────────────────────────────
app.get('/api/reseed', async (req, res) => {
    try {
        await initDB();
        // Check what users exist
        const users = await db.all(`SELECT email, authority FROM users ORDER BY id`);
        res.json({ ok: true, message: 'Reseed complete', users });
    } catch(e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: err.message }); });

async function start() {
    try { await initDB(); } catch(e) { console.error('DB init failed:', e.message, e.stack); }
    app.listen(PORT, () => {
        console.log(`✅ Port ${PORT}`);
        console.log(`📍 Admin:    http://localhost:${PORT}/`);
        console.log(`📍 Customer: http://localhost:${PORT}/customer`);
        console.log(`📍 Kitchen:  http://localhost:${PORT}/kitchen`);
    });
}
// ===== PLAN MENU GENERATOR =====
// Algorithm:
// 1. Admin picks ordered categories → system maps to weekdays
// 2. 24 slots built: slot weekday = (slot-1)%6 + 1 (1=Mon...6=Sat)
// 3. Each category gets ceil(24/numCats) slots, distributed evenly
// 4. Items rotate within category across weeks, no same-week repeat
// 5. Veg/non-veg: odd slot = veg day (primary=veg, alt=non-veg), even = non-veg day

app.post('/api/admin/plan-menu/generate', verifyToken, async (req, res) => {
    try {
        const { categories, meal_type } = req.body;
        // categories: [{id, name}] ordered — order determines weekday assignment
        if (!categories || !categories.length)
            return res.status(400).json({ error: 'At least one category required' });

        const numCats = categories.length;
        const TOTAL_SLOTS = 24;
        const WEEKDAYS = 6; // Mon-Sat

        // Map categories to weekdays
        // If numCats <= 6: spread evenly, some weekdays share a category
        // If numCats > 6: rotate which category appears on each weekday per week
        
        // weekdayCategory(slot): which category index applies to this slot
        function getCategoryForSlot(slotNum) {
            const weekday = ((slotNum - 1) % WEEKDAYS) + 1; // 1-6
            const week = Math.floor((slotNum - 1) / WEEKDAYS); // 0-3
            
            if (numCats <= WEEKDAYS) {
                // Option B: distribute evenly, some days share a category
                // e.g. 4 cats, 6 days: each cat gets floor(6/4)=1 day, remainder shared
                // Simple approach: spread across weekdays
                const daysPerCat = WEEKDAYS / numCats; // may not be integer
                const catIndex = Math.floor((weekday - 1) / daysPerCat);
                return Math.min(catIndex, numCats - 1);
            } else {
                // More than 6 categories: rotate which category maps to each weekday each week
                const catIndex = ((weekday - 1) + week) % numCats;
                return catIndex;
            }
        }

        // Load all items for each category, split by veg/non-veg
        const catItems = {};
        for (const cat of categories) {
            const vegItems = await db.all(
                `SELECT id,name,calories,veg_tag,non_veg_tag FROM meal_items 
                 WHERE category_id=$1 AND status='active' AND veg_tag=1 ORDER BY id`, [cat.id]);
            const nonVegItems = await db.all(
                `SELECT id,name,calories,veg_tag,non_veg_tag FROM meal_items 
                 WHERE category_id=$1 AND status='active' AND non_veg_tag=1 ORDER BY id`, [cat.id]);
            catItems[cat.id] = { veg: vegItems, nonVeg: nonVegItems };
        }

        // Track item usage per category — GLOBAL counter across all weeks
        // This ensures no item repeats until all items in category are used
        const usageMap = {};
        for (const cat of categories) {
            // Shuffle items to avoid always starting from same item
            const shuffle = arr => {
                const a = [...arr];
                for (let i = a.length - 1; i > 0; i--) {
                    const j = Math.floor(Math.random() * (i + 1));
                    [a[i], a[j]] = [a[j], a[i]];
                }
                return a;
            };
            usageMap[cat.id] = {
                veg: shuffle(catItems[cat.id].veg),
                nonVeg: shuffle(catItems[cat.id].nonVeg),
                vegIdx: 0,
                nonVegIdx: 0,
            };
        }

        const slots = [];
        const warnings = [];

        // Load veg weekdays from settings (fallback if no grid)
        const vegWdRow = await db.one(`SELECT value FROM system_settings WHERE key='veg_weekdays'`).catch(()=>null);
        const vegWeekdaysArr = vegWdRow?.value ? vegWdRow.value.split(',').map(Number) : [1,3,5];

        // If grid passed from frontend, use it directly
        // grid = array of { slot, cat_id, day_type }
        const gridMap = {};
        if (req.body.grid && Array.isArray(req.body.grid)) {
            req.body.grid.forEach(g => { gridMap[g.slot] = g; });
        }

        for (let slot = 1; slot <= TOTAL_SLOTS; slot++) {
            let cat, dayType;
            if (gridMap[slot]) {
                // Use admin-defined grid
                const gridCell = gridMap[slot];
                cat = categories.find(c => c.id === gridCell.cat_id) || categories[getCategoryForSlot(slot)];
                dayType = gridCell.day_type || 'veg';
            } else {
                // Fallback: auto-assign
                cat = categories[getCategoryForSlot(slot)];
                const weekday = ((slot - 1) % WEEKDAYS) + 1;
                dayType = vegWeekdaysArr.includes(weekday) ? 'veg' : 'non_veg';
            }
            const weekday = ((slot - 1) % WEEKDAYS) + 1;
            const week = Math.floor((slot - 1) / WEEKDAYS);
            const usage = usageMap[cat.id];

            // Pick veg item — cycles through ALL items before repeating
            let vegItem = null, nonVegItem = null;

            if (usage.veg.length > 0) {
                vegItem = usage.veg[usage.vegIdx % usage.veg.length];
                usage.vegIdx++;
                if (usage.veg.length < 4) {
                    warnings.push(`Category "${cat.name}" has only ${usage.veg.length} veg item(s) — some will repeat`);
                }
            } else {
                warnings.push(`Category "${cat.name}" has NO veg items — slot ${slot} veg unassigned`);
            }

            if (usage.nonVeg.length > 0) {
                nonVegItem = usage.nonVeg[usage.nonVegIdx % usage.nonVeg.length];
                usage.nonVegIdx++;
                if (usage.nonVeg.length < 4) {
                    warnings.push(`Category "${cat.name}" has only ${usage.nonVeg.length} non-veg item(s) — some will repeat`);
                }
            } else {
                warnings.push(`Category "${cat.name}" has NO non-veg items — slot ${slot} non-veg unassigned`);
            }

            // primary = matching day type, alternate = opposite
            const primaryItem = dayType === 'veg' ? vegItem : nonVegItem;
            const alternateItem = dayType === 'veg' ? nonVegItem : vegItem;

            slots.push({
                slot_number: slot,
                weekday,
                week: week + 1,
                day_type: dayType,
                category_id: cat.id,
                category_name: cat.name,
                primary_item_id: primaryItem?.id || null,
                primary_item_name: primaryItem?.name || null,
                primary_calories: primaryItem?.calories || null,
                alternate_item_id: alternateItem?.id || null,
                alternate_item_name: alternateItem?.name || null,
                alternate_calories: alternateItem?.calories || null,
            });
        }

        // Deduplicate warnings
        const uniqueWarnings = [...new Set(warnings)];

        res.json({ slots, warnings: uniqueWarnings, total: slots.length });
    } catch(e) { console.error(e); res.status(500).json({ error: e.message }); }
});

// Save generated slots to a plan menu
app.post('/api/admin/plan-menus/save-generated', verifyToken, async (req, res) => {
    try {
        const { name, meal_type, slots } = req.body;
        if (!name || !slots?.length) return res.status(400).json({ error: 'Name and slots required' });
        
        // Create menu header
        const menu = await db.one(`INSERT INTO plan_menus (name,meal_type) VALUES ($1,$2) RETURNING id`,
            [name, meal_type || 'lunch']);
        
        // Insert all 24 slots
        for (const s of slots) {
            await db.query(`
                INSERT INTO plan_menu_slots 
                (plan_menu_id,slot_number,weekday,day_type,category_id,primary_item_id,alternate_item_id)
                VALUES ($1,$2,$3,$4,$5,$6,$7)
                ON CONFLICT (plan_menu_id,slot_number) DO UPDATE SET
                weekday=$3,day_type=$4,category_id=$5,primary_item_id=$6,alternate_item_id=$7
            `, [menu.id, s.slot_number, s.weekday, s.day_type, s.category_id||null, s.primary_item_id||null, s.alternate_item_id||null]);
        }
        
        res.status(201).json({ message: 'Plan menu saved', menuId: menu.id });
    } catch(e) { res.status(400).json({ error: e.message }); }
});


// ===== PLAN MENUS =====

app.get('/api/customer/profile', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT c.*,t.name as territory_name FROM customers c LEFT JOIN territories t ON c.territory_id=t.id WHERE c.user_id=$1`, [req.user.id]);
        if (!c) return res.status(404).json({ error: 'Not found' });
        res.json(c);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/customer/profile', verifyToken, reqCust, async (req, res) => {
    try {
        const { name, phone, alternate_phone, email, address, address_2, city,
            google_location_1, google_location_2, height, weight,
            health_conditions, allergy_info, delivery_instructions, diet_goal,
            diet_preference, allergies, health_notes } = req.body;
        await db.query(`UPDATE customers SET name=$1,phone=$2,alternate_phone=$3,email=$4,
            address=$5,address_2=$6,city=$7,google_location_1=$8,google_location_2=$9,
            height=$10,weight=$11,health_conditions=$12,allergy_info=$13,
            delivery_instructions=$14,diet_goal=$15,diet_preference=$16,
            allergies=$17,health_notes=$18 WHERE user_id=$19`,
            [name,phone,alternate_phone||null,email||null,address||null,address_2||null,
            city||null,google_location_1||null,google_location_2||null,
            height||null,weight||null,health_conditions||null,allergy_info||null,
            delivery_instructions||null,diet_goal||null,diet_preference||'non_veg',
            allergies||null,health_notes||null,req.user.id]);
        await db.query(`UPDATE users SET name=$1,phone=$2 WHERE id=$3`, [name, phone, req.user.id]);
        res.json({ message: 'Updated' });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/customer/subscriptions', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT * FROM customers WHERE user_id=$1`, [req.user.id]);
        if (!c) return res.status(404).json({ error: 'Not found' });
        res.json(await db.all(`
            SELECT o.*,
                p.name as plan_name, p.diet_type, p.meal_types, p.duration_days, p.num_deliveries,
                k.name as kitchen_name,
                (SELECT COUNT(*)::int FROM deliveries WHERE order_id=o.id AND status='delivered') as delivered_count,
                (SELECT COUNT(*)::int FROM deliveries WHERE order_id=o.id AND status='pending') as pending_count,
                (SELECT COUNT(*)::int FROM deliveries WHERE order_id=o.id AND status='skipped' AND is_sunday_skip=0) as skipped_count
            FROM orders o
            LEFT JOIN subscription_plans p ON o.plan_id=p.id
            LEFT JOIN kitchens k ON o.kitchen_id=k.id
            WHERE o.customer_id=$1 ORDER BY o.created_at DESC
        `, [c.id]));
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/customer/calendar', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT * FROM customers WHERE user_id=$1`, [req.user.id]);
        const { month } = req.query;
        if (!month) return res.status(400).json({ error: 'month required (YYYY-MM)' });
        res.json(await db.all(`
            SELECT d.*, mi.name as meal_item_name, mi.calories, mi.veg_tag, mi.non_veg_tag,
                mc.name as category_name, p.name as plan_name, p.diet_type, k.name as kitchen_name
            FROM deliveries d
            LEFT JOIN meal_items mi ON d.meal_item_id=mi.id
            LEFT JOIN meal_categories mc ON mi.category_id=mc.id
            LEFT JOIN orders o ON d.order_id=o.id
            LEFT JOIN subscription_plans p ON o.plan_id=p.id
            LEFT JOIN kitchens k ON d.kitchen_id=k.id
            WHERE d.customer_id=$1 AND d.is_sunday_skip=0
              AND d.delivery_date>=(($2||'-01')::date) AND d.delivery_date<=((($2||'-01')::date + interval '1 month' - interval '1 day'))
            ORDER BY d.delivery_date ASC,
                CASE d.meal_type WHEN 'breakfast' THEN 1 WHEN 'lunch' THEN 2 WHEN 'dinner' THEN 3 ELSE 4 END
        `, [c.id, month]));
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/customer/upcoming-meals', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT * FROM customers WHERE user_id=$1`, [req.user.id]);
        // Include full item details for customer view + show up to 3 days ahead (handles extended last day)
        res.json(await db.all(`
            SELECT d.*, 
                mi.name as meal_item_name, mi.calories, mi.veg_tag, mi.non_veg_tag,
                mi.image_base64, mi.ingredients, mi.allergy_info, mi.description,
                mi.proteins, mi.carbs, mi.fiber,
                mc.name as category_name, p.name as plan_name, k.name as kitchen_name,
                CASE WHEN c.diet_preference IN ('pure_veg','vegan','eggetarian') THEN 1 ELSE 0 END as is_veg_customer
            FROM deliveries d
            LEFT JOIN meal_items mi ON d.meal_item_id=mi.id
            LEFT JOIN meal_categories mc ON mi.category_id=mc.id
            LEFT JOIN orders o ON d.order_id=o.id
            LEFT JOIN subscription_plans p ON o.plan_id=p.id
            LEFT JOIN kitchens k ON d.kitchen_id=k.id
            LEFT JOIN customers c ON d.customer_id=c.id
            WHERE d.customer_id=$1 AND d.is_sunday_skip=0
              AND d.delivery_date >= CURRENT_DATE
              AND d.delivery_date <= CURRENT_DATE + INTERVAL '2 days'
              AND d.status != 'skipped'
            ORDER BY d.delivery_date ASC,
                CASE d.meal_type WHEN 'breakfast' THEN 1 WHEN 'lunch' THEN 2 WHEN 'dinner' THEN 3 ELSE 4 END
        `, [c.id]));
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/customer/delivery-history', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT * FROM customers WHERE user_id=$1`, [req.user.id]);
        res.json(await db.all(`
            SELECT d.*, mi.name as meal_item_name, mc.name as category_name, p.name as plan_name
            FROM deliveries d
            LEFT JOIN meal_items mi ON d.meal_item_id=mi.id
            LEFT JOIN meal_categories mc ON mi.category_id=mc.id
            LEFT JOIN orders o ON d.order_id=o.id
            LEFT JOIN subscription_plans p ON o.plan_id=p.id
            WHERE d.customer_id=$1 AND d.delivery_date<CURRENT_DATE AND d.is_sunday_skip=0
            ORDER BY d.delivery_date DESC LIMIT 60
        `, [c.id]));
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/customer/skip-meal/:id', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT * FROM customers WHERE user_id=$1`, [req.user.id]);
        const d = await db.one(`SELECT * FROM deliveries WHERE id=$1 AND customer_id=$2`, [req.params.id, c.id]);
        if (!d) return res.status(404).json({ error: 'Delivery not found' });
        if (d.status !== 'pending') return res.status(400).json({ error: 'Cannot skip — already ' + d.status });
        const dl = new Date(toDS(d.delivery_date) + 'T22:00:00');
        dl.setDate(dl.getDate() - 1);
        if (new Date() > dl) return res.status(400).json({ error: 'Skip deadline passed (10 PM previous night)' });
        const { reason } = req.body;
        await db.query(`UPDATE deliveries SET status='skipped',skipped_reason=$1 WHERE id=$2`,
            [reason || 'Customer request', d.id]);
        await db.query(`INSERT INTO meal_skip_log (delivery_id,customer_id,reason) VALUES ($1,$2,$3)`,
            [d.id, c.id, reason || 'Customer request']);
        const order = await db.one(`SELECT * FROM orders WHERE id=$1`, [d.order_id]);
        if (order && order.extended_days < 45) {
            const ne = nextWorkDay(toDS(order.end_date));
            await db.query(`UPDATE orders SET end_date=$1,extended_days=extended_days+1 WHERE id=$2`, [ne, order.id]);
            const rr = await resolveForOrder(order, d.meal_type, ne);
            await db.query(
    `INSERT INTO deliveries (order_id,customer_id,kitchen_id,delivery_date,meal_type,
     slot_number,meal_item_id,is_veg_customer,status,is_sunday_skip,delivery_boy_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',0,$9)`,
    [d.order_id, c.id, d.kitchen_id, ne, d.meal_type,
     rr.slot_number, rr.meal_item_id, d.is_veg_customer, d.delivery_boy_id||null]
);
        }
        res.json({ message: `Meal skipped. Subscription extended by 1 working day. No refund.` });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/customer/pause-subscription/:id', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT * FROM customers WHERE user_id=$1`, [req.user.id]);
        const order = await db.one(`SELECT * FROM orders WHERE id=$1 AND customer_id=$2`, [req.params.id, c.id]);
        if (!order) return res.status(404).json({ error: 'Order not found' });
        if (order.order_status !== 'active') return res.status(400).json({ error: 'Order not active' });
        const { pause_start, pause_end } = req.body;
        if (!pause_start || !pause_end) return res.status(400).json({ error: 'Dates required' });
        const days = Math.ceil((new Date(pause_end) - new Date(pause_start)) / 86400000);
        if (days < 1 || days > 30) return res.status(400).json({ error: 'Pause must be 1-30 days' });
        let ext = 0;
        const cur = new Date(pause_start + 'T12:00:00Z');
        const ed = new Date(pause_end + 'T12:00:00Z');
        while (cur <= ed) { if (cur.getUTCDay() !== 0) ext++; cur.setUTCDate(cur.getUTCDate() + 1); }
        await db.query(`UPDATE deliveries SET status='skipped',skipped_reason='Subscription paused' WHERE order_id=$1 AND delivery_date>=$2 AND delivery_date<=$3 AND status='pending' AND is_sunday_skip=0`,
            [order.id, pause_start, pause_end]);
        let ne = new Date(toDS(order.end_date) + 'T12:00:00Z');
        let added = 0;
        while (added < ext) { ne.setUTCDate(ne.getUTCDate() + 1); if (ne.getUTCDay() !== 0) added++; }
        const newEndDate = ne.toISOString().split('T')[0];
        await db.query(`UPDATE orders SET order_status='paused',pause_start=$1,pause_end=$2,end_date=$3 WHERE id=$4`,
            [pause_start, pause_end, newEndDate, order.id]);

        // Insert new delivery rows for each extended working day
        // Get last slot_number used in this order to continue sequence
        const lastSlot = await db.one(`SELECT slot_number,meal_type,meal_item_id,is_veg_customer,kitchen_id,delivery_boy_id
            FROM deliveries WHERE order_id=$1 AND status!='skipped' ORDER BY delivery_date DESC LIMIT 1`, [order.id]);

        // Get skipped deliveries to know what slots were paused
        const skippedDels = await db.all(`SELECT * FROM deliveries
            WHERE order_id=$1 AND delivery_date>=$2 AND delivery_date<=$3
            AND skipped_reason='Subscription paused' ORDER BY delivery_date ASC`,
            [order.id, pause_start, pause_end]);

        // Create new rows after new end_date for each skipped delivery
        let insertDate = new Date(toDS(order.end_date) + 'T12:00:00Z');
        for (const skipped of skippedDels) {
            // Advance to next working day
            insertDate.setUTCDate(insertDate.getUTCDate() + 1);
            while (insertDate.getUTCDay() === 0) insertDate.setUTCDate(insertDate.getUTCDate() + 1);
            const ds = insertDate.toISOString().split('T')[0];
            const rr = await resolveForOrder(order, skipped.meal_type, ds);
            await db.query(
                `INSERT INTO deliveries (order_id,customer_id,kitchen_id,delivery_date,meal_type,
                 slot_number,meal_item_id,is_veg_customer,status,is_sunday_skip,delivery_boy_id)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',0,$9)`,
                [order.id, c.id, skipped.kitchen_id, ds, skipped.meal_type,
                 rr.slot_number, rr.meal_item_id, skipped.is_veg_customer, skipped.delivery_boy_id||null]
            );
        }

        res.json({ message: `Paused ${ext} days. Schedule extended to ${newEndDate}. New deliveries created.` });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/customer/cancel-subscription/:id', verifyToken, reqCust, async (req, res) => {
    try {
        const c = await db.one(`SELECT * FROM customers WHERE user_id=$1`, [req.user.id]);
        const order = await db.one(`SELECT * FROM orders WHERE id=$1 AND customer_id=$2`, [req.params.id, c.id]);
        if (!order) return res.status(404).json({ error: 'Order not found' });
        if (['cancelled','completed'].includes(order.order_status))
            return res.status(400).json({ error: 'Already ' + order.order_status });
        await db.query(`UPDATE orders SET order_status='cancelled' WHERE id=$1`, [order.id]);
        await cancelOrderDeliveries(order.id);
        res.json({ message: 'Cancelled. No refund as per policy.' });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/customer/plans', async (req, res) => {
    try { res.json(await db.all(`SELECT * FROM subscription_plans WHERE status='active' ORDER BY price ASC`)); }
    catch(e) { res.status(500).json({ error: e.message }); }
});

// ==================== KITCHEN DASHBOARD APIs ====================

// Kitchen daily summary — the main report
// Returns: per meal_type → items to prepare with counts, split by veg/non-veg
// Then: skipped breakdown by veg/non-veg
// Then: net to prepare
app.get('/api/kitchen/daily-summary', verifyToken, reqKitchen, async (req, res) => {
    try {
        const { date, kitchen_id } = req.query;
        const targetDate = date || new Date().toISOString().split('T')[0];

        // Params
        const params = [targetDate];
        let kitchenFilter = '';
        if (kitchen_id) {
            params.push(parseInt(kitchen_id));
            kitchenFilter = `AND d.kitchen_id=$${params.length}`;
        }

        // All deliveries for this date, excluding Sundays and sunday_skip rows
        const allDeliveries = await db.all(`
            SELECT
                d.id, d.meal_type, d.status, d.is_veg_customer,
                d.meal_item_id, mi.name as meal_item_name,
                mi.veg_tag, mi.non_veg_tag, mi.eggetarian_tag, mi.vegan_tag,
                mi.calories, mi.image_base64, mi.allergy_info as item_allergy,
                c.name as customer_name, c.phone as customer_phone,
                c.address as customer_address, c.diet_preference,
                c.allergy_info as customer_allergy, c.delivery_instructions
            FROM deliveries d
            LEFT JOIN meal_items mi ON d.meal_item_id=mi.id
            LEFT JOIN customers c ON d.customer_id=c.id
            WHERE d.delivery_date=$1 AND d.is_sunday_skip=0
            ${kitchenFilter}
            ORDER BY d.meal_type, mi.name, c.name
        `, params);

        // Group by meal_type
        const mealTypes = [...new Set(allDeliveries.map(d => d.meal_type))];
        const summary = {};

        for (const mt of mealTypes) {
            const rows = allDeliveries.filter(d => d.meal_type === mt);
            const pending = rows.filter(d => d.status === 'pending');
            const skipped = rows.filter(d => d.status === 'skipped');
            const delivered = rows.filter(d => d.status === 'delivered');

            // Group pending by meal item
            const itemGroups = {};
            for (const r of pending) {
                const key = r.meal_item_id || 'unassigned';
                if (!itemGroups[key]) {
                    itemGroups[key] = {
                        meal_item_id: r.meal_item_id,
                        meal_item_name: r.meal_item_name || 'Not assigned',
                        calories: r.calories,
                        image_base64: r.image_base64,
                        veg_tag: r.veg_tag,
                        non_veg_tag: r.non_veg_tag,
                        total: 0, veg_count: 0, non_veg_count: 0
                    };
                }
                itemGroups[key].total++;
                if (r.is_veg_customer) itemGroups[key].veg_count++;
                else itemGroups[key].non_veg_count++;
            }

            // Skipped breakdown
            const skippedVeg = skipped.filter(d => d.is_veg_customer).length;
            const skippedNonVeg = skipped.filter(d => !d.is_veg_customer).length;

            // Delivered breakdown
            const deliveredVeg = delivered.filter(d => d.is_veg_customer).length;
            const deliveredNonVeg = delivered.filter(d => !d.is_veg_customer).length;

            summary[mt] = {
                meal_type: mt,
                total_customers: rows.length,
                items_to_prepare: Object.values(itemGroups),
                pending_total: pending.length,
                pending_veg: pending.filter(d => d.is_veg_customer).length,
                pending_non_veg: pending.filter(d => !d.is_veg_customer).length,
                skipped_total: skipped.length,
                skipped_veg: skippedVeg,
                skipped_non_veg: skippedNonVeg,
                delivered_total: delivered.length,
                delivered_veg: deliveredVeg,
                delivered_non_veg: deliveredNonVeg,
                net_to_prepare: pending.length, // pending = not yet delivered or skipped
                net_veg: pending.filter(d => d.is_veg_customer).length,
                net_non_veg: pending.filter(d => !d.is_veg_customer).length,
                customer_list: rows.map(r => ({
                    name: r.customer_name,
                    phone: r.customer_phone,
                    address: r.customer_address,
                    diet: r.diet_preference,
                    item: r.meal_item_name || 'Not assigned',
                    status: r.status,
                    is_veg: !!r.is_veg_customer,
                    allergy_info: r.customer_allergy || r.item_allergy || null,
                    delivery_instructions: r.delivery_instructions || null
                }))
            };
        }

        res.json({ date: targetDate, summary, kitchen_id: kitchen_id || 'all' });
    } catch(e) { console.error(e); res.status(500).json({ error: e.message }); }
});

// Kitchen list of kitchens for the login dropdown
app.get('/api/kitchen/list', verifyToken, async (req, res) => {
    try {
        const own = ['kitchen_manager','kitchen_staff'].includes(req.scope?.role) ? req.scope.kitchen_id : null;
        res.json(await db.all(`SELECT id,name,address FROM kitchens WHERE status='active' ${own?'AND id=$1':''} ORDER BY name`, own?[own]:[]));
    }
    catch(e) { res.status(500).json({ error: e.message }); }
});

// Mark delivery as delivered (kitchen staff action)
app.put('/api/kitchen/delivery/:id/deliver', verifyToken, reqKitchen, async (req, res) => {
    try {
        const { delivery_agent, notes } = req.body;
        await db.query(`UPDATE deliveries SET status='delivered',delivery_agent=$1,notes=$2,delivered_at=NOW() WHERE id=$3`,
            [delivery_agent || null, notes || null, req.params.id]);
        res.json({ message: 'Marked as delivered' });
    } catch(e) { res.status(400).json({ error: e.message }); }
});

start();
module.exports = app;
