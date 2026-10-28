const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
require('dotenv').config();
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.NODE_ENV === 'production' && process.env.DATABASE_URL?.includes('sslmode=require') ? { rejectUnauthorized:false } : undefined });
async function init(){ const sql=fs.readFileSync(path.join(__dirname,'../db/schema.sql'),'utf8'); await pool.query(sql); }
module.exports={pool,init};
