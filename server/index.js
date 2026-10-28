require('dotenv').config();
const express=require('express');
const cors=require('cors');
const path=require('path');
const crypto=require('crypto');
const bcrypt=require('bcryptjs');
const jwt=require('jsonwebtoken');
const nodemailer=require('nodemailer');
const Razorpay=require('razorpay');
const {normalizeEmail,isValidEmail}=require('./validation');
const {pool,init}=require('./db');

const app=express();
const PORT=Number(process.env.PORT||8001);
const JWT_SECRET=process.env.JWT_SECRET;
if(!JWT_SECRET || JWT_SECRET.length<32) console.warn('WARNING: JWT_SECRET should be a random 32+ character secret.');

const allowedOrigin=process.env.CLIENT_ORIGIN || true;
app.use(cors({origin:allowedOrigin,credentials:true}));
app.use(express.json({limit:'2mb'}));
const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
const tokenFor=u=>jwt.sign({sub:u.id,name:u.name,email:u.email,role:u.role},JWT_SECRET,{expiresIn:'7d'});
const emailTransport=()=>{
  const {SMTP_HOST,SMTP_PORT,SMTP_USER,SMTP_PASS,EMAIL_FROM}=process.env;
    if(!SMTP_HOST||!SMTP_PORT||!EMAIL_FROM||(Boolean(SMTP_USER)!==Boolean(SMTP_PASS)))
      throw Object.assign(new Error('Email verification is not configured. Set SMTP_HOST, SMTP_PORT and EMAIL_FROM, plus both SMTP_USER and SMTP_PASS when authentication is required.'),{statusCode:503});
    const auth=SMTP_USER?{user:SMTP_USER,pass:SMTP_PASS}:undefined;
    return {transport:nodemailer.createTransport({host:SMTP_HOST,port:Number(SMTP_PORT),secure:Number(SMTP_PORT)===465,...(auth?{auth}:{})}),from:EMAIL_FROM};
};
const issueEmailVerification=async(user)=>{
  const {transport,from}=emailTransport();
  const token=crypto.randomBytes(32).toString('hex');
  await pool.query(`INSERT INTO email_verifications(user_id,token_hash,expires_at)
    VALUES($1,$2,now()+interval '24 hours')
    ON CONFLICT(user_id) DO UPDATE SET token_hash=EXCLUDED.token_hash,expires_at=EXCLUDED.expires_at,created_at=now()`,
    [user.id,crypto.createHash('sha256').update(token).digest('hex')]);
  const verifyUrl=new URL('/',process.env.CLIENT_ORIGIN||'http://localhost:8001');
  verifyUrl.searchParams.set('verify_email',token);
  await transport.sendMail({from,to:user.email,subject:'Verify your DevHandoff email',text:`Hi ${user.name},\n\nVerify your email address to activate your DevHandoff account:\n${verifyUrl.toString()}\n\nThis link expires in 24 hours. If you did not create this account, you can ignore this email.`});
};
const auth=(req,res,next)=>{try{const h=req.headers.authorization||'';if(!h.startsWith('Bearer '))return res.status(401).json({error:'Authentication required'});req.user=jwt.verify(h.slice(7),JWT_SECRET);next()}catch{return res.status(401).json({error:'Invalid or expired session'})}};
const optionalAuth=(req,res,next)=>{try{const h=req.headers.authorization||'';req.user=h.startsWith('Bearer ')?jwt.verify(h.slice(7),JWT_SECRET):null}catch{req.user=null}next()};
const validRole=r=>['student','seller','collaborator'].includes(r);
const adminRoles=new Set(['student','seller','collaborator','admin']);
const requireAdmin=wrap(async(req,res,next)=>{
  const {rows}=await pool.query('SELECT id,name,email,role FROM users WHERE id=$1',[req.user.sub]);
  if(!rows[0])return res.status(401).json({error:'Account no longer exists'});
  if(rows[0].role!=='admin')return res.status(403).json({error:'Admin access required'});
  req.admin=rows[0];next();
});

app.get('/api/health',wrap(async(req,res)=>{await pool.query('SELECT 1');res.json({ok:true,service:'DevHandoff API',database:'connected'})}));

