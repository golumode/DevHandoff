require('dotenv').config();
const {pool,init}=require('./db');
(async()=>{
  const email=process.argv[2]?.trim().toLowerCase();
  if(!email){console.error('Usage: node server/promote-admin.js account@example.com');process.exitCode=1;return;}
  try{
    await init();
    const {rows}=await pool.query(`UPDATE users SET role='admin' WHERE email=$1 RETURNING id,name,email,role`,[email]);
    if(!rows[0]){console.error('No account found for that email. Register and sign in to DevHandoff first, then run this command.');process.exitCode=1;return;}
    console.log(`Administrator enabled for ${rows[0].name} (${rows[0].email}). Sign out and sign back in to refresh your session.`);
  }catch(e){console.error('Could not promote account:',e.message);process.exitCode=1;}
  finally{await pool.end();}
})();
