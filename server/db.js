const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
require('dotenv').config();
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.NODE_ENV === 'production' && process.env.DATABASE_URL?.includes('sslmode=require') ? { rejectUnauthorized:false } : undefined });
async function init(){
  const sql=fs.readFileSync(path.join(__dirname,'../db/schema.sql'),'utf8');
  await pool.query(sql);

  const adminEmail=process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword=process.env.ADMIN_PASSWORD;
  if(!adminEmail || !adminPassword)return;
  if(adminPassword.length<8)throw new Error('ADMIN_PASSWORD must be at least 8 characters');

  const passwordHash=await bcrypt.hash(adminPassword,12);
  await pool.query(
    `INSERT INTO users(name,email,password_hash,role)
     VALUES($1,$2,$3,'admin')
     ON CONFLICT(email) DO UPDATE SET
       name=EXCLUDED.name,
       password_hash=EXCLUDED.password_hash,
       role='admin'`,
    [process.env.ADMIN_NAME?.trim() || 'Administrator',adminEmail,passwordHash]
  );
}
module.exports={pool,init};