app.post('/api/auth/register',wrap(async(req,res)=>{
  const {name,email,password,role='student'}=req.body;
  const normalized=normalizeEmail(email);
  if(typeof name!=='string'||!name.trim()||!isValidEmail(normalized)||typeof password!=='string'||!password)return res.status(400).json({error:'A name, valid email address and password are required'});
  if(password.length<8)return res.status(400).json({error:'Password must be at least 8 characters'});
  if(!validRole(role))return res.status(400).json({error:'Invalid role'});
  emailTransport();
  const hash=await bcrypt.hash(password,12);
  try{
    const {rows}=await pool.query('INSERT INTO users(name,email,email_verified,password_hash,role) VALUES($1,$2,false,$3,$4) RETURNING id,name,email,role,created_at',[name.trim(),normalized,hash,role]);
    try{await issueEmailVerification(rows[0])}
    catch(e){console.error('Verification email delivery failed:',e);return res.status(503).json({error:'Account created, but the verification email could not be sent. Switch to Sign in and request a new verification email.'})}
    res.status(201).json({message:'Account created. Check your email for a verification link.'});
  }catch(e){if(e.code==='23505')return res.status(409).json({error:'An account with this email already exists'});throw e}
}));

app.post('/api/auth/login',wrap(async(req,res)=>{
  const {email,password}=req.body;const normalized=normalizeEmail(email);
  if(!isValidEmail(normalized)||typeof password!=='string'||!password)return res.status(400).json({error:'A valid email address and password are required'});
  const {rows}=await pool.query('SELECT id,name,email,email_verified,password_hash,role,created_at FROM users WHERE email=$1',[normalized]);
  const u=rows[0];if(!u || !(await bcrypt.compare(password,u.password_hash)))return res.status(401).json({error:'Invalid email or password'});
  if(!u.email_verified)return res.status(403).json({error:'Verify your email before signing in. Check your inbox or request a new verification link.'});
  const user={id:u.id,name:u.name,email:u.email,role:u.role,created_at:u.created_at};res.json({user,token:tokenFor(user)});
}));
app.post('/api/auth/verify-email',wrap(async(req,res)=>{
  const {token}=req.body;
  if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))return res.status(400).json({error:'Invalid or expired verification link'});
  const tokenHash=crypto.createHash('sha256').update(token).digest('hex');
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const verification=(await client.query('SELECT user_id FROM email_verifications WHERE token_hash=$1 AND expires_at>now() FOR UPDATE',[tokenHash])).rows[0];
    if(!verification){await client.query('ROLLBACK');return res.status(400).json({error:'This verification link is invalid or has expired. Request a new one.'});}
    await client.query('UPDATE users SET email_verified=true WHERE id=$1',[verification.user_id]);
    await client.query('DELETE FROM email_verifications WHERE user_id=$1',[verification.user_id]);
    await client.query('COMMIT');
    res.json({message:'Email verified. You can now sign in.'});
  }catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
}));
app.post('/api/auth/resend-verification',wrap(async(req,res)=>{
  const {email}=req.body;
  const normalized=normalizeEmail(email);
  if(!isValidEmail(normalized))return res.status(400).json({error:'A valid email address is required'});
  emailTransport();
  const user=(await pool.query('SELECT id,name,email FROM users WHERE email=$1 AND email_verified=false',[normalized])).rows[0];
  if(user){
    try{await issueEmailVerification(user)}
    catch(e){console.error('Verification email delivery failed:',e);return res.status(503).json({error:'Could not send the verification email. Please try again later.'})}
  }
  res.json({message:'If an unverified account exists for that email, a new verification link has been sent.'});
}));
app.get('/api/auth/me',auth,wrap(async(req,res)=>{const {rows}=await pool.query('SELECT id,name,email,role,created_at FROM users WHERE id=$1',[req.user.sub]);if(!rows[0])return res.status(404).json({error:'User not found'});res.json(rows[0])}));

// Admin account management. Role authorization is checked against PostgreSQL,
// not just the role embedded in a possibly old JWT.
app.get('/api/admin/users',auth,requireAdmin,wrap(async(req,res)=>{
  const {rows}=await pool.query(`SELECT u.id,u.name,u.email,u.role,u.created_at,
    (SELECT COUNT(*)::int FROM projects p WHERE p.owner_id=u.id) AS project_count
    FROM users u ORDER BY u.created_at DESC`);
  res.json(rows);
}));
app.get('/api/admin/projects',auth,requireAdmin,wrap(async(req,res)=>{
  const {rows}=await pool.query(`SELECT p.*,u.name owner_name,
    (SELECT COUNT(*)::int FROM purchases pu WHERE pu.project_id=p.id) AS purchase_count
    FROM projects p JOIN users u ON u.id=p.owner_id ORDER BY p.created_at DESC`);
  res.json(rows);
}));
app.patch('/api/admin/users/:id/role',auth,requireAdmin,wrap(async(req,res)=>{
  const {role}=req.body;
  if(!adminRoles.has(role))return res.status(400).json({error:'Invalid account role'});
  if(req.params.id===req.user.sub)return res.status(400).json({error:'You cannot change your own admin role here'});
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const target=(await client.query('SELECT id,role FROM users WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];
    if(!target){await client.query('ROLLBACK');return res.status(404).json({error:'User not found'});}
    if(target.role==='admin'&&role!=='admin'){
      const count=Number((await client.query("SELECT COUNT(*)::int AS n FROM users WHERE role='admin'")).rows[0].n);
      if(count<=1){await client.query('ROLLBACK');return res.status(400).json({error:'Cannot remove the last administrator'});}
    }
    const updated=(await client.query('UPDATE users SET role=$1 WHERE id=$2 RETURNING id,name,email,role,created_at',[role,req.params.id])).rows[0];
    await client.query('COMMIT');res.json(updated);
  }catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
}));
app.delete('/api/admin/users/:id',auth,requireAdmin,wrap(async(req,res)=>{
  if(req.params.id===req.user.sub)return res.status(400).json({error:'You cannot delete your own account while signed in as admin'});
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const target=(await client.query('SELECT id,role FROM users WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];
    if(!target){await client.query('ROLLBACK');return res.status(404).json({error:'User not found'});}
    const purchasedProjectCount=Number((await client.query('SELECT COUNT(*)::int AS n FROM projects p JOIN purchases pu ON pu.project_id=p.id WHERE p.owner_id=$1',[req.params.id])).rows[0].n);
    if(purchasedProjectCount>0){await client.query('ROLLBACK');return res.status(409).json({error:'Cannot delete this account because one or more of its projects have purchase records'});}
    if(target.role==='admin'){
      const count=Number((await client.query("SELECT COUNT(*)::int AS n FROM users WHERE role='admin'")).rows[0].n);
      if(count<=1){await client.query('ROLLBACK');return res.status(400).json({error:'Cannot delete the last administrator'});}
    }
    await client.query('DELETE FROM users WHERE id=$1',[req.params.id]);
    await client.query('COMMIT');res.json({ok:true,message:'Account deleted'});
  }catch(e){await client.query('ROLLBACK');if(e.code==='23503')return res.status(409).json({error:'Cannot delete this account because one or more of its projects have purchase records'});throw e}finally{client.release()}
}));

app.get('/api/project-categories',wrap(async(req,res)=>{
  const {rows}=await pool.query(`SELECT DISTINCT btrim(category) AS category
    FROM projects
    WHERE is_archived=false AND btrim(category)<>''
    ORDER BY category`);
  res.json(rows.map(row=>row.category));
}));
app.get('/api/projects',optionalAuth,wrap(async(req,res)=>{
  const {search='',category='All',listing_type='all'}=req.query;const params=[];const where=[];
  where.push('p.is_archived=false');
  if(category&&category!=='All'){params.push(category);where.push(`p.category=$${params.length}`)}
  if(listing_type&&listing_type!=='all'){params.push(listing_type);where.push(`p.listing_type=$${params.length}`)}
  if(search){params.push(`%${search}%`);where.push(`(p.title ILIKE $${params.length} OR p.description ILIKE $${params.length} OR EXISTS(SELECT 1 FROM unnest(p.tech_stack) t WHERE t ILIKE $${params.length}))`)}
  const q=`SELECT p.*,u.name owner_name FROM projects p JOIN users u ON u.id=p.owner_id WHERE ${where.join(' AND ')} ORDER BY p.created_at DESC`;
  const {rows}=await pool.query(q,params);res.json(rows);
}));
app.get('/api/projects/:id',optionalAuth,wrap(async(req,res)=>{const {rows}=await pool.query(`SELECT p.*,u.name owner_name FROM projects p JOIN users u ON u.id=p.owner_id WHERE p.id=$1 AND (p.is_archived=false OR p.owner_id=$2 OR EXISTS(SELECT 1 FROM purchases pu WHERE pu.project_id=p.id AND pu.buyer_id=$2 AND pu.status='paid') OR EXISTS(SELECT 1 FROM fork_requests fr WHERE fr.project_id=p.id AND fr.requester_id=$2 AND fr.status='accepted') OR EXISTS(SELECT 1 FROM users admin WHERE admin.id=$2 AND admin.role='admin'))`,[req.params.id,req.user?.sub||null]);if(!rows[0])return res.status(404).json({error:'Project not found'});res.json(rows[0])}));
app.post('/api/projects',auth,wrap(async(req,res)=>{
  const b=req.body;if(!b.title||!b.description)return res.status(400).json({error:'Title and description are required'});
  const type=b.listing_type==='sell'?'sell':'collaborate';
  const {rows}=await pool.query(`INSERT INTO projects(title,description,long_description,tech_stack,category,listing_type,price,currency,repo_url,cover_image,owner_id) VALUES($1,$2,$3,$4,$5,$6,$7,'INR',$8,$9,$10) RETURNING *`,[b.title.trim(),b.description.trim(),b.long_description||'',Array.isArray(b.tech_stack)?b.tech_stack:[],b.category||'Other',type,type==='sell'?Math.max(0,Number(b.price)||0):0,b.repo_url||null,b.cover_image||null,req.user.sub]);res.status(201).json(rows[0]);
}));
app.patch('/api/projects/:id/archive',auth,wrap(async(req,res)=>{
  if(typeof req.body.is_archived!=='boolean')return res.status(400).json({error:'is_archived must be a boolean'});
  const {rows}=await pool.query(`UPDATE projects p SET is_archived=$1
    WHERE p.id=$2 AND (p.owner_id=$3 OR EXISTS(SELECT 1 FROM users admin WHERE admin.id=$3 AND admin.role='admin'))
    RETURNING p.*`,[req.body.is_archived,req.params.id,req.user.sub]);
  if(rows[0])return res.json(rows[0]);
  const exists=(await pool.query('SELECT 1 FROM projects WHERE id=$1',[req.params.id])).rowCount>0;
  if(!exists)return res.status(404).json({error:'Project not found'});
  return res.status(403).json({error:'Only the project owner or an administrator can archive this project'});
}));
app.delete('/api/projects/:id',auth,wrap(async(req,res)=>{
  try{
    const r=await pool.query('DELETE FROM projects WHERE id=$1 AND owner_id=$2 AND NOT EXISTS(SELECT 1 FROM purchases WHERE project_id=projects.id) RETURNING id',[req.params.id,req.user.sub]);
    if(r.rowCount){res.status(204).end();return}
    const owned=(await pool.query('SELECT id FROM projects WHERE id=$1 AND owner_id=$2',[req.params.id,req.user.sub])).rows[0];
    if(!owned)return res.status(404).json({error:'Project not found or not owned by you'});
    return res.status(409).json({error:'This project has purchase records and cannot be deleted'});
  }catch(e){if(e.code==='23503')return res.status(409).json({error:'This project has purchase records and cannot be deleted'});throw e}
}));

app.post('/api/fork-requests',auth,wrap(async(req,res)=>{const {project_id,message=''}=req.body;const p=(await pool.query('SELECT * FROM projects WHERE id=$1',[project_id])).rows[0];if(!p)return res.status(404).json({error:'Project not found'});if(p.owner_id===req.user.sub)return res.status(400).json({error:'You cannot join your own project'});if(p.is_archived)return res.status(400).json({error:'This project is archived'});if(p.listing_type!=='collaborate')return res.status(400).json({error:'This project is not open for collaboration'});try{const {rows}=await pool.query('INSERT INTO fork_requests(project_id,requester_id,message) VALUES($1,$2,$3) RETURNING *',[project_id,req.user.sub,message]);res.status(201).json(rows[0])}catch(e){if(e.code==='23505')return res.status(409).json({error:'You already requested this project'});throw e}}));
app.put('/api/fork-requests/:id',auth,wrap(async(req,res)=>{const s=req.body.status;if(!['accepted','declined'].includes(s))return res.status(400).json({error:'Invalid status'});const {rows}=await pool.query(`UPDATE fork_requests fr SET status=$1,updated_at=now() FROM projects p WHERE fr.id=$2 AND p.id=fr.project_id AND p.owner_id=$3 RETURNING fr.*`,[s,req.params.id,req.user.sub]);if(!rows[0])return res.status(404).json({error:'Request not found or unauthorized'});res.json(rows[0])}));

app.get('/api/dashboard',auth,wrap(async(req,res)=>{const uid=req.user.sub;const listed=(await pool.query(`SELECT p.*,u.name owner_name,(SELECT COUNT(*)::int FROM purchases pu WHERE pu.project_id=p.id) AS purchase_count FROM projects p JOIN users u ON u.id=p.owner_id WHERE p.owner_id=$1 ORDER BY p.created_at DESC`,[uid])).rows;const incoming=(await pool.query(`SELECT fr.*,p.title project_title,u.name requester_name,u.email requester_email FROM fork_requests fr JOIN projects p ON p.id=fr.project_id JOIN users u ON u.id=fr.requester_id WHERE p.owner_id=$1 ORDER BY fr.created_at DESC`,[uid])).rows;const outgoing=(await pool.query(`SELECT fr.*,p.title project_title,p.repo_url FROM fork_requests fr JOIN projects p ON p.id=fr.project_id WHERE fr.requester_id=$1 ORDER BY fr.created_at DESC`,[uid])).rows;const purchases=(await pool.query(`SELECT pu.*,p.title project_title,p.repo_url FROM purchases pu JOIN projects p ON p.id=pu.project_id WHERE pu.buyer_id=$1 ORDER BY pu.created_at DESC`,[uid])).rows;res.json({listed,incoming_requests:incoming,outgoing_requests:outgoing,joined_projects:outgoing.filter(x=>x.status==='accepted'),purchases})}));

function razorpay(){if(!process.env.RAZORPAY_KEY_ID||!process.env.RAZORPAY_KEY_SECRET)throw Object.assign(new Error('Razorpay is not configured. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.'),{statusCode:503});return new Razorpay({key_id:process.env.RAZORPAY_KEY_ID,key_secret:process.env.RAZORPAY_KEY_SECRET})}
app.post('/api/payments/order',auth,wrap(async(req,res)=>{const {project_id}=req.body;const p=(await pool.query('SELECT * FROM projects WHERE id=$1',[project_id])).rows[0];if(!p)return res.status(404).json({error:'Project not found'});if(p.is_archived)return res.status(400).json({error:'This project is archived'});if(p.listing_type!=='sell')return res.status(400).json({error:'Project is not for sale'});if(p.owner_id===req.user.sub)return res.status(400).json({error:'You cannot buy your own project'});const existing=(await pool.query("SELECT id FROM purchases WHERE project_id=$1 AND buyer_id=$2 AND status='paid'",[project_id,req.user.sub])).rows[0];if(existing)return res.status(409).json({error:'Already purchased'});const rp=razorpay();const order=await rp.orders.create({amount:Math.round(Number(p.price)*100),currency:p.currency||'INR',receipt:`dh_${project_id.slice(0,8)}_${Date.now()}`});await pool.query(`INSERT INTO purchases(project_id,buyer_id,amount,currency,provider_order_id,status) VALUES($1,$2,$3,$4,$5,'pending') ON CONFLICT(project_id,buyer_id) DO UPDATE SET provider_order_id=EXCLUDED.provider_order_id,amount=EXCLUDED.amount,currency=EXCLUDED.currency,status='pending'`,[project_id,req.user.sub,p.price,p.currency||'INR',order.id]);res.json({orderId:order.id,amount:order.amount,currency:order.currency,keyId:process.env.RAZORPAY_KEY_ID})}));
app.post('/api/payments/verify',auth,wrap(async(req,res)=>{const {razorpay_order_id,razorpay_payment_id,razorpay_signature}=req.body;if(typeof razorpay_order_id!=='string'||typeof razorpay_payment_id!=='string'||typeof razorpay_signature!=='string'||!razorpay_order_id||!razorpay_payment_id||!razorpay_signature)return res.status(400).json({error:'Payment verification fields are required'});const expected=crypto.createHmac('sha256',process.env.RAZORPAY_KEY_SECRET).update(`${razorpay_order_id}|${razorpay_payment_id}`).digest();const supplied=Buffer.from(razorpay_signature);if(supplied.length!==expected.length||!crypto.timingSafeEqual(expected,supplied))return res.status(400).json({error:'Invalid payment signature'});const r=await pool.query(`UPDATE purchases SET provider_payment_id=$1,status='paid' WHERE provider_order_id=$2 AND buyer_id=$3 RETURNING *`,[razorpay_payment_id,razorpay_order_id,req.user.sub]);if(!r.rowCount)return res.status(404).json({error:'Payment order not found'});res.json(r.rows[0])}));

app.use(express.static(path.join(__dirname,'../dist')));
app.use((req,res,next)=>{if(req.path.startsWith('/api/'))return res.status(404).json({error:'Not found'});res.sendFile(path.join(__dirname,'../dist/index.html'))});
app.use((err,req,res,next)=>{console.error(err);res.status(err.statusCode||500).json({error:err.statusCode?err.message:'Internal server error'})});

init().then(()=>app.listen(PORT,()=>console.log(`DevHandoff running on http://localhost:${PORT}`))).catch(e=>{console.error('Database init failed',e);process.exit(1)});
