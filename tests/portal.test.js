const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const http = require('node:http');
const bcrypt = require('bcryptjs');
const projectRoot = path.resolve(__dirname,'..');
const testDataDir=fs.mkdtempSync(path.join(os.tmpdir(),`ic-portal-${process.pid}-`));

process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://127.0.0.1:3001';
process.env.DATABASE_PATH = path.join(testDataDir,'test-infinity-creators.db');
process.env.UPLOAD_DIR = path.join(testDataDir,'uploads');
process.env.ALLOW_SANDBOX_PAYMENT_ROUTES = 'true';

const app = require('../src/app');
const { db } = require('../src/db/database');
const { addSlaMinutes, businessMinutesBetween, runSlaSweep } = require('../src/support/sla');

test.after(()=>{
  db.close();
  fs.rmSync(testDataDir,{recursive:true,force:true});
});

test('health endpoint reports connected database and storage', async () => {
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.database, 'connected');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Phase 5 unified identity registration, profile, sessions and suspension', async () => {
  const suffix=`${process.pid}-${Date.now()}`;
  const email=`unified-${suffix}@example.test`;
  const password=`Unified-${suffix}-Password!`;
  const server=app.listen(0);
  await new Promise(resolve=>server.once('listening',resolve));
  const port=server.address().port;
  let cookie='',identityId,recipientId,adminCookie,adminId;
  try{
    const register=await fetch(`http://127.0.0.1:${port}/api/auth/register`,{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({fullName:'Unified Test User',username:`unified-${suffix}`,email,password,confirmPassword:password,phone:'+920000000001',country:'Pakistan',city:'Lahore',accountType:'STUDENT'})
    });
    assert.equal(register.status,201);
    cookie=(register.headers.get('set-cookie')||'').split(';')[0];
    const registered=await register.json();identityId=registered.identityId;
    const recipient=db.prepare('SELECT id FROM recipients WHERE email=?').get(email);recipientId=recipient.id;

    const duplicateEmail=await fetch(`http://127.0.0.1:${port}/api/auth/register`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({fullName:'Duplicate',username:`other-${suffix}`,email,password,confirmPassword:password})});
    assert.equal(duplicateEmail.status,409);
    const duplicateUsername=await fetch(`http://127.0.0.1:${port}/api/auth/register`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({fullName:'Duplicate',username:`unified-${suffix}`,email:`other-${suffix}@example.test`,password,confirmPassword:password})});
    assert.equal(duplicateUsername.status,409);

    const me=await fetch(`http://127.0.0.1:${port}/api/auth/me`,{headers:{Cookie:cookie}});
    assert.equal(me.status,200);
    assert.ok((await me.json()).roles.some(role=>role.name==='CUSTOMER'||role.name==='STUDENT'));

    const csrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:cookie}})).json();
    const profile=await fetch(`http://127.0.0.1:${port}/api/profile`,{
      method:'PUT',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:cookie},
      body:JSON.stringify({fullName:'Unified Test User',phone:'+920000000001',country:'Pakistan',city:'Lahore',biography:'Public test biography',profileVisibility:'PUBLIC'})
    });
    assert.equal(profile.status,200);

    const publicMember=await fetch(`http://127.0.0.1:${port}/api/members/unified-${suffix}`);
    assert.equal(publicMember.status,200);

    const sessions=await fetch(`http://127.0.0.1:${port}/api/account/sessions`,{headers:{Cookie:cookie}});
    assert.equal(sessions.status,200);
    assert.ok((await sessions.json()).sessions.length>=1);

    const role = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
    const adminEmail=`unified-admin-${suffix}@example.test`;
    const adminPassword=`UnifiedAdmin-${suffix}-Password!`;
    const admin=db.prepare(`
      INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
      VALUES (?,?,?, ?,1)
    `).run('Unified Audit Admin',adminEmail,await bcrypt.hash(adminPassword,12),role.id);
    adminId=Number(admin.lastInsertRowid);
    const adminLogin=await fetch(`http://127.0.0.1:${port}/api/admin/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:adminEmail,password:adminPassword})});
    assert.equal(adminLogin.status,200);
    adminCookie=(adminLogin.headers.get('set-cookie')||'').split(';')[0];
    const adminCsrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:adminCookie}})).json();
    const suspend=await fetch(`http://127.0.0.1:${port}/api/admin/users/${identityId}/suspend`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:'{}'});
    assert.equal(suspend.status,200);
    const blockedLogin=await fetch(`http://127.0.0.1:${port}/api/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:email,password})});
    assert.equal(blockedLogin.status,403);
    const restore=await fetch(`http://127.0.0.1:${port}/api/admin/users/${identityId}/restore`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:'{}'});
    assert.equal(restore.status,200);
  }finally{
    await new Promise(resolve=>server.close(resolve));
    if(identityId){
      db.prepare('DELETE FROM unified_notifications WHERE identity_id=?').run(identityId);
      db.prepare('DELETE FROM unified_activity_log WHERE identity_id=?').run(identityId);
      db.prepare('DELETE FROM unified_login_history WHERE identity_id=?').run(identityId);
      db.prepare('DELETE FROM unified_user_preferences WHERE identity_id=?').run(identityId);
      db.prepare('DELETE FROM unified_user_roles WHERE identity_id=?').run(identityId);
      db.prepare('DELETE FROM unified_user_identities WHERE id=?').run(identityId);
    }
    if(recipientId){
      db.prepare('DELETE FROM crm_customer_profiles WHERE recipient_id=?').run(recipientId);
      db.prepare('DELETE FROM academy_notifications WHERE recipient_id=?').run(recipientId);
      db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('recipient',recipientId);
      db.prepare('DELETE FROM recipients WHERE id=?').run(recipientId);
    }
    if(adminId){
      db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('admin',adminId);
      db.prepare('DELETE FROM audit_logs WHERE administrator_id=?').run(adminId);
      db.prepare('DELETE FROM administrators WHERE id=?').run(adminId);
    }
  }
});

test('CRM registration, order, quotation approval and privacy lifecycle', async () => {
  const suffix=`${process.pid}-${Date.now()}`;
  const email=`crm-${suffix}@example.test`;
  const password=`CRM-Password-${suffix}-123456`;
  const adminEmail=`crm-admin-${suffix}@example.test`;
  const server=app.listen(0);
  await new Promise(resolve=>server.once('listening',resolve));
  const port=server.address().port;
  let customerCookie='',adminCookie='',recipientId,orderId,quotationId;
  try{
    const register=await fetch(`http://127.0.0.1:${port}/api/recipient/register`,{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({fullName:'CRM Test Customer',username:`crm-user-${suffix}`,email,password,phone:'+920000000000',country:'Pakistan',city:'Karachi',accountType:'BUSINESS'})
    });
    assert.equal(register.status,201);
    const registered=await register.json();
    customerCookie=(register.headers.get('set-cookie')||'').split(';')[0];
    recipientId=db.prepare('SELECT id FROM recipients WHERE recipient_id=?').get(registered.recipientId).id;
    const csrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:customerCookie}})).json();

    const catalogue=await fetch(`http://127.0.0.1:${port}/api/crm/catalogue`);
    assert.equal(catalogue.status,200);
    assert.ok((await catalogue.json()).services.length>0);

    const orderForm=new FormData();
    orderForm.set('projectTitle','CRM Test Website');
    orderForm.set('projectDescription','A test customer project');
    orderForm.set('customerRequirements','Responsive website');
    orderForm.set('files',new Blob(['%PDF-1.4\n%crm'],{type:'application/pdf'}),'crm-request.pdf');
    const order=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders`,{
      method:'POST',headers:{'X-CSRF-Token':csrf.csrfToken,Cookie:customerCookie},body:orderForm
    });
    assert.equal(order.status,201);
    const created=await order.json();
    orderId=created.orderId;

    const duplicateOrderForm=new FormData();
    duplicateOrderForm.set('projectTitle','CRM Test Website');
    duplicateOrderForm.set('projectDescription','Duplicate attempt');
    const duplicateOrder=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders`,{method:'POST',headers:{'X-CSRF-Token':csrf.csrfToken,Cookie:customerCookie},body:duplicateOrderForm});
    assert.equal(duplicateOrder.status,409);

    const adminPassword=`CRM-Admin-${suffix}-Password!`;
    const role=db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
    const admin=db.prepare(`
      INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
      VALUES (?,?,?, ?,1)
    `).run('CRM Test Admin',adminEmail,await bcrypt.hash(adminPassword,12),role.id);
    const adminLogin=await fetch(`http://127.0.0.1:${port}/api/admin/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:adminEmail,password:adminPassword})});
    assert.equal(adminLogin.status,200);
    adminCookie=(adminLogin.headers.get('set-cookie')||'').split(';')[0];
    const adminCsrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:adminCookie}})).json();

    const quotation=await fetch(`http://127.0.0.1:${port}/api/admin/crm/quotations`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},
      body:JSON.stringify({orderId,status:'PUBLISHED',items:[{description:'Website build',quantity:1,unitPriceMinor:500000}],discountMinor:0,taxMinor:0,estimatedDeliveryDays:14,expiryDate:new Date(Date.now()+86400000).toISOString(),terms:'Test terms'})
    });
    assert.equal(quotation.status,201);
    const quoted=await quotation.json();
    quotationId=quoted.quotationId;

    for(const route of ['/api/admin/crm/overview','/api/admin/crm/customers','/api/admin/crm/catalogue','/api/admin/crm/orders','/api/admin/crm/messages','/api/admin/crm/reports','/api/admin/audit','/api/admin/analytics/overview','/api/admin/analytics/csv?section=organization']){
      const response=await fetch(`http://127.0.0.1:${port}${route}`,{headers:{Cookie:adminCookie}});
      assert.equal(response.status,200,`${route} should be available to an authorized administrator`);
      if(route.includes('/analytics/csv'))assert.equal((response.headers.get('content-type')||'').includes('text/csv'),true);
    }

    const dashboard=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/dashboard`,{headers:{Cookie:customerCookie}});
    assert.equal(dashboard.status,200);
    assert.equal((await dashboard.json()).statistics.totalOrders,1);

    const approve=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/quotations/${quotationId}/decision`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:customerCookie},
      body:JSON.stringify({decision:'APPROVED'})
    });
    assert.equal(approve.status,200);
    assert.equal((await approve.json()).status,'APPROVED');
    const duplicateApproval=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/quotations/${quotationId}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:customerCookie},body:JSON.stringify({decision:'APPROVED'})});
    assert.equal(duplicateApproval.status,409);
    const csrfFailure=await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${orderId}/status`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':'wrong-token',Cookie:adminCookie},body:JSON.stringify({status:'IN_PROGRESS'})});
    assert.equal(csrfFailure.status,403);
    const invalidStatus=await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${orderId}/status`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({status:'NOT_A_STATUS'})});
    assert.equal(invalidStatus.status,400);

    const detail=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders/${orderId}`,{headers:{Cookie:customerCookie}});
    assert.equal(detail.status,200);
    const detailBody=await detail.json();
    assert.ok(detailBody.documents.length>=1);
    const attachmentDownload=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders/${orderId}/documents/${detailBody.documents[0].id}`,{headers:{Cookie:customerCookie}});
    assert.equal(attachmentDownload.status,200);

    const convert=await fetch(`http://127.0.0.1:${port}/api/admin/crm/quotations/${quotationId}/convert`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:'{}'});
    assert.equal(convert.status,201);
    const projectCreate=await convert.json();
    const milestone=await fetch(`http://127.0.0.1:${port}/api/admin/crm/projects/${projectCreate.projectId}/milestones`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({title:'Discovery',sortOrder:10})});
    assert.equal(milestone.status,201);
    const milestoneId=(await milestone.json()).milestoneId;
    const task=await fetch(`http://127.0.0.1:${port}/api/admin/crm/projects/${projectCreate.projectId}/tasks`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({milestoneId,title:'Collect requirements',sortOrder:10})});
    assert.equal(task.status,201);
    const taskId=(await task.json()).taskId;
    const taskStatus=await fetch(`http://127.0.0.1:${port}/api/admin/crm/tasks/${taskId}/status`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({status:'DONE'})});
    assert.equal(taskStatus.status,200);
    const customerMessage=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders/${orderId}/messages`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:customerCookie},body:JSON.stringify({body:'Please review the project requirements.'})});
    assert.equal(customerMessage.status,201);
    const staffMessage=await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${orderId}/messages`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({body:'Requirements received.'})});
    assert.equal(staffMessage.status,201);
    const customerProject=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders/${orderId}`,{headers:{Cookie:customerCookie}});
    assert.equal(customerProject.status,200);
    assert.ok((await customerProject.json()).project);

    const privacy=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders/${orderId}`,{headers:{Cookie:''}});
    assert.equal(privacy.status,401);

    db.prepare('DELETE FROM crm_customer_tags WHERE recipient_id=?').run(recipientId);
    db.prepare('DELETE FROM crm_followups WHERE recipient_id=?').run(recipientId);
    db.prepare('DELETE FROM crm_notes WHERE recipient_id=?').run(recipientId);
    db.prepare('DELETE FROM crm_messages WHERE conversation_id IN (SELECT id FROM crm_conversations WHERE recipient_id=?)').run(recipientId);
    db.prepare('DELETE FROM crm_conversations WHERE recipient_id=?').run(recipientId);
    for(const document of db.prepare('SELECT storage_key FROM crm_customer_documents WHERE recipient_id=?').all(recipientId))fs.rmSync(path.join(projectRoot,'data','crm-uploads',document.storage_key),{force:true});
    db.prepare('DELETE FROM crm_customer_documents WHERE recipient_id=?').run(recipientId);
    db.prepare('DELETE FROM crm_quotation_items WHERE quotation_id=?').run(quotationId);
    db.prepare('DELETE FROM crm_quotation_history WHERE quotation_id=?').run(quotationId);
    db.prepare('DELETE FROM crm_quotations WHERE id=?').run(quotationId);
    db.prepare('DELETE FROM crm_order_status_history WHERE order_id=?').run(orderId);
    db.prepare('DELETE FROM crm_staff_assignment_history WHERE order_id=?').run(orderId);
    db.prepare('DELETE FROM crm_staff_assignments WHERE order_id=?').run(orderId);
    db.prepare('DELETE FROM crm_project_tasks WHERE project_id IN (SELECT id FROM crm_projects WHERE order_id=?)').run(orderId);
    db.prepare('DELETE FROM crm_project_milestones WHERE project_id IN (SELECT id FROM crm_projects WHERE order_id=?)').run(orderId);
    db.prepare('DELETE FROM crm_project_status_history WHERE project_id IN (SELECT id FROM crm_projects WHERE order_id=?)').run(orderId);
    db.prepare('DELETE FROM crm_projects WHERE order_id=?').run(orderId);
    db.prepare('DELETE FROM crm_orders WHERE id=?').run(orderId);
  } finally {
    await new Promise(resolve=>server.close(resolve));
    if(recipientId){
      db.prepare('DELETE FROM crm_messages WHERE conversation_id IN (SELECT id FROM crm_conversations WHERE recipient_id=?)').run(recipientId);
      db.prepare('DELETE FROM crm_conversations WHERE recipient_id=?').run(recipientId);
      for(const document of db.prepare('SELECT storage_key FROM crm_customer_documents WHERE recipient_id=?').all(recipientId))fs.rmSync(path.join(projectRoot,'data','crm-uploads',document.storage_key),{force:true});
      db.prepare('DELETE FROM crm_customer_documents WHERE recipient_id=?').run(recipientId);
      db.prepare('DELETE FROM crm_order_status_history WHERE order_id IN (SELECT id FROM crm_orders WHERE recipient_id=?)').run(recipientId);
      db.prepare('DELETE FROM crm_staff_assignments WHERE order_id IN (SELECT id FROM crm_orders WHERE recipient_id=?)').run(recipientId);
      db.prepare('DELETE FROM crm_project_tasks WHERE project_id IN (SELECT id FROM crm_projects WHERE order_id IN (SELECT id FROM crm_orders WHERE recipient_id=?))').run(recipientId);
      db.prepare('DELETE FROM crm_project_milestones WHERE project_id IN (SELECT id FROM crm_projects WHERE order_id IN (SELECT id FROM crm_orders WHERE recipient_id=?))').run(recipientId);
      db.prepare('DELETE FROM crm_project_status_history WHERE project_id IN (SELECT id FROM crm_projects WHERE order_id IN (SELECT id FROM crm_orders WHERE recipient_id=?))').run(recipientId);
      db.prepare('DELETE FROM crm_projects WHERE order_id IN (SELECT id FROM crm_orders WHERE recipient_id=?)').run(recipientId);
      db.prepare('DELETE FROM crm_quotation_items WHERE quotation_id IN (SELECT id FROM crm_quotations WHERE order_id IN (SELECT id FROM crm_orders WHERE recipient_id=?))').run(recipientId);
      db.prepare('DELETE FROM crm_quotation_history WHERE quotation_id IN (SELECT id FROM crm_quotations WHERE order_id IN (SELECT id FROM crm_orders WHERE recipient_id=?))').run(recipientId);
      db.prepare('DELETE FROM crm_staff_assignment_history WHERE order_id IN (SELECT id FROM crm_orders WHERE recipient_id=? )').run(recipientId);
      db.prepare('DELETE FROM crm_quotations WHERE order_id IN (SELECT id FROM crm_orders WHERE recipient_id=?)').run(recipientId);
      db.prepare('DELETE FROM crm_orders WHERE recipient_id=?').run(recipientId);
    }
    const adminRow=db.prepare('SELECT id FROM administrators WHERE email=?').get(adminEmail);
    if(adminRow){
      db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('admin',adminRow.id);
      db.prepare('DELETE FROM audit_logs WHERE administrator_id=?').run(adminRow.id);
      db.prepare('DELETE FROM administrators WHERE id=?').run(adminRow.id);
    }
    if(recipientId){
      db.prepare('DELETE FROM crm_customer_profiles WHERE recipient_id=?').run(recipientId);
      db.prepare('DELETE FROM academy_notifications WHERE recipient_id=?').run(recipientId);
      db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('recipient',recipientId);
      const identity=db.prepare('SELECT id FROM unified_user_identities WHERE recipient_id=?').get(recipientId);
      if(identity){
        db.prepare('DELETE FROM unified_notifications WHERE identity_id=?').run(identity.id);
        db.prepare('DELETE FROM unified_activity_log WHERE identity_id=?').run(identity.id);
        db.prepare('DELETE FROM unified_login_history WHERE identity_id=?').run(identity.id);
        db.prepare('DELETE FROM unified_user_preferences WHERE identity_id=?').run(identity.id);
        db.prepare('DELETE FROM unified_user_roles WHERE identity_id=?').run(identity.id);
        db.prepare('DELETE FROM unified_user_identities WHERE id=?').run(identity.id);
      }
      db.prepare('DELETE FROM recipients WHERE id=?').run(recipientId);
    }
  }
});

test('unknown public identifier is never verified', async () => {
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'IC-CERT-NOT-REAL' })
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'NOT_FOUND');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('public endpoints hide records not approved for public display', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const role = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const category = db.prepare("SELECT id FROM document_categories WHERE name='Certificate'").get();
  const admin = db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id)
    VALUES (?,?,?,?)
  `).run('Test Admin', `test-${suffix}@example.test`, 'unused-hash', role.id);
  const recipient = db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,public_profile_enabled,public_display_name)
    VALUES (?,?,0,?)
  `).run(`IC-REC-TEST-${suffix}`, 'Private Test Recipient', 'Public Test Name');
  const document = db.prepare(`
    INSERT INTO documents (
      document_id,document_number,verification_code,recipient_id,category_id,title,
      issue_date,status,public_display,qr_payload,created_by
    ) VALUES (?,?,?,?,?,?,?,'ISSUED',0,?,?)
  `).run(
    `IC-CERT-TEST-${suffix}`,
    `TEST-DOC-${suffix}`,
    `TEST-CODE-${suffix}`,
    recipient.lastInsertRowid,
    category.id,
    'Private test credential',
    new Date().toISOString().slice(0, 10),
    `http://localhost/verify/IC-CERT-TEST-${suffix}`,
    admin.lastInsertRowid
  );
  db.prepare('INSERT INTO document_visibility (document_id,show_recipient_name) VALUES (?,0)').run(document.lastInsertRowid);

  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  try {
    const hidden = await fetch(`http://127.0.0.1:${port}/api/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: `IC-CERT-TEST-${suffix}` })
    });
    const hiddenBody = await hidden.json();
    assert.equal(hiddenBody.status, 'NOT_FOUND');
    assert.equal(hiddenBody.data, undefined);

    db.prepare('UPDATE documents SET public_display=1 WHERE id=?').run(document.lastInsertRowid);
    db.prepare('UPDATE recipients SET public_profile_enabled=1 WHERE id=?').run(recipient.lastInsertRowid);

    const recent = await fetch(`http://127.0.0.1:${port}/api/public/recent`);
    const records = (await recent.json()).documents;
    const visible = records.find(record => record.documentId === `IC-CERT-TEST-${suffix}`);
    assert.ok(visible);
    assert.equal(visible.recipientName, null);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.prepare('DELETE FROM verification_attempts WHERE document_id=?').run(document.lastInsertRowid);
    db.prepare('DELETE FROM documents WHERE id=?').run(document.lastInsertRowid);
    db.prepare('DELETE FROM recipients WHERE id=?').run(recipient.lastInsertRowid);
    db.prepare('DELETE FROM administrators WHERE id=?').run(admin.lastInsertRowid);
  }
});

test('public verification reports pending, revoked and expired statuses without private data', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const role = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const category = db.prepare("SELECT id FROM document_categories WHERE name='Certificate'").get();
  const admin = db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id)
    VALUES (?,?,?,?)
  `).run('Status Test Admin', `status-${suffix}@example.test`, 'unused-hash', role.id);
  const recipient = db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,public_profile_enabled)
    VALUES (?,?,1)
  `).run(`IC-REC-STATUS-${suffix}`, 'Status Test Recipient');
  const insertDocument = db.prepare(`
    INSERT INTO documents (
      document_id,document_number,verification_code,recipient_id,category_id,title,
      issue_date,expiry_date,status,public_display,qr_payload,created_by
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  const pending = insertDocument.run(
    `IC-CERT-PENDING-${suffix}`, `PENDING-${suffix}`, `CODE-PENDING-${suffix}`,
    recipient.lastInsertRowid, category.id, 'Private Pending Credential',
    new Date().toISOString().slice(0, 10), null, 'PENDING_APPROVAL',
    1, `http://localhost/verify/IC-CERT-PENDING-${suffix}`, admin.lastInsertRowid
  );
  db.prepare('INSERT INTO document_visibility (document_id,show_recipient_name) VALUES (?,0)').run(pending.lastInsertRowid);
  const revoked = insertDocument.run(
    `IC-CERT-REVOKED-${suffix}`, `REVOKED-${suffix}`, `CODE-REVOKED-${suffix}`,
    recipient.lastInsertRowid, category.id, 'Private Revoked Credential',
    new Date().toISOString().slice(0, 10), null, 'REVOKED',
    1, `http://localhost/verify/IC-CERT-REVOKED-${suffix}`, admin.lastInsertRowid
  );
  db.prepare('INSERT INTO document_visibility (document_id,show_recipient_name) VALUES (?,0)').run(revoked.lastInsertRowid);
  const expired = insertDocument.run(
    `IC-CERT-EXPIRED-${suffix}`, `EXPIRED-${suffix}`, `CODE-EXPIRED-${suffix}`,
    recipient.lastInsertRowid, category.id, 'Private Expired Credential',
    '2020-01-01', '2020-01-31', 'ISSUED',
    1, `http://localhost/verify/IC-CERT-EXPIRED-${suffix}`, admin.lastInsertRowid
  );
  db.prepare('INSERT INTO document_visibility (document_id,show_recipient_name) VALUES (?,0)').run(expired.lastInsertRowid);

  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  try {
    for (const [identifier, expected] of [
      [`IC-CERT-PENDING-${suffix}`, 'PENDING_APPROVAL'],
      [`IC-CERT-REVOKED-${suffix}`, 'REVOKED'],
      [`IC-CERT-EXPIRED-${suffix}`, 'EXPIRED']
    ]) {
      const response = await fetch(`http://127.0.0.1:${port}/api/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier })
      });
      const body = await response.json();
      assert.equal(body.status, expected);
      assert.equal(body.data, undefined);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.prepare("DELETE FROM verification_attempts WHERE query_value LIKE ?").run(`%${suffix}%`);
    db.prepare("DELETE FROM document_visibility WHERE document_id IN (SELECT id FROM documents WHERE document_id LIKE ?)").run(`%${suffix}%`);
    db.prepare("DELETE FROM documents WHERE document_id LIKE ?").run(`%${suffix}%`);
    db.prepare('DELETE FROM recipients WHERE recipient_id=?').run(`IC-REC-STATUS-${suffix}`);
    db.prepare('DELETE FROM administrators WHERE email=?').run(`status-${suffix}@example.test`);
  }
});

test('administrator login accepts normalized email and rejects incorrect credentials', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const email = `admin-login-${suffix}@example.test`;
  const password = `Private-Test-${suffix}-Password!`;
  const role = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const passwordHash = await bcrypt.hash(password, 12);
  assert.ok(passwordHash.startsWith('$2'));
  const admin = db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?,?,?, ?,1)
  `).run('Login Test Admin', email, passwordHash, role.id);

  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  let sessionCookie = '';
  try {
    const wrong = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.toUpperCase(), password: 'wrong-password' })
    });
    assert.equal(wrong.status, 401);

    const correct = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `  ${email.toUpperCase()}  `, password })
    });
    assert.equal(correct.status, 200);
    const loginBody = await correct.json();
    assert.ok(loginBody.csrfToken);
    const setCookie = correct.headers.get('set-cookie') || '';
    sessionCookie = setCookie.split(';')[0];
    assert.match(sessionCookie, /^ic_session=/);

    const me = await fetch(`http://127.0.0.1:${port}/api/admin/me`, {
      headers: { Cookie: sessionCookie }
    });
    assert.equal(me.status, 200);
    const meBody = await me.json();
    assert.equal(meBody.administrator.role_name, 'SUPER_ADMIN');

    const dashboard = await fetch(`http://127.0.0.1:${port}/api/admin/dashboard`, {
      headers: { Cookie: sessionCookie }
    });
    assert.equal(dashboard.status, 200);
    const dashboardBody = await dashboard.json();
    assert.equal(typeof dashboardBody.recipients, 'number');
    assert.equal(typeof dashboardBody.documents, 'number');
    assert.equal(typeof dashboardBody.verified, 'number');
    assert.ok(Array.isArray(dashboardBody.recentAudit));
    assert.ok(Array.isArray(dashboardBody.issuanceTrend));
    assert.ok(Array.isArray(dashboardBody.verificationTrend));

    const unauthorized = await fetch(`http://127.0.0.1:${port}/api/admin/dashboard`);
    assert.equal(unauthorized.status, 401);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('admin', Number(admin.lastInsertRowid));
    db.prepare('DELETE FROM audit_logs WHERE entity_id=?').run(String(admin.lastInsertRowid));
    db.prepare('DELETE FROM administrators WHERE id=?').run(Number(admin.lastInsertRowid));
  }
});

test('administrator new-tab login has loading, success, fallback and duplicate-tab safeguards', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(projectRoot, 'public', 'assets', 'js', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(projectRoot, 'public', 'admin.html'), 'utf8');
  assert.match(source, /window\.open\('about:blank', '_blank'\)/);
  assert.match(source, /Administrator login successful\. Dashboard opened in a new tab\./);
  assert.match(source, /browser blocked the new tab/);
  assert.match(source, /let dashboardTab = null/);
  assert.match(source, /dashboardWindow !== window/);
  assert.match(source, /dashboardWindow\.location\.replace\('\/admin'\)/);
  assert.match(html, /id="adminLoginSubmit"/);
  assert.match(html, /id="adminStatus"/);
});

test('administrator login rejects missing, non-admin and incorrect credentials', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const role = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const password = `Tab-Test-${suffix}-Password!`;
  const adminId = Number(db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?, ?, ?, ?, 1)
  `).run('New Tab Admin', `new-tab-${suffix}@example.test`, await bcrypt.hash(password, 12), role.id).lastInsertRowid);
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  try {
    const missing = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: '', password: '' })
    });
    assert.equal(missing.status, 401);
    const wrong = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `new-tab-${suffix}@example.test`, password: 'wrong-password' })
    });
    assert.equal(wrong.status, 401);
    const recipientId = Number(db.prepare(`
      INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
      VALUES (?, ?, ?, ?, 0)
    `).run(`IC-NONADMIN-${suffix}`, 'Non Administrator', `non-admin-${suffix}@example.test`, await bcrypt.hash('NonAdminPassword!', 10)).lastInsertRowid);
    const nonAdmin = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `non-admin-${suffix}@example.test`, password: 'NonAdminPassword!' })
    });
    assert.equal(nonAdmin.status, 401);
    db.prepare('DELETE FROM recipients WHERE id=?').run(recipientId);
    const correct = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `new-tab-${suffix}@example.test`, password })
    });
    assert.equal(correct.status, 200);
    const cookie = (correct.headers.get('set-cookie') || '').split(';')[0];
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/me`, { headers: { Cookie: cookie } })).status, 200);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('admin', adminId);
    db.prepare('DELETE FROM administrators WHERE id=?').run(adminId);
  }
});

test('administrator login lockout can recover after expiry or safe database reset', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const email = `lockout-${suffix}@example.test`;
  const password = `Lockout-Test-${suffix}-Password!`;
  const role = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const admin = db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?,?,?, ?,1)
  `).run('Lockout Test Admin', email, await bcrypt.hash(password, 12), role.id);

  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'incorrect-password' })
      });
      assert.equal(response.status, 401);
    }

    const locked = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    assert.equal(locked.status, 429);

    db.prepare('DELETE FROM admin_login_attempts WHERE email=?').run(email);
    const recovered = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    assert.equal(recovered.status, 200);
    const setCookie = recovered.headers.get('set-cookie') || '';
    const me = await fetch(`http://127.0.0.1:${port}/api/admin/me`, {
      headers: { Cookie: setCookie.split(';')[0] }
    });
    assert.equal(me.status, 200);

    db.prepare('INSERT INTO admin_login_attempts (email,attempt_count,lock_until) VALUES (?,?,?)')
      .run(email, 5, new Date(Date.now() - 1000).toISOString());
    const expired = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    assert.equal(expired.status, 200);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('admin', Number(admin.lastInsertRowid));
    db.prepare('DELETE FROM admin_login_attempts WHERE email=?').run(email);
    db.prepare('DELETE FROM audit_logs WHERE entity_id=?').run(String(admin.lastInsertRowid));
    db.prepare('DELETE FROM administrators WHERE id=?').run(Number(admin.lastInsertRowid));
  }
});

test('published Academy courses are live and recipient enrollment is duplicate-safe', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const password = `Academy-Test-${suffix}-Password!`;
  const recipient = db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
    VALUES (?,?,?,?,0)
  `).run(
    `IC-REC-ACADEMY-${suffix}`,
    'Academy Test Student',
    `academy-${suffix}@example.test`,
    await bcrypt.hash(password, 12)
  );

  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  let cookie = '';
  try {
    const catalogue = await fetch(`http://127.0.0.1:${port}/api/academy/courses`);
    assert.equal(catalogue.status, 200);
    const catalogueBody = await catalogue.json();
    assert.ok(catalogueBody.courses.length >= 5);

    const login = await fetch(`http://127.0.0.1:${port}/api/recipient/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `academy-${suffix}@example.test`, password })
    });
    assert.equal(login.status, 200);
    cookie = (login.headers.get('set-cookie') || '').split(';')[0];

    const csrf = await fetch(`http://127.0.0.1:${port}/api/auth/csrf`, {
      headers: { Cookie: cookie }
    });
    assert.equal(csrf.status, 200);
    const csrfBody = await csrf.json();

    const enroll = await fetch(`http://127.0.0.1:${port}/api/recipient/academy/enroll`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfBody.csrfToken,
        Cookie: cookie
      },
      body: JSON.stringify({ courseSlug: 'computer-fundamentals' })
    });
    assert.equal(enroll.status, 201);
    const enrolledBody = await enroll.json();

    const duplicate = await fetch(`http://127.0.0.1:${port}/api/recipient/academy/enroll`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfBody.csrfToken,
        Cookie: cookie
      },
      body: JSON.stringify({ courseSlug: 'computer-fundamentals' })
    });
    assert.equal(duplicate.status, 200);
    assert.equal((await duplicate.json()).enrollmentId, enrolledBody.enrollmentId);

    const dashboard = await fetch(`http://127.0.0.1:${port}/api/recipient/academy`, {
      headers: { Cookie: cookie }
    });
    assert.equal(dashboard.status, 200);
    const dashboardBody = await dashboard.json();
    assert.equal(dashboardBody.enrollments.length, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.prepare("DELETE FROM academy_enrollments WHERE recipient_id=?").run(recipient.lastInsertRowid);
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('recipient', Number(recipient.lastInsertRowid));
    db.prepare('DELETE FROM recipients WHERE id=?').run(Number(recipient.lastInsertRowid));
  }
});

test('Phase 8 support ticket ownership, agent reply, internal privacy and rating', async () => {
  const suffix=`${process.pid}-${Date.now()}`;
  const password=`Support-${suffix}-Password!`;
  const recipient=db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
    VALUES (?,?,?,?,0)
  `).run(`IC-REC-SUPPORT-${suffix}`,'Support Test Customer',`support-${suffix}@example.test`,await bcrypt.hash(password,12));
  const identity=db.prepare(`
    INSERT INTO unified_user_identities (username,normalized_email,recipient_id,full_name,account_status,profile_visibility)
    VALUES (?, ?, ?, ?, 'ACTIVE', 'PRIVATE')
  `).run(`support-${suffix}`,`support-${suffix}@example.test`,Number(recipient.lastInsertRowid),'Support Test Customer');
  const identityId=Number(identity.lastInsertRowid);
  const role=db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const adminEmail=`support-admin-${suffix}@example.test`;
  const adminPassword=`SupportAdmin-${suffix}-Password!`;
  const admin=db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?,?,?, ?,1)
  `).run('Support Audit Admin',adminEmail,await bcrypt.hash(adminPassword,12),role.id);
  const server=app.listen(0);
  await new Promise(resolve=>server.once('listening',resolve));
  const port=server.address().port;
  let ticketId,adminCookie,customerCookie;
  try{
    const login=await fetch(`http://127.0.0.1:${port}/api/recipient/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:`support-${suffix}@example.test`,password})});
    assert.equal(login.status,200);
    customerCookie=(login.headers.get('set-cookie')||'').split(';')[0];
    const customerCsrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:customerCookie}})).json();
    const ticket=await fetch(`http://127.0.0.1:${port}/api/support/tickets`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerCsrf.csrfToken,Cookie:customerCookie},body:JSON.stringify({subject:'Support audit ticket',description:'Test support ownership and replies.',category:'TECHNICAL PROBLEM',priority:'HIGH',duplicateKey:`support-audit-${suffix}`})});
    assert.equal(ticket.status,201);
    ticketId=(await ticket.json()).ticketId;
    const duplicate=await fetch(`http://127.0.0.1:${port}/api/support/tickets`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerCsrf.csrfToken,Cookie:customerCookie},body:JSON.stringify({subject:'Support audit ticket',description:'Test support ownership and replies.',category:'TECHNICAL PROBLEM',priority:'HIGH',duplicateKey:`support-audit-${suffix}`})});
    assert.equal(duplicate.status,409);

    const detail=await fetch(`http://127.0.0.1:${port}/api/support/tickets/${ticketId}`,{headers:{Cookie:customerCookie}});
    assert.equal(detail.status,200);

    const adminLogin=await fetch(`http://127.0.0.1:${port}/api/admin/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:adminEmail,password:adminPassword})});
    assert.equal(adminLogin.status,200);
    adminCookie=(adminLogin.headers.get('set-cookie')||'').split(';')[0];
    const adminCsrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:adminCookie}})).json();

    const internal=await fetch(`http://127.0.0.1:${port}/api/admin/support/tickets/${ticketId}/internal-notes`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({note:'Private staff audit note'})});
    assert.equal(internal.status,201);
    const customerDetail=await fetch(`http://127.0.0.1:${port}/api/support/tickets/${ticketId}`,{headers:{Cookie:customerCookie}});
    assert.equal(customerDetail.status,200);
    assert.equal((await customerDetail.json()).messages.some(message=>message.message==='Private staff audit note'),false);

    const reply=await fetch(`http://127.0.0.1:${port}/api/admin/support/tickets/${ticketId}/reply`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({message:'The support team is reviewing this issue.'})});
    assert.equal(reply.status,201);
    const statusUpdate=await fetch(`http://127.0.0.1:${port}/api/admin/support/tickets/${ticketId}/status`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({status:'RESOLVED',comment:'Audit resolution'})});
    assert.equal(statusUpdate.status,200);

    const rating=await fetch(`http://127.0.0.1:${port}/api/support/tickets/${ticketId}/rating`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerCsrf.csrfToken,Cookie:customerCookie},body:JSON.stringify({rating:5,comment:'Resolved successfully'})});
    assert.equal(rating.status,201);
  }finally{
    await new Promise(resolve=>server.close(resolve));
  }
});

test('Phase 7 finance ledger, invoice, payment and refund lifecycle', async () => {
  const suffix=`${process.pid}-${Date.now()}`;
  const role=db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const adminEmail=`finance-admin-${suffix}@example.test`;
  const adminPassword=`Finance-${suffix}-Password!`;
  const admin=db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?,?,?, ?,1)
  `).run('Finance Audit Admin',adminEmail,await bcrypt.hash(adminPassword,12),role.id);
  const recipient=db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
    VALUES (?,?,?,?,0)
  `).run(`IC-REC-FINANCE-${suffix}`,'Finance Test Customer',`finance-${suffix}@example.test`,await bcrypt.hash(`Customer-${suffix}-Password!`,12));
  const server=app.listen(0);
  await new Promise(resolve=>server.once('listening',resolve));
  const port=server.address().port;
  let adminCookie='',customerCookie='',invoiceId,paymentId,refundId,journalId,expenseId,budgetId;
  try{
    const login=await fetch(`http://127.0.0.1:${port}/api/admin/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:adminEmail,password:adminPassword})});
    assert.equal(login.status,200);
    adminCookie=(login.headers.get('set-cookie')||'').split(';')[0];
    const csrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:adminCookie}})).json();
    const accounts=await fetch(`http://127.0.0.1:${port}/api/admin/finance/accounts`,{headers:{Cookie:adminCookie}});
    assert.equal(accounts.status,200);
    const accountBody=await accounts.json();
    const cash=accountBody.accounts.find(account=>account.code==='1000');
    const revenue=accountBody.accounts.find(account=>account.code==='4000');
    assert.ok(cash&&revenue);

    const unbalanced=await fetch(`http://127.0.0.1:${port}/api/admin/finance/journals`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({description:'Unbalanced audit',post:true,sourceReference:`audit-unbalanced-${suffix}`,lines:[{accountId:cash.id,debitMinor:1000,creditMinor:0},{accountId:revenue.id,debitMinor:0,creditMinor:500}]})});
    assert.equal(unbalanced.status,400);

    const balanced=await fetch(`http://127.0.0.1:${port}/api/admin/finance/journals`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({description:'Balanced audit',post:true,sourceType:'AUDIT',sourceReference:`audit-balanced-${suffix}`,lines:[{accountId:cash.id,debitMinor:1000,creditMinor:0},{accountId:revenue.id,debitMinor:0,creditMinor:1000}]})});
    assert.equal(balanced.status,201);
    const balancedBody=await balanced.json();journalId=balancedBody.entryId;

    const duplicateJournal=await fetch(`http://127.0.0.1:${port}/api/admin/finance/journals`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({description:'Duplicate source',post:true,sourceType:'AUDIT',sourceReference:`audit-balanced-${suffix}`,lines:[{accountId:cash.id,debitMinor:100,creditMinor:0},{accountId:revenue.id,debitMinor:0,creditMinor:100}]})});
    assert.equal(duplicateJournal.status,409);

    const invoice=await fetch(`http://127.0.0.1:${port}/api/admin/finance/invoices`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({recipientId:Number(recipient.lastInsertRowid),status:'ISSUED',currency:'PKR',items:[{description:'Test service',quantity:1,unitPriceMinor:50000,discountMinor:0,taxMinor:0}]})});
    assert.equal(invoice.status,201);
    const invoiceBody=await invoice.json();invoiceId=invoiceBody.invoiceId;

    const payment=await fetch(`http://127.0.0.1:${port}/api/admin/finance/payments`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({recipientId:Number(recipient.lastInsertRowid),invoiceId,amountMinor:20000,currency:'PKR',paymentMethod:'BANK_TRANSFER',sourceReference:`finance-source-${suffix}`,testMode:false})});
    assert.equal(payment.status,201);
    const paymentBody=await payment.json();paymentId=paymentBody.paymentId;
    const confirm=await fetch(`http://127.0.0.1:${port}/api/admin/finance/payments/${paymentId}/confirm`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:'{}'});
    assert.equal(confirm.status,200);
    const duplicateConfirm=await fetch(`http://127.0.0.1:${port}/api/admin/finance/payments/${paymentId}/confirm`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:'{}'});
    assert.equal(duplicateConfirm.status,200);
    assert.equal((await duplicateConfirm.json()).duplicate,true);

    const overRefund=await fetch(`http://127.0.0.1:${port}/api/admin/finance/refunds`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({paymentId,amountMinor:30000,reason:'Over refund test'})});
    assert.equal(overRefund.status,400);
    const refund=await fetch(`http://127.0.0.1:${port}/api/admin/finance/refunds`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({paymentId,amountMinor:5000,reason:'Audit refund'})});
    assert.equal(refund.status,201);
    refundId=(await refund.json()).refundId;
    const refundDecision=await fetch(`http://127.0.0.1:${port}/api/admin/finance/refunds/${refundId}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({decision:'APPROVED',reason:'Approved audit refund'})});
    assert.equal(refundDecision.status,200);
    const refundProcess=await fetch(`http://127.0.0.1:${port}/api/admin/finance/refunds/${refundId}/process`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({providerReference:`finance-refund-test-${suffix}`})});
    assert.equal(refundProcess.status,200);
    const duplicateRefundProcess=await fetch(`http://127.0.0.1:${port}/api/admin/finance/refunds/${refundId}/process`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:'{}'});
    assert.equal(duplicateRefundProcess.status,200);

    const department=db.prepare("SELECT id FROM unified_departments WHERE name='Accounting'").get();
    const budget=await fetch(`http://127.0.0.1:${port}/api/admin/finance/budgets`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({departmentId:department.id,name:`Audit Budget ${suffix}`,periodType:'ANNUAL',startsAt:'2026-01-01',endsAt:'2026-12-31',totalMinor:100000,currency:'PKR',allocations:[{category:'Software',amountMinor:25000}]})});
    assert.equal(budget.status,201);
    budgetId=(await budget.json()).budgetId;
    const budgetApproval=await fetch(`http://127.0.0.1:${port}/api/admin/finance/budgets/${budgetId}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({decision:'APPROVED',comment:'Approved audit budget'})});
    assert.equal(budgetApproval.status,200);

    const expense=await fetch(`http://127.0.0.1:${port}/api/admin/finance/expenses`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({category:'Software',vendor:'Test Vendor',amountMinor:10000,currency:'PKR',expenseDate:new Date().toISOString().slice(0,10)})});
    assert.equal(expense.status,201);
    expenseId=(await expense.json()).expenseId;

    for(const route of ['/api/admin/finance/overview','/api/admin/finance/invoices','/api/admin/finance/payments','/api/admin/finance/expenses','/api/admin/finance/budgets','/api/admin/finance/payroll']){
      const response=await fetch(`http://127.0.0.1:${port}${route}`,{headers:{Cookie:adminCookie}});
      assert.equal(response.status,200,`${route} should be available to an authorized administrator`);
    }
    const trial=await fetch(`http://127.0.0.1:${port}/api/admin/finance/reports/trial-balance`,{headers:{Cookie:adminCookie}});
    assert.equal(trial.status,200);
    const payroll=await fetch(`http://127.0.0.1:${port}/api/admin/finance/payroll`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({employeeId:-1,grossMinor:100000,deductionsMinor:10000,bonusesMinor:5000,periodStartsAt:'2026-01-01',periodEndsAt:'2026-01-31',currency:'PKR'})});
    assert.equal(payroll.status,400);
  }finally{
    await new Promise(resolve=>server.close(resolve));
    const safe=(fn)=>{try{fn()}catch(_){}};
    safe(()=>{
      const entries=db.prepare("SELECT id FROM finance_journal_entries WHERE source_reference IN (?, ?, ?)").all(
        invoiceId?`invoice-${invoiceId}`:'',paymentId?`finance-payment-${paymentId}`:'',refundId?`finance-refund-${refundId}`:'');
      for(const entry of entries){db.prepare('DELETE FROM finance_journal_lines WHERE entry_id=?').run(entry.id);db.prepare('DELETE FROM finance_journal_entries WHERE id=?').run(entry.id);}
    });
    safe(()=>{if(refundId){db.prepare('DELETE FROM finance_refund_history WHERE refund_id=?').run(refundId);db.prepare('DELETE FROM finance_refunds WHERE id=?').run(refundId)}});
    safe(()=>{if(paymentId)db.prepare('DELETE FROM finance_payments WHERE id=?').run(paymentId)});
    safe(()=>{if(invoiceId)db.prepare('DELETE FROM finance_credit_notes WHERE invoice_id=?').run(invoiceId)});
    safe(()=>{if(invoiceId)db.prepare('DELETE FROM finance_invoice_items WHERE invoice_id=?').run(invoiceId)});
    safe(()=>{if(invoiceId)db.prepare('DELETE FROM finance_invoices WHERE id=?').run(invoiceId)});
    safe(()=>{if(expenseId)db.prepare('DELETE FROM finance_expense_history WHERE expense_id=?').run(expenseId)});
    safe(()=>{if(expenseId)db.prepare('DELETE FROM finance_expenses WHERE id=?').run(expenseId)});
    safe(()=>{if(budgetId){db.prepare('DELETE FROM finance_budget_allocations WHERE budget_id=?').run(budgetId);db.prepare('DELETE FROM finance_budget_history WHERE budget_id=?').run(budgetId);db.prepare('DELETE FROM finance_budgets WHERE id=?').run(budgetId)}});
    safe(()=>{if(journalId){db.prepare('DELETE FROM finance_journal_lines WHERE entry_id=?').run(journalId);db.prepare('DELETE FROM finance_journal_entries WHERE id=?').run(journalId)}});
    safe(()=>db.prepare("DELETE FROM finance_journal_lines WHERE entry_id IN (SELECT id FROM finance_journal_entries WHERE source_reference LIKE 'audit-%')"));
    safe(()=>db.prepare("DELETE FROM finance_journal_entries WHERE source_reference LIKE 'audit-%'"));
    safe(()=>db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('admin',Number(admin.lastInsertRowid)));
    safe(()=>db.prepare('DELETE FROM audit_logs WHERE administrator_id=?').run(Number(admin.lastInsertRowid)));
    safe(()=>db.prepare('DELETE FROM administrators WHERE id=?').run(Number(admin.lastInsertRowid)));
    safe(()=>db.prepare('DELETE FROM recipients WHERE id=?').run(Number(recipient.lastInsertRowid)));
  }
});

test('Phase 6 organization departments, staff, leave and task boundaries', async () => {
  const suffix=`${process.pid}-${Date.now()}`;
  const role=db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const adminEmail=`org-admin-${suffix}@example.test`;
  const adminPassword=`OrgAdmin-${suffix}-Password!`;
  const admin=db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?,?,?, ?,1)
  `).run('Organization Audit Admin',adminEmail,await bcrypt.hash(adminPassword,12),role.id);
  const recipient=db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
    VALUES (?,?,?,?,0)
  `).run(`IC-REC-ORG-${suffix}`,'Organization Test Employee',`org-${suffix}@example.test`,await bcrypt.hash(`Org-${suffix}-Password!`,12));
  let identity=db.prepare('SELECT id FROM unified_user_identities WHERE recipient_id=?').get(Number(recipient.lastInsertRowid));
  if(!identity){
    const result=db.prepare(`
      INSERT INTO unified_user_identities (username,normalized_email,recipient_id,full_name,account_status,profile_completion_percent)
      VALUES (?, ?, ?, ?, 'ACTIVE', 50)
    `).run(`org-${suffix}`,`org-${suffix}@example.test`,Number(recipient.lastInsertRowid),'Organization Test Employee');
    identity={id:Number(result.lastInsertRowid)};
  }
  const server=app.listen(0);
  await new Promise(resolve=>server.once('listening',resolve));
  const port=server.address().port;
  let departmentId,positionId,employeeId,taskId,leaveId,adminCookie='';
  try{
    const adminLogin=await fetch(`http://127.0.0.1:${port}/api/admin/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:adminEmail,password:adminPassword})});
    assert.equal(adminLogin.status,200);
    adminCookie=(adminLogin.headers.get('set-cookie')||'').split(';')[0];
    const csrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:adminCookie}})).json();

    const department=await fetch(`http://127.0.0.1:${port}/api/admin/organization/departments`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({name:`Audit Department ${suffix}`,departmentCode:`AUDIT-${suffix}`,status:'ACTIVE',objectives:'Audit department'})});
    if(department.status!==201)console.error('Department response',department.status,await department.clone().text());
    assert.equal(department.status,201);
    departmentId=(await department.json()).departmentId;

    const duplicate=await fetch(`http://127.0.0.1:${port}/api/admin/organization/departments`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({name:`Audit Department ${suffix}`})});
    assert.equal(duplicate.status,409);

    const position=await fetch(`http://127.0.0.1:${port}/api/admin/organization/positions`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({title:`Audit Specialist ${suffix}`,departmentId,description:'Audit test position'})});
    assert.equal(position.status,201);
    positionId=(await position.json()).positionId;

    const employee=await fetch(`http://127.0.0.1:${port}/api/admin/organization/staff`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({identityId:identity.id,departmentId,positionId,employmentType:'FULL_TIME',employmentStatus:'ACTIVE',joiningDate:new Date().toISOString().slice(0,10)})});
    if(employee.status!==201)console.error('Organization employee response',employee.status,await employee.clone().text());
    assert.equal(employee.status,201);
    employeeId=(await employee.json()).employeeId;

    const unauthorized=await fetch(`http://127.0.0.1:${port}/api/admin/organization/departments/${departmentId}`,{method:'PUT',headers:{'Content-Type':'application/json','X-CSRF-Token':'wrong',Cookie:''},body:JSON.stringify({name:'Unauthorized'})});
    assert.equal(unauthorized.status,401);

    const task=await fetch(`http://127.0.0.1:${port}/api/admin/organization/tasks`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({title:'Audit Organization Task',departmentId,assignedIdentityId:identity.id,priority:'HIGH',status:'TO_DO'})});
    assert.equal(task.status,201);
    taskId=(await task.json()).taskId;
    for(const route of ['/api/admin/organization','/api/admin/organization/departments','/api/admin/organization/positions','/api/admin/organization/staff','/api/admin/organization/tasks','/api/organization/approvals','/api/organization/documents','/api/organization/meetings']){
      const response=await fetch(`http://127.0.0.1:${port}${route}`,{headers:{Cookie:adminCookie}});
      assert.equal(response.status,200,`${route} should be available to an authorized administrator`);
    }

    const studentLogin=await fetch(`http://127.0.0.1:${port}/api/recipient/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:`org-${suffix}@example.test`,password:`Org-${suffix}-Password!`})});
    assert.equal(studentLogin.status,200);
    const studentCookie=(studentLogin.headers.get('set-cookie')||'').split(';')[0];
    const studentCsrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:studentCookie}})).json();
    const leave=await fetch(`http://127.0.0.1:${port}/api/organization/leave`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':studentCsrf.csrfToken,Cookie:studentCookie},body:JSON.stringify({leaveCategory:'ANNUAL',startDate:new Date(Date.now()+86400000).toISOString().slice(0,10),endDate:new Date(Date.now()+172800000).toISOString().slice(0,10),reason:'Audit leave'})});
    assert.equal(leave.status,201);
    const leaveBody=await leave.json();
    leaveId=leaveBody.leaveId;
  }finally{
    await new Promise(resolve=>server.close(resolve));
    const safe=(fn)=>{try{fn()}catch(_){}};
    safe(()=>{if(taskId)db.prepare('DELETE FROM organization_task_history WHERE task_id=?').run(taskId)});
    safe(()=>{if(taskId)db.prepare('DELETE FROM organization_tasks WHERE id=?').run(taskId)});
    safe(()=>{if(leaveId)db.prepare('DELETE FROM organization_leave_requests WHERE id=?').run(leaveId)});
    safe(()=>{if(employeeId)db.prepare('DELETE FROM organization_employee_history WHERE employee_id=?').run(employeeId)});
    safe(()=>{if(employeeId)db.prepare('DELETE FROM organization_employees WHERE id=?').run(employeeId)});
    safe(()=>{if(identity)db.prepare('DELETE FROM unified_department_memberships WHERE identity_id=?').run(identity.id)});
    safe(()=>{if(identity)db.prepare('DELETE FROM unified_user_roles WHERE identity_id=?').run(identity.id)});
    safe(()=>{if(identity)db.prepare('DELETE FROM unified_user_identities WHERE id=?').run(identity.id)});
    safe(()=>{if(positionId)db.prepare('DELETE FROM organization_positions WHERE id=?').run(positionId)});
    safe(()=>{if(departmentId)db.prepare('DELETE FROM unified_departments WHERE id=?').run(departmentId)});
    safe(()=>db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('admin',Number(admin.lastInsertRowid)));
    safe(()=>db.prepare('DELETE FROM audit_logs WHERE administrator_id=?').run(Number(admin.lastInsertRowid)));
    safe(()=>db.prepare('DELETE FROM administrators WHERE id=?').run(Number(admin.lastInsertRowid)));
    safe(()=>db.prepare('DELETE FROM recipients WHERE id=?').run(Number(recipient.lastInsertRowid)));
  }
});

test('Phase 3 audit complete student journey through certificate verification', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const password = `Audit-${suffix}-Password!`;
  const recipient = db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
    VALUES (?,?,?,?,0)
  `).run(`IC-REC-AUDIT-${suffix}`, 'Audit Test Student', `audit-${suffix}@example.test`, await bcrypt.hash(password,12));
  const outsiderPassword = `AuditOutsider-${suffix}-Password!`;
  const outsider = db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
    VALUES (?,?,?,?,0)
  `).run(`IC-REC-AUDIT-OUTSIDER-${suffix}`, 'Audit Outsider Student', `audit-outsider-${suffix}@example.test`, await bcrypt.hash(outsiderPassword,12));
  const course = db.prepare("SELECT id,slug FROM academy_courses WHERE slug='computer-fundamentals'").get();
  const module = db.prepare('SELECT id FROM academy_modules WHERE course_id=? ORDER BY sort_order LIMIT 1').get(course.id);
  const role = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const adminEmail = `audit-admin-${suffix}@example.test`;
  const adminPassword = `AuditAdmin-${suffix}-Password!`;
  const admin = db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?,?,?, ?,1)
  `).run('Audit Test Admin',adminEmail,await bcrypt.hash(adminPassword,12),role.id);
  const server = app.listen(0);
  await new Promise(resolve=>server.once('listening',resolve));
  const port=server.address().port;
  let studentCookie='',outsiderCookie='',adminCookie='',enrollmentId,submissionId,examId,attemptId,certificateId,documentId,uploadedStorageKey;
  const genericDocumentIds=[];
  try {
    const login=await fetch(`http://127.0.0.1:${port}/api/recipient/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:`audit-${suffix}@example.test`,password})});
    assert.equal(login.status,200);
    studentCookie=(login.headers.get('set-cookie')||'').split(';')[0];
    const outsiderLogin=await fetch(`http://127.0.0.1:${port}/api/recipient/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:`audit-outsider-${suffix}@example.test`,password:outsiderPassword})});
    assert.equal(outsiderLogin.status,200);
    outsiderCookie=(outsiderLogin.headers.get('set-cookie')||'').split(';')[0];
    const studentCsrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:studentCookie}})).json();
    const enrol=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/enroll`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':studentCsrf.csrfToken,Cookie:studentCookie},body:JSON.stringify({courseSlug:course.slug})});
    assert.equal(enrol.status,201);
    enrollmentId=db.prepare('SELECT id FROM academy_enrollments WHERE recipient_id=? AND course_id=?').get(Number(recipient.lastInsertRowid),course.id).id;

    const learning=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/courses/${course.slug}/learning`,{headers:{Cookie:studentCookie}});
    assert.equal(learning.status,200);
    const learningBody=await learning.json();
    for(const lesson of learningBody.lessons){
      await fetch(`http://127.0.0.1:${port}/api/recipient/academy/lessons/${lesson.id}/access`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':studentCsrf.csrfToken,Cookie:studentCookie},body:'{}'});
      await fetch(`http://127.0.0.1:${port}/api/recipient/academy/lessons/${lesson.id}/complete`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':studentCsrf.csrfToken,Cookie:studentCookie},body:'{}'});
    }

    const adminLogin=await fetch(`http://127.0.0.1:${port}/api/admin/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:adminEmail,password:adminPassword})});
    assert.equal(adminLogin.status,200);
    adminCookie=(adminLogin.headers.get('set-cookie')||'').split(';')[0];
    const adminCsrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:adminCookie}})).json();
    for(const route of ['/api/admin/support/overview','/api/admin/support/tickets','/api/admin/support/complaints']){
      const response=await fetch(`http://127.0.0.1:${port}${route}`,{headers:{Cookie:adminCookie}});
      assert.equal(response.status,200,`${route} should be available to an authorized administrator`);
    }

    const assignment=await fetch(`http://127.0.0.1:${port}/api/admin/academy/assignments`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({courseId:course.id,moduleId:module.id,title:'Audit Practical',instructions:'Complete the audit practical.',maximumMarks:100,passingMarks:50,status:'PUBLISHED'})});
    assert.equal(assignment.status,201);
    const assignmentId=(await assignment.json()).id;
    const form=new FormData();form.set('responseText','Completed audit practical');form.set('submitFinal','true');
    const submitted=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/assignments/${assignmentId}/submissions`,{method:'POST',headers:{'X-CSRF-Token':studentCsrf.csrfToken,Cookie:studentCookie},body:form});
    assert.equal(submitted.status,201);
    submissionId=(await submitted.json()).submissionId;
    const graded=await fetch(`http://127.0.0.1:${port}/api/admin/academy/submissions/${submissionId}/grade`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({obtainedMarks:90,maximumMarks:100,feedback:'Passed audit grading.',publish:true})});
    assert.equal(graded.status,200);

    const question=await fetch(`http://127.0.0.1:${port}/api/admin/academy/questions`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({courseId:course.id,prompt:'Select 2.',questionType:'MULTIPLE_CHOICE',marks:10,answerKey:['2'],options:[{text:'2',isCorrect:true},{text:'3',isCorrect:false}]})});
    assert.equal(question.status,201);
    const questionId=(await question.json()).questionId;
    const exam=await fetch(`http://127.0.0.1:${port}/api/admin/academy/exams`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({courseId:course.id,title:'Audit Exam',durationMinutes:30,totalMarks:10,passingMarks:6,questionCount:1,attemptsAllowed:2,status:'PUBLISHED',examType:'MIXED'})});
    assert.equal(exam.status,201);
    examId=(await exam.json()).examId;
    const links=await fetch(`http://127.0.0.1:${port}/api/admin/academy/exams/${examId}/questions`,{method:'PUT',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({questions:[{questionId,marks:10}]})});
    assert.equal(links.status,200);
    const publish=await fetch(`http://127.0.0.1:${port}/api/admin/academy/exams/${examId}/status`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({action:'PUBLISH'})});
    assert.equal(publish.status,200);
    const started=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/exams/${examId}/start`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':studentCsrf.csrfToken,Cookie:studentCookie},body:'{}'});
    assert.equal(started.status,201);
    const startBody=await started.json();attemptId=startBody.attemptId;
    await fetch(`http://127.0.0.1:${port}/api/recipient/academy/exam-attempts/${attemptId}/answers`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':studentCsrf.csrfToken,Cookie:studentCookie},body:JSON.stringify({questionId:startBody.questions[0].id,answer:'2'})});
    const examSubmit=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/exam-attempts/${attemptId}/submit`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':studentCsrf.csrfToken,Cookie:studentCookie},body:'{}'});
    assert.equal(examSubmit.status,200);

    const session=await fetch(`http://127.0.0.1:${port}/api/admin/academy/attendance/sessions`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({courseId:course.id,title:'Audit Attendance',startsAt:new Date().toISOString()})});
    assert.equal(session.status,201);
    const sessionId=(await session.json()).sessionId;
    const attendance=await fetch(`http://127.0.0.1:${port}/api/admin/academy/attendance/sessions/${sessionId}/records`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({records:[{enrollmentId,status:'PRESENT'}]})});
    assert.equal(attendance.status,200);

    db.prepare(`
      INSERT INTO academy_enrollment_results (enrollment_id,score,grade,outcome,assessment_summary_json,finalized_by)
      VALUES (?,85,'B','PASS','{}',?)
    `).run(enrollmentId,Number(admin.lastInsertRowid));
    db.prepare(`
      INSERT INTO academy_course_requirements (
        course_id,require_all_lessons,require_exam_pass,require_final_project,
        minimum_approved_assignments,minimum_overall_score,minimum_progress,minimum_attendance,minimum_final_score,updated_by
      ) VALUES (?,1,1,0,1,60,100,100,60,?)
      ON CONFLICT(course_id) DO UPDATE SET
        require_all_lessons=1,require_exam_pass=1,require_final_project=0,
        minimum_approved_assignments=1,minimum_overall_score=60,minimum_progress=100,
        minimum_attendance=100,minimum_final_score=60,updated_by=excluded.updated_by
    `).run(course.id,Number(admin.lastInsertRowid));

    const eligibility=await fetch(`http://127.0.0.1:${port}/api/admin/academy/certificates/eligibility?courseId=${course.id}`,{headers:{Cookie:adminCookie}});
    assert.equal(eligibility.status,200);
    const eligibleBody=await eligibility.json();
    const eligibleRow=eligibleBody.eligibility.find(row=>row.id===enrollmentId);
    assert.ok(eligibleRow);
    assert.equal(eligibleRow.eligible,true,`Eligibility missing: ${(eligibleRow.missing||[]).join('; ')}`);

    const academyPaymentCountBefore=db.prepare('SELECT COUNT(*) AS count FROM academy_payment_orders WHERE recipient_id=?').get(Number(recipient.lastInsertRowid)).count;
    const financePaymentCountBefore=db.prepare('SELECT COUNT(*) AS count FROM finance_payments WHERE recipient_id=?').get(Number(recipient.lastInsertRowid)).count;
    const issue=await fetch(`http://127.0.0.1:${port}/api/admin/academy/certificates/issue`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({enrollmentId,templateName:'DEFAULT'})});
    assert.equal(issue.status,201);
    const issued=await issue.json();certificateId=issued.certificateId;documentId=issued.documentId;
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM academy_payment_orders WHERE recipient_id=?').get(Number(recipient.lastInsertRowid)).count,academyPaymentCountBefore);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM finance_payments WHERE recipient_id=?').get(Number(recipient.lastInsertRowid)).count,financePaymentCountBefore);
    assert.equal(db.prepare('SELECT COUNT(DISTINCT certificate_code) AS count FROM academy_certificate_issuances WHERE certificate_code=?').get(issued.certificateCode).count,1);

    const duplicate=await fetch(`http://127.0.0.1:${port}/api/admin/academy/certificates/issue`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({enrollmentId,templateName:'DEFAULT'})});
    assert.equal(duplicate.status,409);

    const publicVerify=await fetch(`http://127.0.0.1:${port}/api/verify`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identifier:documentId})});
    assert.equal(publicVerify.status,200);
    assert.equal((await publicVerify.json()).status,'VERIFIED');
    const history=await fetch(`http://127.0.0.1:${port}/api/admin/academy/certificates?q=${encodeURIComponent(issued.certificateCode)}`,{headers:{Cookie:adminCookie}});
    assert.equal(history.status,200);
    const historyBody=await history.json();
    assert.equal(historyBody.certificates.length,1);
    assert.ok(historyBody.certificates[0].history.some(event=>event.event_name==='ACADEMY_CERTIFICATE_ISSUED'));
    const adminView=await fetch(`http://127.0.0.1:${port}/api/admin/academy/certificates/${certificateId}/view`,{headers:{Cookie:adminCookie}});
    assert.equal(adminView.status,200);
    assert.match(adminView.headers.get('content-disposition'),/^inline;/);
    assert.equal(Buffer.from(await adminView.arrayBuffer()).subarray(0,4).toString(),'%PDF');
    const adminRegenerate=await fetch(`http://127.0.0.1:${port}/api/admin/academy/certificates/${certificateId}/download`,{headers:{Cookie:adminCookie}});
    assert.equal(adminRegenerate.status,200);
    assert.match(adminRegenerate.headers.get('content-disposition'),/^attachment;/);

    const anonymousWallet=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/certificates`);
    assert.equal(anonymousWallet.status,401);
    const unauthorizedIssue=await fetch(`http://127.0.0.1:${port}/api/admin/academy/certificates/issue`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':studentCsrf.csrfToken,Cookie:studentCookie},body:JSON.stringify({enrollmentId,templateName:'DEFAULT'})});
    assert.equal(unauthorizedIssue.status,401);
    const wallet=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/certificates`,{headers:{Cookie:studentCookie}});
    assert.equal(wallet.status,200);
    assert.ok((await wallet.json()).certificates.some(certificate=>certificate.certificate_code===issued.certificateCode));
    const outsiderWallet=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/certificates`,{headers:{Cookie:outsiderCookie}});
    assert.equal(outsiderWallet.status,200);
    assert.equal((await outsiderWallet.json()).certificates.some(certificate=>certificate.certificate_code===issued.certificateCode),false);
    const studentView=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/certificates/${certificateId}/view`,{headers:{Cookie:studentCookie}});
    assert.equal(studentView.status,200);
    assert.match(studentView.headers.get('content-disposition'),/^inline;/);
    assert.equal(Buffer.from(await studentView.arrayBuffer()).subarray(0,4).toString(),'%PDF');
    for(let attempt=0;attempt<2;attempt++){
      const studentDownload=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/certificates/${certificateId}/download`,{headers:{Cookie:studentCookie}});
      assert.equal(studentDownload.status,200);
      assert.match(studentDownload.headers.get('content-disposition'),/^attachment;/);
      assert.equal(Buffer.from(await studentDownload.arrayBuffer()).subarray(0,4).toString(),'%PDF');
    }
    const privateCertificateView=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/certificates/${certificateId}/view`,{headers:{Cookie:outsiderCookie}});
    assert.equal(privateCertificateView.status,404);

    const categories=db.prepare('SELECT id,name FROM document_categories WHERE is_active=1 ORDER BY id').all();
    assert.ok(categories.length>0);
    for(const category of categories){
      const identifier=`IC-${suffix}-${category.id}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const result=db.prepare(`
        INSERT INTO documents (document_id,document_number,verification_code,recipient_id,category_id,title,issue_date,status,public_display,qr_payload,created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'ISSUED', 1, ?, ?)
      `).run(identifier,`${identifier}-NO`,crypto.randomBytes(16).toString('hex').toUpperCase(),Number(recipient.lastInsertRowid),
        category.id,`${category.name} Test Credential`,new Date().toISOString().slice(0,10),`http://127.0.0.1:${port}/verify/${encodeURIComponent(identifier)}`,Number(admin.lastInsertRowid));
      const genericId=Number(result.lastInsertRowid);
      genericDocumentIds.push(genericId);
      db.prepare('INSERT INTO document_visibility (document_id,show_pdf) VALUES (?,0)').run(genericId);
      const visible=await fetch(`http://127.0.0.1:${port}/api/recipient/documents/${genericId}/file?view=1`,{headers:{Cookie:studentCookie}});
      assert.equal(visible.status,200,`${category.name} should be viewable by its owner`);
      assert.match(visible.headers.get('content-disposition'),/^inline;/);
      assert.equal(Buffer.from(await visible.arrayBuffer()).subarray(0,4).toString(),'%PDF');
      const downloadable=await fetch(`http://127.0.0.1:${port}/api/recipient/documents/${genericId}/file`,{headers:{Cookie:studentCookie}});
      assert.equal(downloadable.status,200,`${category.name} should be downloadable by its owner`);
      assert.match(downloadable.headers.get('content-disposition'),/^attachment;/);
      assert.equal(Buffer.from(await downloadable.arrayBuffer()).subarray(0,4).toString(),'%PDF');
      const secondDownload=await fetch(`http://127.0.0.1:${port}/api/recipient/documents/${genericId}/file`,{headers:{Cookie:studentCookie}});
      assert.equal(secondDownload.status,200,'repeated downloads remain free and available');
      assert.equal(Buffer.from(await secondDownload.arrayBuffer()).subarray(0,4).toString(),'%PDF');
      const privateCredential=await fetch(`http://127.0.0.1:${port}/api/recipient/documents/${genericId}/file`,{headers:{Cookie:outsiderCookie}});
      assert.equal(privateCredential.status,404);
      const verifyCategory=await fetch(`http://127.0.0.1:${port}/api/verify`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identifier})});
      assert.equal(verifyCategory.status,200);
      assert.equal((await verifyCategory.json()).status,'VERIFIED');
    }
    const certificateCategory=categories.find(category=>category.name==='Certificate');
    const invalidDocumentForm=new FormData();
    invalidDocumentForm.set('recipientId',String(Number(recipient.lastInsertRowid)));
    invalidDocumentForm.set('categoryId',String(certificateCategory.id));
    invalidDocumentForm.set('title','Synthetic Uploaded Certificate');
    invalidDocumentForm.set('documentFile',new Blob(['not a PDF'],{type:'application/pdf'}),'invalid.pdf');
    const invalidDocument=await fetch(`http://127.0.0.1:${port}/api/admin/documents`,{
      method:'POST',headers:{'X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:invalidDocumentForm
    });
    assert.equal(invalidDocument.status,400);

    const uploadBytes=Buffer.from('%PDF-1.4\n% synthetic certificate file\n');
    const documentForm=new FormData();
    documentForm.set('recipientId',String(Number(recipient.lastInsertRowid)));
    documentForm.set('categoryId',String(certificateCategory.id));
    documentForm.set('title','Synthetic Uploaded Certificate');
    documentForm.set('publicDisplay','false');
    documentForm.set('documentFile',new Blob([uploadBytes],{type:'application/pdf'}),'synthetic.pdf');
    const createdDocument=await fetch(`http://127.0.0.1:${port}/api/admin/documents`,{
      method:'POST',headers:{'X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:documentForm
    });
    assert.equal(createdDocument.status,201);
    const uploadedDocument=await createdDocument.json();
    const uploadedId=uploadedDocument.id;
    genericDocumentIds.push(uploadedId);
    uploadedStorageKey=db.prepare('SELECT pdf_path FROM documents WHERE id=?').get(uploadedId).pdf_path;
    assert.match(uploadedStorageKey,/^[a-f0-9]{48}\.pdf$/);
    assert.equal(JSON.stringify(uploadedDocument).includes(uploadedStorageKey),false);
    const pendingDownload=await fetch(`http://127.0.0.1:${port}/api/recipient/documents/${uploadedId}/file`,{headers:{Cookie:studentCookie}});
    assert.equal(pendingDownload.status,404);
    const approveUploaded=await fetch(`http://127.0.0.1:${port}/api/admin/documents/${uploadedId}/approve`,{
      method:'POST',headers:{'X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie}
    });
    assert.equal(approveUploaded.status,200);
    const ownerDownload=await fetch(`http://127.0.0.1:${port}/api/recipient/documents/${uploadedId}/file`,{headers:{Cookie:studentCookie}});
    assert.equal(ownerDownload.status,200);
    assert.deepEqual(Buffer.from(await ownerDownload.arrayBuffer()),uploadBytes);
    const outsiderDownload=await fetch(`http://127.0.0.1:${port}/api/recipient/documents/${uploadedId}/file`,{headers:{Cookie:outsiderCookie}});
    assert.equal(outsiderDownload.status,404);
    const genericAdminSearch=await fetch(`http://127.0.0.1:${port}/api/admin/documents?q=${encodeURIComponent(`IC-${suffix}-`)}`,{headers:{Cookie:adminCookie}});
    assert.equal(genericAdminSearch.status,200);
    assert.equal((await genericAdminSearch.json()).documents.length,categories.length);
    const regeneratedGeneric=await fetch(`http://127.0.0.1:${port}/api/admin/documents/${genericDocumentIds[0]}/file?view=1`,{headers:{Cookie:adminCookie}});
    assert.equal(regeneratedGeneric.status,200);
    assert.match(regeneratedGeneric.headers.get('content-disposition'),/^inline;/);

    const revoke=await fetch(`http://127.0.0.1:${port}/api/admin/academy/certificates/${certificateId}/revoke`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({reason:'Audit test revocation'})});
    assert.equal(revoke.status,200);
  } finally {
    await new Promise(resolve=>server.close(resolve));
    try { if (certificateId) db.prepare('DELETE FROM academy_certificate_issuances WHERE id=?').run(certificateId); } catch (_) {}
    if(uploadedStorageKey)fs.rmSync(path.join(process.env.UPLOAD_DIR,'private-documents',uploadedStorageKey),{force:true});
    try {
      if(genericDocumentIds.length){
        const placeholders=genericDocumentIds.map(()=>'?').join(',');
        db.prepare(`DELETE FROM verification_attempts WHERE document_id IN (${placeholders})`).run(...genericDocumentIds);
        db.prepare(`DELETE FROM document_visibility WHERE document_id IN (${placeholders})`).run(...genericDocumentIds);
        db.prepare(`DELETE FROM documents WHERE id IN (${placeholders})`).run(...genericDocumentIds);
      }
      if (documentId) {
        db.prepare('DELETE FROM verification_attempts WHERE document_id IN (SELECT id FROM documents WHERE document_id=?)').run(documentId);
        db.prepare('DELETE FROM document_visibility WHERE document_id IN (SELECT id FROM documents WHERE document_id=?)').run(documentId);
        db.prepare('DELETE FROM document_lifecycle WHERE document_id IN (SELECT id FROM documents WHERE document_id=?)').run(documentId);
        db.prepare('DELETE FROM documents WHERE document_id=?').run(documentId);
      }
    } catch (_) {}
    if (attemptId) {
      db.prepare('DELETE FROM academy_exam_answers WHERE attempt_id=?').run(attemptId);
      db.prepare('DELETE FROM academy_exam_attempts WHERE id=?').run(attemptId);
    }
    if (examId) {
      db.prepare('DELETE FROM academy_exam_questions WHERE exam_id=?').run(examId);
      db.prepare('DELETE FROM academy_exams WHERE id=?').run(examId);
    }
    if (submissionId) {
      db.prepare('DELETE FROM academy_resubmission_requests WHERE submission_id=?').run(submissionId);
      db.prepare('DELETE FROM academy_grading_history WHERE submission_id=?').run(submissionId);
      db.prepare('DELETE FROM academy_assignment_grades WHERE submission_id=?').run(submissionId);
      db.prepare('DELETE FROM academy_submission_versions WHERE submission_id=?').run(submissionId);
      db.prepare('DELETE FROM academy_submission_files WHERE submission_id=?').run(submissionId);
      db.prepare('DELETE FROM academy_submissions WHERE id=?').run(submissionId);
    }
    try { db.prepare('DELETE FROM academy_assignments WHERE course_id=? AND title=?').run(course.id,'Audit Practical'); } catch (_) {}
    try { db.prepare('DELETE FROM academy_attendance WHERE enrollment_id=?').run(enrollmentId||-1); } catch (_) {}
    try { db.prepare('DELETE FROM academy_class_sessions WHERE course_id=? AND title=?').run(course.id,'Audit Attendance'); } catch (_) {}
    try { db.prepare('DELETE FROM academy_course_requirements WHERE course_id=?').run(course.id); } catch (_) {}
    try { db.prepare('DELETE FROM academy_enrollment_results WHERE enrollment_id=?').run(enrollmentId||-1); } catch (_) {}
    try { db.prepare('DELETE FROM academy_eligibility_checks WHERE enrollment_id=?').run(enrollmentId||-1); } catch (_) {}
    try { db.prepare('DELETE FROM academy_question_options WHERE question_id IN (SELECT id FROM academy_question_bank_items WHERE course_id=? AND created_by=?)').run(course.id,Number(admin.lastInsertRowid)); } catch (_) {}
    try { db.prepare('DELETE FROM academy_question_bank_items WHERE course_id=? AND created_by=?').run(course.id,Number(admin.lastInsertRowid)); } catch (_) {}
    try { db.prepare('DELETE FROM academy_lesson_progress WHERE enrollment_id=?').run(enrollmentId||-1); } catch (_) {}
    try { db.prepare('DELETE FROM academy_enrollments WHERE recipient_id=?').run(Number(recipient.lastInsertRowid)); } catch (_) {}
    try { db.prepare('DELETE FROM academy_notifications WHERE recipient_id=?').run(Number(recipient.lastInsertRowid)); } catch (_) {}
    try { db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('recipient',Number(recipient.lastInsertRowid)); } catch (_) {}
    try { db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('recipient',Number(outsider.lastInsertRowid)); } catch (_) {}
    try { db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('admin',Number(admin.lastInsertRowid)); } catch (_) {}
    try { db.prepare('DELETE FROM audit_logs WHERE administrator_id=?').run(Number(admin.lastInsertRowid)); } catch (_) {}
    try { db.prepare('DELETE FROM administrators WHERE id=?').run(Number(admin.lastInsertRowid)); } catch (_) {}
    try { db.prepare('DELETE FROM recipients WHERE id=?').run(Number(recipient.lastInsertRowid)); } catch (_) {}
    try { db.prepare('DELETE FROM recipients WHERE id=?').run(Number(outsider.lastInsertRowid)); } catch (_) {}
  }
});
 
test('master Academy exam, instructor, attendance and sandbox payment lifecycle', async () => {
  const suffix=`${process.pid}-${Date.now()}`;
  const password=`Master-${suffix}-Password!`;
  const recipient=db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
    VALUES (?,?,?,?,0)
  `).run(`IC-REC-MASTER-${suffix}`,'Master Test Student',`master-${suffix}@example.test`,await bcrypt.hash(password,12));
  const category=db.prepare("SELECT id FROM academy_categories WHERE slug='computer-skills'").get();
  const courseSlug=`master-course-${suffix}`;
  const courseResult=db.prepare(`
    INSERT INTO academy_courses (
      category_id,slug,title,description,learning_objectives,difficulty,duration_minutes,
      access_type,price_minor,currency,status,is_featured
    ) VALUES (?, ?, 'Master Test Course', 'Test course', '[]', 'BEGINNER', 60, 'FREE', 0, 'PKR', 'PUBLISHED', 0)
  `  ).run(category.id,courseSlug);
  const course={id:Number(courseResult.lastInsertRowid),slug:courseSlug};
  const moduleId=Number(db.prepare(`
    INSERT INTO academy_modules (course_id,title,description,sort_order,is_published,is_archived)
    VALUES (?, 'Master test module', 'Isolated test lesson container', 10, 1, 0)
  `).run(course.id).lastInsertRowid);
  const lessonId=Number(db.prepare(`
    INSERT INTO academy_lessons (module_id,course_id,title,content,lesson_type,duration_minutes,sort_order,is_published,is_archived)
    VALUES (?, ?, 'Master test lesson', 'Test learning content', 'TEXT', 5, 10, 1, 0)
  `).run(moduleId,course.id).lastInsertRowid);
  const paidSlug=`master-paid-${suffix}`;
  const paidResult=db.prepare(`
    INSERT INTO academy_courses (
      category_id,slug,title,description,learning_objectives,difficulty,duration_minutes,
      access_type,price_minor,currency,status,is_featured
    ) VALUES (?, ?, 'Master Paid Test Course', 'Sandbox payment test course', '[]', 'BEGINNER', 60, 'PAID', 5000, 'PKR', 'PUBLISHED', 0)
  `).run(category.id,paidSlug);
  const paidCourse={id:Number(paidResult.lastInsertRowid),slug:paidSlug};
  const role=db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const adminEmail=`master-admin-${suffix}@example.test`;
  const adminPassword=`MasterAdmin-${suffix}-Password!`;
  const admin=db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?,?,?, ?,1)
  `).run('Master Test Admin',adminEmail,await bcrypt.hash(adminPassword,12),role.id);

  const server=app.listen(0);
  await new Promise(resolve=>server.once('listening',resolve));
  const port=server.address().port;
  let studentCookie='',adminCookie='';
  let examId,attemptId,instructorId,sessionId,orderId;
  try {
    const studentLogin=await fetch(`http://127.0.0.1:${port}/api/recipient/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:`master-${suffix}@example.test`,password})});
    assert.equal(studentLogin.status,200);
    studentCookie=(studentLogin.headers.get('set-cookie')||'').split(';')[0];
    const studentCsrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:studentCookie}})).json();
    const enroll=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/enroll`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':studentCsrf.csrfToken,Cookie:studentCookie},body:JSON.stringify({courseSlug:course.slug})});
    assert.equal(enroll.status,201);
    const enrolled=await enroll.json();
    db.prepare(`
      INSERT INTO academy_lesson_progress (enrollment_id,lesson_id,status,progress_percent,started_at,completed_at)
      VALUES (?, ?, 'COMPLETED', 100, ?, ?)
    `).run(enrolled.enrollmentId,lessonId,new Date().toISOString(),new Date().toISOString());
    db.prepare("UPDATE academy_enrollments SET status='COMPLETED',completed_at=? WHERE id=?")
      .run(new Date().toISOString(),enrolled.enrollmentId);

    const adminLogin=await fetch(`http://127.0.0.1:${port}/api/admin/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:adminEmail,password:adminPassword})});
    assert.equal(adminLogin.status,200);
    adminCookie=(adminLogin.headers.get('set-cookie')||'').split(';')[0];
    const adminCsrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:adminCookie}})).json();

    const question=await fetch(`http://127.0.0.1:${port}/api/admin/academy/questions`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({courseId:course.id,prompt:'Which number follows 1?',questionType:'MULTIPLE_CHOICE',marks:10,difficulty:'BEGINNER',answerKey:['2'],options:[{text:'2',isCorrect:true},{text:'3',isCorrect:false}]})});
    assert.equal(question.status,201);
    const questionId=(await question.json()).questionId;
    const exam=await fetch(`http://127.0.0.1:${port}/api/admin/academy/exams`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({courseId:course.id,title:'Master Fundamentals Exam',durationMinutes:30,totalMarks:10,passingMarks:6,questionCount:1,attemptsAllowed:2,status:'PUBLISHED',examType:'MIXED'})});
    assert.equal(exam.status,201);
    examId=(await exam.json()).examId;
    const questionLinks=await fetch(`http://127.0.0.1:${port}/api/admin/academy/exams/${examId}/questions`,{method:'PUT',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({questions:[{questionId,marks:10}]})});
    assert.equal(questionLinks.status,200);
    const link=await fetch(`http://127.0.0.1:${port}/api/admin/academy/exams/${examId}/status`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({action:'PUBLISH'})});
    assert.equal(link.status,200);

    const start=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/exams/${examId}/start`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':studentCsrf.csrfToken,Cookie:studentCookie},body:'{}'});
    assert.equal(start.status,201);
    const started=await start.json();
    attemptId=started.attemptId;
    assert.ok(started.questions.length);
    const answer=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/exam-attempts/${attemptId}/answers`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':studentCsrf.csrfToken,Cookie:studentCookie},body:JSON.stringify({questionId:started.questions[0].id,answer:'2'})});
    assert.equal(answer.status,200);
    const submitted=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/exam-attempts/${attemptId}/submit`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':studentCsrf.csrfToken,Cookie:studentCookie},body:'{}'});
    assert.equal(submitted.status,200);

    const instructor=await fetch(`http://127.0.0.1:${port}/api/admin/academy/instructors`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({fullName:`Instructor ${suffix}`,email:`instructor-${suffix}@example.test`,password:`Instructor-${suffix}-Password!`,specialization:'Computer Skills'})});
    assert.equal(instructor.status,201);
    instructorId=(await instructor.json()).instructorId;

    const session=await fetch(`http://127.0.0.1:${port}/api/admin/academy/attendance/sessions`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({courseId:course.id,instructorId,title:'Test Class',startsAt:new Date().toISOString(),attendanceMethod:'MANUAL'})});
    assert.equal(session.status,201);
    sessionId=(await session.json()).sessionId;

    const courseRecord=db.prepare('SELECT id FROM academy_enrollments WHERE recipient_id=? AND course_id=?').get(Number(recipient.lastInsertRowid),course.id);
    const attendance=await fetch(`http://127.0.0.1:${port}/api/admin/academy/attendance/sessions/${sessionId}/records`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({records:[{enrollmentId:courseRecord.id,status:'PRESENT'}]})});
    assert.equal(attendance.status,200);

    const checkout=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/checkout`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':studentCsrf.csrfToken,Cookie:studentCookie},body:JSON.stringify({courseId:paidCourse.id,idempotencyKey:`master-${suffix}`})});
    assert.equal(checkout.status,201);
    orderId=(await checkout.json()).orderId;
    const confirm=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/payments/${orderId}/confirm-sandbox`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':studentCsrf.csrfToken,Cookie:studentCookie},body:'{}'});
    assert.equal(confirm.status,200);
  } finally {
    await new Promise(resolve=>server.close(resolve));
    const safeDelete=(label,fn)=>{try{fn()}catch(error){console.error(`Master cleanup failed at ${label}:`,error.message)}};
    safeDelete('session/attendance cleanup',()=>{if(sessionId){db.prepare('DELETE FROM academy_attendance WHERE session_id=?').run(sessionId);db.prepare('DELETE FROM academy_class_sessions WHERE id=?').run(sessionId)}});
    safeDelete('exam cleanup',()=>{if(attemptId){db.prepare('DELETE FROM academy_exam_answers WHERE attempt_id=?').run(attemptId);db.prepare('DELETE FROM academy_exam_attempts WHERE id=?').run(attemptId)}});
    safeDelete('exam definitions cleanup',()=>{if(examId){db.prepare('DELETE FROM academy_exam_questions WHERE exam_id=?').run(examId);db.prepare('DELETE FROM academy_exams WHERE id=?').run(examId)}});
    safeDelete('payment cleanup',()=>{if(orderId)db.prepare('DELETE FROM academy_payment_orders WHERE id=?').run(orderId)});
    const instructorAdmin=instructorId?db.prepare('SELECT administrator_id FROM academy_instructors WHERE id=?').get(instructorId):null;
    safeDelete('instructor cleanup',()=>{db.prepare('DELETE FROM academy_course_instructors WHERE instructor_id=?').run(instructorId||-1);db.prepare('DELETE FROM academy_instructors WHERE id=?').run(instructorId||-1);if(instructorAdmin)db.prepare('DELETE FROM audit_logs WHERE administrator_id=?').run(instructorAdmin.administrator_id)});
    safeDelete('enrollment cleanup',()=>{
      const enrollmentIds=db.prepare('SELECT id FROM academy_enrollments WHERE recipient_id=?').all(Number(recipient.lastInsertRowid)).map(row=>row.id);
      for(const enrollmentId of enrollmentIds){
        db.prepare('DELETE FROM academy_attendance WHERE enrollment_id=?').run(enrollmentId);
        db.prepare('DELETE FROM academy_lesson_progress WHERE enrollment_id=?').run(enrollmentId);
        db.prepare('DELETE FROM academy_enrollment_results WHERE enrollment_id=?').run(enrollmentId);
        db.prepare('DELETE FROM academy_eligibility_checks WHERE enrollment_id=?').run(enrollmentId);
      }
      db.prepare('DELETE FROM academy_enrollments WHERE recipient_id=?').run(Number(recipient.lastInsertRowid));
    });
    safeDelete('notification cleanup',()=>db.prepare('DELETE FROM academy_notifications WHERE recipient_id=?').run(Number(recipient.lastInsertRowid)));
    safeDelete('session cleanup',()=>{db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('recipient',Number(recipient.lastInsertRowid));db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('admin',Number(admin.lastInsertRowid))});
    safeDelete('audit cleanup',()=>db.prepare('DELETE FROM audit_logs WHERE administrator_id=?').run(Number(admin.lastInsertRowid)));
    safeDelete('question cleanup before admin',()=>{db.prepare('DELETE FROM academy_question_options WHERE question_id IN (SELECT id FROM academy_question_bank_items WHERE created_by=?)').run(Number(admin.lastInsertRowid));db.prepare('DELETE FROM academy_question_bank_items WHERE created_by=?').run(Number(admin.lastInsertRowid))});
    safeDelete('administrator cleanup',()=>{db.prepare('DELETE FROM administrators WHERE email LIKE ?').run(`instructor-${suffix}@example.test`);db.prepare('DELETE FROM administrators WHERE id=?').run(Number(admin.lastInsertRowid))});
    safeDelete('payment cleanup',()=>{db.prepare('DELETE FROM academy_payment_refunds WHERE order_id IN (SELECT id FROM academy_payment_orders WHERE recipient_id=?)').run(Number(recipient.lastInsertRowid));db.prepare('DELETE FROM academy_payment_orders WHERE recipient_id=?').run(Number(recipient.lastInsertRowid));db.prepare('DELETE FROM academy_subscriptions WHERE recipient_id=?').run(Number(recipient.lastInsertRowid));db.prepare('DELETE FROM academy_profiles WHERE recipient_id=?').run(Number(recipient.lastInsertRowid))});
    safeDelete('recipient cleanup',()=>db.prepare('DELETE FROM recipients WHERE id=?').run(Number(recipient.lastInsertRowid)));
    safeDelete('question cleanup',()=>{db.prepare('DELETE FROM academy_question_options WHERE question_id IN (SELECT id FROM academy_question_bank_items WHERE course_id=?)').run(course.id);db.prepare('DELETE FROM academy_question_bank_items WHERE course_id=?').run(course.id)});
    safeDelete('test course cleanup',()=>{
      db.prepare('DELETE FROM academy_course_requirements WHERE course_id=?').run(course.id);
      db.prepare('DELETE FROM academy_lessons WHERE course_id=?').run(course.id);
      db.prepare('DELETE FROM academy_modules WHERE course_id=?').run(course.id);
      db.prepare('DELETE FROM academy_courses WHERE id=?').run(course.id);
    });
    safeDelete('paid course cleanup',()=>{db.prepare('DELETE FROM academy_enrollments WHERE course_id=?').run(paidCourse.id);db.prepare('DELETE FROM academy_payment_orders WHERE course_id=?').run(paidCourse.id);db.prepare('DELETE FROM academy_courses WHERE id=?').run(paidCourse.id)});
  }
});

test('assignment lifecycle supports submission, grading, resubmission and server-side statistics', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const password = `Assignment-${suffix}-Password!`;
  const recipient = db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
    VALUES (?,?,?,?,0)
  `).run(`IC-REC-ASSIGN-${suffix}`, 'Assignment Test Student', `assignment-${suffix}@example.test`, await bcrypt.hash(password,12));
  const course = db.prepare("SELECT id FROM academy_courses WHERE slug='computer-fundamentals'").get();
  const module = db.prepare('SELECT id FROM academy_modules WHERE course_id=? ORDER BY sort_order LIMIT 1').get(course.id);
  const role = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const adminEmail = `assignment-admin-${suffix}@example.test`;
  const adminPassword = `Admin-${suffix}-Password!`;
  const admin = db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?,?,?, ?,1)
  `).run('Assignment Test Admin',adminEmail,await bcrypt.hash(adminPassword,12),role.id);

  const server = app.listen(0);
  await new Promise(resolve => server.once('listening',resolve));
  const port = server.address().port;
  let studentCookie='';
  let adminCookie='';
  let assignmentId;
  let submissionId;
  try {
    const studentLogin = await fetch(`http://127.0.0.1:${port}/api/recipient/login`,{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({email:`assignment-${suffix}@example.test`,password})
    });
    assert.equal(studentLogin.status,200);
    studentCookie=(studentLogin.headers.get('set-cookie')||'').split(';')[0];
    const studentCsrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:studentCookie}})).json();
    const enroll=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/enroll`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':studentCsrf.csrfToken,Cookie:studentCookie},
      body:JSON.stringify({courseSlug:'computer-fundamentals'})
    });
    assert.equal(enroll.status,201);

    const adminLogin=await fetch(`http://127.0.0.1:${port}/api/admin/login`,{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({email:adminEmail,password:adminPassword})
    });
    assert.equal(adminLogin.status,200);
    adminCookie=(adminLogin.headers.get('set-cookie')||'').split(';')[0];
    const adminCsrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:adminCookie}})).json();

    const create=await fetch(`http://127.0.0.1:${port}/api/admin/academy/assignments`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},
      body:JSON.stringify({courseId:course.id,moduleId:module.id,title:'Test Practical Assignment',instructions:'Complete the practical task and submit a response.',description:'Test assignment description',maximumMarks:100,passingMarks:50,submissionDeadline:new Date(Date.now()+86400000).toISOString(),status:'PUBLISHED',assignmentType:'PRACTICAL',latePolicy:'ALLOW_WITH_PENALTY',latePenaltyPercent:10})
    });
    assert.equal(create.status,201);
    const created=await create.json();
    assignmentId=created.id;

    const unauthorized=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/assignments/999999`,{headers:{Cookie:''}});
    assert.equal(unauthorized.status,401);

    const visible=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/assignments`,{headers:{Cookie:studentCookie}});
    assert.equal(visible.status,200);
    assert.ok((await visible.json()).assignments.some(item=>item.id===assignmentId));

    const submissionForm=new FormData();
    submissionForm.set('responseText','Test submission response');
    submissionForm.set('submitFinal','true');
    submissionForm.set('files',new Blob(['%PDF-1.4\\n%test'],{type:'application/pdf'}),'submission.pdf');
    const submit=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/assignments/${assignmentId}/submissions`,{
      method:'POST',headers:{'X-CSRF-Token':studentCsrf.csrfToken,Cookie:studentCookie},
      body:submissionForm
    });
    assert.equal(submit.status,201);
    const submitted=await submit.json();
    submissionId=submitted.submissionId;
    const submissionFile=db.prepare('SELECT id FROM academy_submission_files WHERE submission_id=?').get(submissionId);
    assert.ok(submissionFile);
    const studentDownload=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/submissions/files/${submissionFile.id}`,{headers:{Cookie:studentCookie}});
    assert.equal(studentDownload.status,200);
    const instructorDownload=await fetch(`http://127.0.0.1:${port}/api/admin/academy/submissions/files/${submissionFile.id}`,{headers:{Cookie:adminCookie}});
    assert.equal(instructorDownload.status,200);

    const stats=await fetch(`http://127.0.0.1:${port}/api/admin/academy/assignments/reports/statistics`,{headers:{Cookie:adminCookie}});
    assert.equal(stats.status,200);
    assert.ok((await stats.json()).statistics.totalAssignments>=1);

    const invalidGrade=await fetch(`http://127.0.0.1:${port}/api/admin/academy/submissions/${submissionId}/grade`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},
      body:JSON.stringify({obtainedMarks:101,maximumMarks:100,publish:true})
    });
    assert.equal(invalidGrade.status,400);

    const grade=await fetch(`http://127.0.0.1:${port}/api/admin/academy/submissions/${submissionId}/grade`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},
      body:JSON.stringify({obtainedMarks:82,maximumMarks:100,feedback:'Strong practical work.',publish:true})
    });
    assert.equal(grade.status,200);
    const graded=await grade.json();
    assert.equal(graded.percentage,82);

    const resubmit=await fetch(`http://127.0.0.1:${port}/api/admin/academy/submissions/${submissionId}/resubmit`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},
      body:JSON.stringify({reason:'Improve the final explanation.',feedback:'Add a concise implementation summary.'})
    });
    assert.equal(resubmit.status,201);
  } finally {
    await new Promise(resolve=>server.close(resolve));
    db.prepare('DELETE FROM academy_notifications WHERE recipient_id=?').run(Number(recipient.lastInsertRowid));
    if (submissionId) {
      db.prepare('DELETE FROM academy_resubmission_requests WHERE submission_id=?').run(submissionId);
      db.prepare('DELETE FROM academy_grading_history WHERE submission_id=?').run(submissionId);
      db.prepare('DELETE FROM academy_assignment_grades WHERE submission_id=?').run(submissionId);
      db.prepare('DELETE FROM academy_submission_versions WHERE submission_id=?').run(submissionId);
      for(const file of db.prepare('SELECT storage_key FROM academy_submission_files WHERE submission_id=?').all(submissionId)){
        fs.rmSync(path.join(projectRoot,'data','assignment-uploads',file.storage_key),{force:true});
      }
      db.prepare('DELETE FROM academy_submission_files WHERE submission_id=?').run(submissionId);
    }
    db.prepare('DELETE FROM academy_submissions WHERE enrollment_id IN (SELECT id FROM academy_enrollments WHERE recipient_id=?)').run(Number(recipient.lastInsertRowid));
    if (assignmentId) db.prepare('DELETE FROM academy_assignments WHERE id=?').run(assignmentId);
    db.prepare('DELETE FROM academy_enrollments WHERE recipient_id=?').run(Number(recipient.lastInsertRowid));
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('recipient',Number(recipient.lastInsertRowid));
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('admin',Number(admin.lastInsertRowid));
    db.prepare('DELETE FROM audit_logs WHERE administrator_id=?').run(Number(admin.lastInsertRowid));
    db.prepare('DELETE FROM administrators WHERE id=?').run(Number(admin.lastInsertRowid));
    db.prepare('DELETE FROM recipients WHERE id=?').run(Number(recipient.lastInsertRowid));
  }
});

test('Academy learning progress restricts access, completes lessons once and resumes actual lessons', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const password = `Progress-${suffix}-Password!`;
  const recipient = db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
    VALUES (?,?,?,?,0)
  `).run(`IC-REC-PROGRESS-${suffix}`, 'Progress Test Student', `progress-${suffix}@example.test`, await bcrypt.hash(password, 12));
  const course = db.prepare("SELECT id,slug FROM academy_courses WHERE slug='computer-fundamentals'").get();
  const module = db.prepare('SELECT id FROM academy_modules WHERE course_id=? ORDER BY sort_order LIMIT 1').get(course.id);
  const lesson = db.prepare('SELECT id FROM academy_lessons WHERE module_id=? AND is_published=1 ORDER BY sort_order LIMIT 1').get(module.id);

  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  let cookie = '';
  try {
    const login = await fetch(`http://127.0.0.1:${port}/api/recipient/login`, {
      method: 'POST',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify({email:`progress-${suffix}@example.test`,password})
    });
    assert.equal(login.status, 200);
    cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    const csrf = await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`, {headers:{Cookie:cookie}})).json();

    const deniedBeforeEnrollment = await fetch(`http://127.0.0.1:${port}/api/recipient/academy/courses/${course.slug}/learning`, {headers:{Cookie:cookie}});
    assert.equal(deniedBeforeEnrollment.status, 403);

    const enrolled = await fetch(`http://127.0.0.1:${port}/api/recipient/academy/enroll`, {
      method:'POST',
      headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:cookie},
      body:JSON.stringify({courseSlug:course.slug})
    });
    assert.equal(enrolled.status, 201);

    const learning = await fetch(`http://127.0.0.1:${port}/api/recipient/academy/courses/${course.slug}/learning`, {headers:{Cookie:cookie}});
    assert.equal(learning.status, 200);
    const learningBody = await learning.json();
    assert.ok(learningBody.totalLessons > 0);
    assert.equal(learningBody.progressPercent, 0);

    const access = await fetch(`http://127.0.0.1:${port}/api/recipient/academy/lessons/${lesson.id}/access`, {
      method:'POST',
      headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:cookie},
      body:'{}'
    });
    assert.equal(access.status, 200);

    const complete = await fetch(`http://127.0.0.1:${port}/api/recipient/academy/lessons/${lesson.id}/complete`, {
      method:'POST',
      headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:cookie},
      body:'{}'
    });
    assert.equal(complete.status, 200);
    assert.equal((await complete.json()).progressPercent > 0, true);

    const duplicate = await fetch(`http://127.0.0.1:${port}/api/recipient/academy/lessons/${lesson.id}/complete`, {
      method:'POST',
      headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:cookie},
      body:'{}'
    });
    assert.equal(duplicate.status, 200);
    assert.equal((await duplicate.json()).duplicate, true);

    const resumed = await fetch(`http://127.0.0.1:${port}/api/recipient/academy/courses/${course.slug}/learning`, {headers:{Cookie:cookie}});
    assert.equal(resumed.status, 200);
    const resumedBody = await resumed.json();
    assert.ok(resumedBody.resumeLesson);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.prepare('DELETE FROM academy_lesson_progress WHERE enrollment_id IN (SELECT id FROM academy_enrollments WHERE recipient_id=?)')
      .run(Number(recipient.lastInsertRowid));
    db.prepare('DELETE FROM academy_enrollments WHERE recipient_id=?').run(Number(recipient.lastInsertRowid));
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('recipient', Number(recipient.lastInsertRowid));
    db.prepare('DELETE FROM recipients WHERE id=?').run(Number(recipient.lastInsertRowid));
  }
});

test('password reset uses single-use expiring tokens without logging secrets', async () => {
  const suffix=`${process.pid}-${Date.now()}`;
  const email=`reset-${suffix}@example.test`;
  const oldPassword=`Old-${suffix}-Password!`;
  const newPassword=`New-${suffix}-Password!`;
  const recipient=db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
    VALUES (?,?,?,?,0)
  `).run(`IC-REC-RESET-${suffix}`,'Password Reset Test',email,await bcrypt.hash(oldPassword,12));
  const recipientId=Number(recipient.lastInsertRowid);
  const deliveries=[];
  const originalWebhook=process.env.PASSWORD_RESET_DELIVERY_WEBHOOK_URL;
  const originalInfo=console.info;
  const deliveryServer=http.createServer((request,response)=>{
    let body='';
    request.setEncoding('utf8');
    request.on('data',chunk=>{body+=chunk;});
    request.on('end',()=>{
      deliveries.push(JSON.parse(body));
      response.writeHead(204);
      response.end();
    });
  });
  await new Promise(resolve=>deliveryServer.listen(0,'127.0.0.1',resolve));
  process.env.PASSWORD_RESET_DELIVERY_WEBHOOK_URL=`http://127.0.0.1:${deliveryServer.address().port}/deliver`;
  const infoMessages=[];
  console.info=(...messages)=>infoMessages.push(messages.join(' '));
  const server=app.listen(0);
  await new Promise(resolve=>server.once('listening',resolve));
  const port=server.address().port;
  try{
    const forgot=await fetch(`http://127.0.0.1:${port}/api/auth/forgot-password`,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email})
    });
    assert.equal(forgot.status,200);
    assert.equal(deliveries.length,1);
    const identity=db.prepare('SELECT * FROM unified_user_identities WHERE recipient_id=?').get(recipientId);
    assert.ok(identity);
    assert.equal(identity.email_verified,0);
    const resetUrl=deliveries[0].resetUrl;
    const token=new URL(resetUrl).searchParams.get('token');
    assert.ok(token);
    const invalid=await fetch(`http://127.0.0.1:${port}/api/auth/reset-password`,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:'not-a-valid-token',password:`Invalid-${suffix}-Password!`})
    });
    assert.equal(invalid.status,400);
    assert.equal(db.prepare('SELECT email_verified FROM unified_user_identities WHERE id=?').get(identity.id).email_verified,0);
    const reset=await fetch(`http://127.0.0.1:${port}/api/auth/reset-password`,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,password:newPassword})
    });
    assert.equal(reset.status,200);
    assert.equal(db.prepare('SELECT email_verified FROM unified_user_identities WHERE id=?').get(identity.id).email_verified,1);
    const reused=await fetch(`http://127.0.0.1:${port}/api/auth/reset-password`,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,password:`Again-${suffix}-Password!`})
    });
    assert.equal(reused.status,400);
    const forgotExpired=await fetch(`http://127.0.0.1:${port}/api/auth/forgot-password`,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email})
    });
    assert.equal(forgotExpired.status,200);
    const expiredToken=new URL(deliveries[1].resetUrl).searchParams.get('token');
    const expiredHash=crypto.createHash('sha256').update(expiredToken).digest('hex');
    db.prepare('UPDATE unified_verification_tokens SET expires_at=? WHERE token_hash=?')
      .run('2000-01-01T00:00:00.000Z',expiredHash);
    const expired=await fetch(`http://127.0.0.1:${port}/api/auth/reset-password`,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:expiredToken,password:`Expired-${suffix}-Password!`})
    });
    assert.equal(expired.status,400);
    const login=await fetch(`http://127.0.0.1:${port}/api/recipient/login`,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password:newPassword})
    });
    assert.equal(login.status,200);
    assert.deepEqual(infoMessages,[]);
  }finally{
    console.info=originalInfo;
    if(originalWebhook===undefined)delete process.env.PASSWORD_RESET_DELIVERY_WEBHOOK_URL;
    else process.env.PASSWORD_RESET_DELIVERY_WEBHOOK_URL=originalWebhook;
    await new Promise(resolve=>server.close(resolve));
    await new Promise(resolve=>deliveryServer.close(resolve));
    const identity=db.prepare('SELECT id FROM unified_user_identities WHERE recipient_id=?').get(recipientId);
    if(identity){
      db.prepare("DELETE FROM unified_verification_tokens WHERE identity_id=?").run(identity.id);
      db.prepare("DELETE FROM unified_user_roles WHERE identity_id=?").run(identity.id);
      db.prepare("DELETE FROM unified_notifications WHERE identity_id=?").run(identity.id);
      db.prepare("DELETE FROM unified_user_identities WHERE id=?").run(identity.id);
    }
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('recipient',recipientId);
    db.prepare('DELETE FROM recipients WHERE id=?').run(recipientId);
  }
});

test('Academy private resources enforce enrollment and course ownership', async () => {
  const suffix=`${process.pid}-${Date.now()}`;
  const password=`Resource-${suffix}-Password!`;
  const course=db.prepare("SELECT id,slug FROM academy_courses WHERE slug='computer-fundamentals'").get();
  const module=db.prepare('SELECT id FROM academy_modules WHERE course_id=? ORDER BY sort_order LIMIT 1').get(course.id);
  const lesson=db.prepare('SELECT id FROM academy_lessons WHERE module_id=? ORDER BY sort_order LIMIT 1').get(module.id);
  const role=db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const adminEmail=`resource-admin-${suffix}@example.test`;
  const adminPassword=`ResourceAdmin-${suffix}-Password!`;
  const admin=db.prepare("INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES (?,?,?, ?,1)")
    .run('Resource Admin',adminEmail,await bcrypt.hash(adminPassword,12),role.id);
  const adminId=Number(admin.lastInsertRowid);
  const student=db.prepare("INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled) VALUES (?,?,?,?,0)")
    .run(`IC-REC-RESOURCE-${suffix}`,'Resource Student',`resource-${suffix}@example.test`,await bcrypt.hash(password,12));
  const studentId=Number(student.lastInsertRowid);
  const outsider=db.prepare("INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled) VALUES (?,?,?,?,0)")
    .run(`IC-REC-RESOURCE-X-${suffix}`,'Resource Outsider',`resource-x-${suffix}@example.test`,await bcrypt.hash(password,12));
  const outsiderId=Number(outsider.lastInsertRowid);
  const server=app.listen(0);
  await new Promise(resolve=>server.once('listening',resolve));
  const port=server.address().port;
  let resourceId,storageKey;
  try{
    const adminLogin=await fetch(`http://127.0.0.1:${port}/api/admin/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:adminEmail,password:adminPassword})});
    assert.equal(adminLogin.status,200);
    const adminCookie=(adminLogin.headers.get('set-cookie')||'').split(';')[0];
    const adminCsrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:adminCookie}})).json();
    const form=new FormData();
    form.set('title',`Private resource ${suffix}`);
    form.set('file',new Blob(['%PDF-1.4\\n%test'],{type:'application/pdf'}),'resource.pdf');
    const upload=await fetch(`http://127.0.0.1:${port}/api/admin/academy/lessons/${lesson.id}/resources`,{method:'POST',headers:{'X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:form});
    assert.equal(upload.status,201);
    const uploaded=await upload.json();resourceId=uploaded.resourceId;storageKey=uploaded.storageKey;

    const badMime=new FormData();
    badMime.set('title','Bad MIME');
    badMime.set('file',new Blob(['not a pdf'],{type:'application/pdf'}),'bad.pdf');
    const invalidMime=await fetch(`http://127.0.0.1:${port}/api/admin/academy/lessons/${lesson.id}/resources`,{method:'POST',headers:{'X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:badMime});
    assert.equal(invalidMime.status,400);
    const traversal=new FormData();
    traversal.set('title','Traversal');
    traversal.set('file',new Blob(['%PDF-1.4\\n%test'],{type:'application/pdf'}),'../../escape.pdf');
    const traversalUpload=await fetch(`http://127.0.0.1:${port}/api/admin/academy/lessons/${lesson.id}/resources`,{method:'POST',headers:{'X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:traversal});
    assert.equal(traversalUpload.status,201);
    const traversalResource=await traversalUpload.json();
    const traversalRow=db.prepare('SELECT original_filename FROM academy_learning_resources WHERE id=?').get(traversalResource.resourceId);
    assert.equal(traversalRow.original_filename,'escape.pdf');
    assert.ok(!storageKey.includes('/')&&!storageKey.includes('\\'));
    db.prepare('DELETE FROM academy_learning_resources WHERE id=?').run(traversalResource.resourceId);
    fs.rmSync(path.join(projectRoot,'data','academy-resources',traversalResource.storageKey),{force:true});

    const oversized=new FormData();
    oversized.set('title','Oversized');
    oversized.set('file',new Blob([new Uint8Array(25*1024*1024+1024)],{type:'application/pdf'}),'oversized.pdf');
    const oversizedUpload=await fetch(`http://127.0.0.1:${port}/api/admin/academy/lessons/${lesson.id}/resources`,{method:'POST',headers:{'X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:oversized});
    assert.equal(oversizedUpload.status,413);

    const unsupported=new FormData();
    unsupported.set('title','Unsupported');
    unsupported.set('file',new Blob(['plain text'],{type:'text/plain'}),'unsupported.txt');
    const unsupportedUpload=await fetch(`http://127.0.0.1:${port}/api/admin/academy/lessons/${lesson.id}/resources`,{method:'POST',headers:{'X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:unsupported});
    assert.equal(unsupportedUpload.status,400);
    for(const [name,bytes,mime] of [
      ['document.doc',Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1,0,0,0,0]),'application/msword'],
      ['document.docx',Buffer.from([0x50,0x4b,0x03,0x04,0,0,0,0]),'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
      ['archive.zip',Buffer.from([0x50,0x4b,0x03,0x04,0,0,0,0]),'application/zip']
    ]){
      const valid=new FormData();
      valid.set('title',name);
      valid.set('file',new Blob([bytes],{type:mime}),name);
      const response=await fetch(`http://127.0.0.1:${port}/api/admin/academy/lessons/${lesson.id}/resources`,{method:'POST',headers:{'X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:valid});
      assert.equal(response.status,201,name);
      const created=await response.json();
      db.prepare('DELETE FROM academy_learning_resources WHERE id=?').run(created.resourceId);
      fs.rmSync(path.join(projectRoot,'data','academy-resources',created.storageKey),{force:true});
    }

    const otherCourse=db.prepare("SELECT id FROM academy_courses WHERE slug='web-development'").get();
    const otherModule=db.prepare('SELECT id FROM academy_modules WHERE course_id=? ORDER BY sort_order LIMIT 1').get(otherCourse.id);
    const otherLesson=db.prepare('SELECT id FROM academy_lessons WHERE module_id=? ORDER BY sort_order LIMIT 1').get(otherModule.id);
    const crossForm=new FormData();
    crossForm.set('title','Other course resource');
    crossForm.set('file',new Blob(['%PDF-1.4\\n%test'],{type:'application/pdf'}),'other-course.pdf');
    const crossUpload=await fetch(`http://127.0.0.1:${port}/api/admin/academy/lessons/${otherLesson.id}/resources`,{method:'POST',headers:{'X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:crossForm});
    assert.equal(crossUpload.status,201);
    const crossResource=await crossUpload.json();

    const cleanupModule=await fetch(`http://127.0.0.1:${port}/api/admin/academy/courses/${course.id}/modules`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({title:`Cleanup module ${suffix}`})});
    assert.equal(cleanupModule.status,201);
    const cleanupModuleId=(await cleanupModule.json()).moduleId;
    const cleanupLesson=await fetch(`http://127.0.0.1:${port}/api/admin/academy/modules/${cleanupModuleId}/lessons`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({title:'Cleanup lesson',lessonType:'TEXT',content:'Cleanup'})});
    assert.equal(cleanupLesson.status,201);
    const cleanupLessonId=(await cleanupLesson.json()).lessonId;
    const cleanupForm=new FormData();cleanupForm.set('title','Cleanup resource');cleanupForm.set('file',new Blob(['%PDF-1.4\\n%test'],{type:'application/pdf'}),'cleanup.pdf');
    const cleanupUpload=await fetch(`http://127.0.0.1:${port}/api/admin/academy/lessons/${cleanupLessonId}/resources`,{method:'POST',headers:{'X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:cleanupForm});
    assert.equal(cleanupUpload.status,201);
    const cleanupResource=await cleanupUpload.json();
    const cleanupDelete=await fetch(`http://127.0.0.1:${port}/api/admin/academy/lessons/${cleanupLessonId}`,{method:'DELETE',headers:{'X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie}});
    assert.equal(cleanupDelete.status,200);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM academy_learning_resources WHERE id=?').get(cleanupResource.resourceId).count,0);
    assert.equal(fs.existsSync(path.join(projectRoot,'data','academy-resources',cleanupResource.storageKey)),false);
    db.prepare('DELETE FROM academy_modules WHERE id=?').run(cleanupModuleId);

    const login=await fetch(`http://127.0.0.1:${port}/api/recipient/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:`resource-${suffix}@example.test`,password})});
    assert.equal(login.status,200);
    const cookie=(login.headers.get('set-cookie')||'').split(';')[0];
    const csrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:cookie}})).json();
    const enroll=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/enroll`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:cookie},body:JSON.stringify({courseSlug:course.slug})});
    assert.equal(enroll.status,201);
    const download=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/resources/${resourceId}/download`,{headers:{Cookie:cookie}});
    assert.equal(download.status,200);
    const direct=await fetch(`http://127.0.0.1:${port}/data/academy-resources/${encodeURIComponent(storageKey)}`,{headers:{Cookie:cookie}});
    assert.equal(direct.status,404);

    const outsiderLogin=await fetch(`http://127.0.0.1:${port}/api/recipient/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:`resource-x-${suffix}@example.test`,password})});
    assert.equal(outsiderLogin.status,200);
    const outsiderCookie=(outsiderLogin.headers.get('set-cookie')||'').split(';')[0];
    const denied=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/resources/${resourceId}/download`,{headers:{Cookie:outsiderCookie}});
    assert.equal(denied.status,403);
    const crossDenied=await fetch(`http://127.0.0.1:${port}/api/recipient/academy/resources/${crossResource.resourceId}/download`,{headers:{Cookie:cookie}});
    assert.equal(crossDenied.status,403);
    db.prepare('DELETE FROM academy_learning_resources WHERE id=?').run(crossResource.resourceId);
    fs.rmSync(path.join(projectRoot,'data','academy-resources',crossResource.storageKey),{force:true});
  }finally{
    await new Promise(resolve=>server.close(resolve));
    if(resourceId)db.prepare('DELETE FROM academy_learning_resources WHERE id=?').run(resourceId);
    if(storageKey)fs.rmSync(path.join(projectRoot,'data','academy-resources',storageKey),{force:true});
    db.prepare('DELETE FROM academy_enrollments WHERE recipient_id IN (?,?)').run(studentId,outsiderId);
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('recipient',studentId);
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('recipient',outsiderId);
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('admin',adminId);
    db.prepare('DELETE FROM unified_notifications WHERE identity_id IN (SELECT id FROM unified_user_identities WHERE recipient_id IN (?,?) OR administrator_id=? )').run(studentId,outsiderId,adminId);
    db.prepare('DELETE FROM unified_user_identities WHERE recipient_id IN (?,?)').run(studentId,outsiderId);
    db.prepare('DELETE FROM unified_user_identities WHERE administrator_id=?').run(adminId);
    db.prepare('DELETE FROM crm_customer_profiles WHERE recipient_id IN (?,?)').run(studentId,outsiderId);
    db.prepare('DELETE FROM academy_learning_resources WHERE uploaded_by=?').run(adminId);
    db.prepare('DELETE FROM administrators WHERE id=?').run(adminId);
    db.prepare('DELETE FROM recipients WHERE id=?').run(studentId);
    db.prepare('DELETE FROM recipients WHERE id=?').run(outsiderId);
  }
});

test('organization approval lifecycle assigns, decides and preserves history', async () => {
  const suffix=`${process.pid}-${Date.now()}`;
  const password=`Approval-${suffix}-Password!`;
  const recipient=db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
    VALUES (?,?,?,?,0)
  `).run(`IC-REC-APPROVAL-${suffix}`,'Approval Requester',`approval-${suffix}@example.test`,await bcrypt.hash(password,12));
  const recipientId=Number(recipient.lastInsertRowid);
  const identity=db.prepare(`
    INSERT INTO unified_user_identities (username,normalized_email,recipient_id,full_name,profile_visibility,account_status)
    VALUES (?, ?, ?, ?, 'PRIVATE', 'ACTIVE')
  `).run(`approval-${suffix}`,`approval-${suffix}@example.test`,recipientId,'Approval Requester');
  const role=db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const adminEmail=`approval-admin-${suffix}@example.test`;
  const adminPassword=`ApprovalAdmin-${suffix}-Password!`;
  const admin=db.prepare("INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES (?,?,?, ?,1)")
    .run('Approval Admin',adminEmail,await bcrypt.hash(adminPassword,12),role.id);
  const adminId=Number(admin.lastInsertRowid);
  let adminIdentity=db.prepare('SELECT id FROM unified_user_identities WHERE administrator_id=?').get(adminId);
  if(!adminIdentity){
    const inserted=db.prepare("INSERT INTO unified_user_identities (username,normalized_email,administrator_id,full_name,profile_visibility,account_status,email_verified) VALUES (?, ?, ?, ?, 'PRIVATE', 'ACTIVE', 1)")
      .run(`approval-admin-${suffix}`,adminEmail,adminId,'Approval Admin');
    adminIdentity={id:Number(inserted.lastInsertRowid)};
  }
  const server=app.listen(0);
  await new Promise(resolve=>server.once('listening',resolve));
  const port=server.address().port;
  let requestId;
  try{
    const customerLogin=await fetch(`http://127.0.0.1:${port}/api/recipient/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:`approval-${suffix}@example.test`,password})});
    assert.equal(customerLogin.status,200);
    const customerCookie=(customerLogin.headers.get('set-cookie')||'').split(';')[0];
    const customerCsrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:customerCookie}})).json();
    const create=await fetch(`http://127.0.0.1:${port}/api/organization/approvals`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerCsrf.csrfToken,Cookie:customerCookie},body:JSON.stringify({requestType:'POLICY_EXCEPTION',title:'Batch approval test',description:'Test request'})});
    assert.equal(create.status,201);
    requestId=(await create.json()).requestId;
    const documentForm=new FormData();
    documentForm.set('document',new Blob(['%PDF-1.4\\n%support'],{type:'application/pdf'}),'support.pdf');
    const uploadDocument=await fetch(`http://127.0.0.1:${port}/api/organization/approvals/${requestId}/documents`,{method:'POST',headers:{'X-CSRF-Token':customerCsrf.csrfToken,Cookie:customerCookie},body:documentForm});
    assert.equal(uploadDocument.status,201);
    const documentId=(await uploadDocument.json()).documentId;
    const requesterDocument=await fetch(`http://127.0.0.1:${port}/api/organization/approvals/${requestId}/documents/${documentId}`,{headers:{Cookie:customerCookie}});
    assert.equal(requesterDocument.status,200);

    const adminLogin=await fetch(`http://127.0.0.1:${port}/api/admin/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:adminEmail,password:adminPassword})});
    assert.equal(adminLogin.status,200);
    const adminCookie=(adminLogin.headers.get('set-cookie')||'').split(';')[0];
    const adminCsrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:adminCookie}})).json();
    const adminDocument=await fetch(`http://127.0.0.1:${port}/api/organization/approvals/${requestId}/documents/${documentId}`,{headers:{Cookie:adminCookie}});
    assert.equal(adminDocument.status,200);
    const assign=await fetch(`http://127.0.0.1:${port}/api/admin/organization/approvals/${requestId}/assign`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({approverIdentityId:adminIdentity.id})});
    assert.equal(assign.status,200);
    const unauthorized=await fetch(`http://127.0.0.1:${port}/api/admin/organization/approvals/${requestId}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerCsrf.csrfToken,Cookie:customerCookie},body:JSON.stringify({decision:'APPROVED'})});
    assert.equal(unauthorized.status,401);
    const approve=await fetch(`http://127.0.0.1:${port}/api/admin/organization/approvals/${requestId}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({decision:'APPROVED',comment:'Approved in test'})});
    assert.equal(approve.status,200);
    const duplicate=await fetch(`http://127.0.0.1:${port}/api/admin/organization/approvals/${requestId}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({decision:'REJECTED',comment:'Duplicate'})});
    assert.equal(duplicate.status,409);
    assert.ok(db.prepare('SELECT COUNT(*) AS count FROM organization_approval_history WHERE request_id=?').get(requestId).count>=2);
    const rejectedCreate=await fetch(`http://127.0.0.1:${port}/api/organization/approvals`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerCsrf.csrfToken,Cookie:customerCookie},body:JSON.stringify({requestType:'POLICY_EXCEPTION',title:'Resubmit and cancel test'})});
    assert.equal(rejectedCreate.status,201);
    const secondRequestId=(await rejectedCreate.json()).requestId;
    const rejectSecond=await fetch(`http://127.0.0.1:${port}/api/admin/organization/approvals/${secondRequestId}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({decision:'REJECTED',comment:'Needs revision'})});
    assert.equal(rejectSecond.status,200);
    const resubmit=await fetch(`http://127.0.0.1:${port}/api/organization/approvals/${secondRequestId}/resubmit`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerCsrf.csrfToken,Cookie:customerCookie},body:JSON.stringify({comment:'Revised'})});
    assert.equal(resubmit.status,200);
    assert.ok(db.prepare("SELECT 1 FROM organization_approval_history WHERE request_id=? AND new_status='APPROVED'").get(requestId));
    assert.ok(db.prepare("SELECT 1 FROM organization_approval_history WHERE request_id=? AND new_status='REJECTED'").get(secondRequestId));
    const cancelCsrfFailure=await fetch(`http://127.0.0.1:${port}/api/organization/approvals/${secondRequestId}/cancel`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':'wrong-token',Cookie:customerCookie},body:JSON.stringify({reason:'CSRF test'})});
    assert.equal(cancelCsrfFailure.status,403);
    const cancel=await fetch(`http://127.0.0.1:${port}/api/organization/approvals/${secondRequestId}/cancel`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerCsrf.csrfToken,Cookie:customerCookie},body:JSON.stringify({reason:'No longer needed'})});
    assert.equal(cancel.status,200);
    db.prepare('DELETE FROM organization_approval_history WHERE request_id=?').run(secondRequestId);
    db.prepare('DELETE FROM organization_approval_documents WHERE request_id=?').run(secondRequestId);
    db.prepare('DELETE FROM organization_approval_requests WHERE id=?').run(secondRequestId);
  }finally{
    await new Promise(resolve=>server.close(resolve));
    if(requestId){
      for(const document of db.prepare('SELECT storage_key FROM organization_approval_documents WHERE request_id=?').all(requestId)){
        fs.rmSync(path.join(projectRoot,'data','organization-approvals',document.storage_key),{force:true});
      }
      db.prepare('DELETE FROM organization_approval_documents WHERE request_id=?').run(requestId);
      db.prepare('DELETE FROM organization_approval_history WHERE request_id=?').run(requestId);
      db.prepare('DELETE FROM unified_notifications WHERE identity_id=?').run(Number(identity.lastInsertRowid));
      db.prepare('DELETE FROM organization_approval_requests WHERE id=?').run(requestId);
    }
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('recipient',recipientId);
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('admin',adminId);
    db.prepare('DELETE FROM unified_notifications WHERE identity_id IN (SELECT id FROM unified_user_identities WHERE administrator_id=? OR recipient_id=? )').run(adminId,recipientId);
    db.prepare('DELETE FROM unified_user_roles WHERE identity_id=?').run(Number(identity.lastInsertRowid));
    db.prepare('DELETE FROM unified_user_identities WHERE id=?').run(Number(identity.lastInsertRowid));
    if(adminIdentity){
      db.prepare('DELETE FROM unified_user_roles WHERE identity_id=?').run(adminIdentity.id);
      db.prepare('DELETE FROM unified_user_identities WHERE administrator_id=?').run(adminId);
    }
    db.prepare('DELETE FROM administrators WHERE id=?').run(adminId);
    db.prepare('DELETE FROM recipients WHERE id=?').run(recipientId);
  }
});

test('support complaint evidence lifecycle protects ownership and records history', async () => {
  const suffix=`${process.pid}-${Date.now()}`;
  const password=`Complaint-${suffix}-Password!`;
  const recipient=db.prepare("INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled) VALUES (?,?,?,?,0)")
    .run(`IC-REC-COMPLAINT-${suffix}`,'Complaint Owner',`complaint-${suffix}@example.test`,await bcrypt.hash(password,12));
  const recipientId=Number(recipient.lastInsertRowid);
  const identity=db.prepare("INSERT INTO unified_user_identities (username,normalized_email,recipient_id,full_name,profile_visibility,account_status) VALUES (?, ?, ?, ?, 'PRIVATE', 'ACTIVE')")
    .run(`complaint-${suffix}`,`complaint-${suffix}@example.test`,recipientId,'Complaint Owner');
  const identityId=Number(identity.lastInsertRowid);
  const other=db.prepare("INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled) VALUES (?,?,?,?,0)")
    .run(`IC-REC-COMPLAINT-X-${suffix}`,'Other Customer',`complaint-x-${suffix}@example.test`,await bcrypt.hash(password,12));
  const otherId=Number(other.lastInsertRowid);
  const role=db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const adminEmail=`complaint-admin-${suffix}@example.test`;
  const adminPassword=`ComplaintAdmin-${suffix}-Password!`;
  const admin=db.prepare("INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES (?,?,?, ?,1)").run('Complaint Admin',adminEmail,await bcrypt.hash(adminPassword,12),role.id);
  const adminId=Number(admin.lastInsertRowid);
  const server=app.listen(0);
  await new Promise(resolve=>server.once('listening',resolve));
  const port=server.address().port;
  let complaintId,evidenceId;
  try{
    const login=await fetch(`http://127.0.0.1:${port}/api/recipient/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:`complaint-${suffix}@example.test`,password})});
    assert.equal(login.status,200);
    const cookie=(login.headers.get('set-cookie')||'').split(';')[0];
    const csrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:cookie}})).json();
    const form=new FormData();
    form.set('category','SERVICE');
    form.set('description','Detailed complaint evidence test description.');
    form.set('confidential','true');
    form.set('evidence',new Blob(['%PDF-1.4\\n%test'],{type:'application/pdf'}),'evidence.pdf');
    const submit=await fetch(`http://127.0.0.1:${port}/api/support/complaints`,{method:'POST',headers:{'X-CSRF-Token':csrf.csrfToken,Cookie:cookie},body:form});
    assert.equal(submit.status,201);
    const submitted=await submit.json();complaintId=submitted.complaintId;
    evidenceId=db.prepare('SELECT id FROM support_complaint_evidence WHERE complaint_id=?').get(complaintId).id;

    const ownerDownload=await fetch(`http://127.0.0.1:${port}/api/support/complaints/${complaintId}/evidence/${evidenceId}`,{headers:{Cookie:cookie}});
    assert.equal(ownerDownload.status,200);
    const otherLogin=await fetch(`http://127.0.0.1:${port}/api/recipient/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:`complaint-x-${suffix}@example.test`,password})});
    assert.equal(otherLogin.status,200);
    const otherCookie=(otherLogin.headers.get('set-cookie')||'').split(';')[0];
    const denied=await fetch(`http://127.0.0.1:${port}/api/support/complaints/${complaintId}/evidence/${evidenceId}`,{headers:{Cookie:otherCookie}});
    assert.equal(denied.status,404);

    const adminLogin=await fetch(`http://127.0.0.1:${port}/api/admin/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:adminEmail,password:adminPassword})});
    assert.equal(adminLogin.status,200);
    const adminCookie=(adminLogin.headers.get('set-cookie')||'').split(';')[0];
    const adminCsrf=await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:adminCookie}})).json();
    const investigate=await fetch(`http://127.0.0.1:${port}/api/admin/support/complaints/${complaintId}/status`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({status:'UNDER_INVESTIGATION',message:'Investigation started'})});
    assert.equal(investigate.status,200);
    const resolve=await fetch(`http://127.0.0.1:${port}/api/admin/support/complaints/${complaintId}/status`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({status:'RESOLVED',resolution:'Complaint resolved after review',message:'Resolved'})});
    assert.equal(resolve.status,200);
    const note=await fetch(`http://127.0.0.1:${port}/api/admin/support/complaints/${complaintId}/notes`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({message:'PRIVATE INVESTIGATION ONLY'})});
    assert.equal(note.status,201);
    const history=await fetch(`http://127.0.0.1:${port}/api/support/complaints/${complaintId}/history`,{headers:{Cookie:cookie}});
    assert.equal(history.status,200);
    const publicHistory=await history.json();
    assert.ok(publicHistory.updates.length>=2);
    assert.equal(JSON.stringify(publicHistory).includes('PRIVATE INVESTIGATION ONLY'),false);
    const reopen=await fetch(`http://127.0.0.1:${port}/api/support/complaints/${complaintId}/reopen`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:cookie},body:JSON.stringify({reason:'Additional information is available'})});
    assert.equal(reopen.status,200);
    const reopenedInvestigate=await fetch(`http://127.0.0.1:${port}/api/admin/support/complaints/${complaintId}/status`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({status:'UNDER_INVESTIGATION',message:'Reopened investigation'})});
    assert.equal(reopenedInvestigate.status,200);
    const reopenedResolve=await fetch(`http://127.0.0.1:${port}/api/admin/support/complaints/${complaintId}/status`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({status:'RESOLVED',resolution:'Resolved again',message:'Resolved again'})});
    assert.equal(reopenedResolve.status,200);
    const reopenedClose=await fetch(`http://127.0.0.1:${port}/api/admin/support/complaints/${complaintId}/status`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({status:'CLOSED',resolution:'Closed after resolution',message:'Closed'})});
    assert.equal(reopenedClose.status,200);
    const reopenClosed=await fetch(`http://127.0.0.1:${port}/api/support/complaints/${complaintId}/reopen`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:cookie},body:JSON.stringify({reason:'Closed complaint reopened'})});
    assert.equal(reopenClosed.status,200);
    const rejectReopened=await fetch(`http://127.0.0.1:${port}/api/admin/support/complaints/${complaintId}/status`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':adminCsrf.csrfToken,Cookie:adminCookie},body:JSON.stringify({status:'REJECTED',resolution:'Insufficient evidence',message:'Rejected'})});
    assert.equal(rejectReopened.status,200);
    const reopenRejected=await fetch(`http://127.0.0.1:${port}/api/support/complaints/${complaintId}/reopen`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:cookie},body:JSON.stringify({reason:'Rejected complaint reopened'})});
    assert.equal(reopenRejected.status,200);
    const reopenCsrfFailure=await fetch(`http://127.0.0.1:${port}/api/support/complaints/${complaintId}/reopen`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':'wrong-token',Cookie:cookie},body:JSON.stringify({reason:'CSRF test'})});
    assert.equal(reopenCsrfFailure.status,403);
    const reopenDeleteCsrfFailure=await fetch(`http://127.0.0.1:${port}/api/support/complaints/${complaintId}/evidence/${evidenceId}`,{method:'DELETE',headers:{'X-CSRF-Token':'wrong-token',Cookie:cookie}});
    assert.equal(reopenDeleteCsrfFailure.status,403);
    const deleted=await fetch(`http://127.0.0.1:${port}/api/support/complaints/${complaintId}/evidence/${evidenceId}`,{method:'DELETE',headers:{'X-CSRF-Token':csrf.csrfToken,Cookie:cookie}});
    assert.equal(deleted.status,200);
    const missingEvidence=await fetch(`http://127.0.0.1:${port}/api/support/complaints/${complaintId}/evidence/${evidenceId}`,{headers:{Cookie:cookie}});
    assert.equal(missingEvidence.status,404);
  }finally{
    await new Promise(resolve=>server.close(resolve));
    if(complaintId){
      db.prepare('DELETE FROM support_complaint_updates WHERE complaint_id=?').run(complaintId);
      db.prepare('DELETE FROM support_complaint_evidence WHERE complaint_id=?').run(complaintId);
      db.prepare('DELETE FROM support_complaints WHERE id=?').run(complaintId);
    }
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('recipient',recipientId);
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('recipient',otherId);
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('admin',adminId);
    db.prepare('DELETE FROM unified_notifications WHERE identity_id IN (SELECT id FROM unified_user_identities WHERE administrator_id=? OR recipient_id IN (?,?))').run(adminId,recipientId,otherId);
    db.prepare('DELETE FROM unified_notifications WHERE identity_id=?').run(identityId);
    db.prepare('DELETE FROM unified_user_roles WHERE identity_id=?').run(identityId);
    db.prepare('DELETE FROM unified_user_identities WHERE recipient_id=?').run(recipientId);
    db.prepare('DELETE FROM unified_user_identities WHERE recipient_id=?').run(otherId);
    db.prepare('DELETE FROM unified_user_identities WHERE administrator_id=?').run(adminId);
    db.prepare('DELETE FROM audit_logs WHERE administrator_id=?').run(adminId);
    db.prepare('DELETE FROM administrators WHERE id=?').run(adminId);
    db.prepare('DELETE FROM recipients WHERE id=?').run(recipientId);
    db.prepare('DELETE FROM recipients WHERE id=?').run(otherId);
  }
});

test('Academy instructor management is scoped to assigned courses', async () => {
  const suffix=`${process.pid}-${Date.now()}`;
  const password=`Instructor-${suffix}-Password!`;
  const assignedCourse=db.prepare("SELECT id FROM academy_courses WHERE slug='computer-fundamentals'").get();
  const otherCourse=db.prepare("SELECT id FROM academy_courses WHERE slug='web-development'").get();
  const role=db.prepare("SELECT id FROM roles WHERE name='INSTRUCTOR'").get();
  const administrator=db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?,?,?,?,1)
  `).run('Scoped Instructor',`scoped-instructor-${suffix}@example.test`,await bcrypt.hash(password,12),role.id);
  const instructor=db.prepare(`
    INSERT INTO academy_instructors (administrator_id,full_name,email,specialization,instructor_code,is_active)
    VALUES (?,?,?,?,?,1)
  `).run(Number(administrator.lastInsertRowid),'Scoped Instructor',`scoped-instructor-${suffix}@example.test`,'Testing',`INS-${suffix}`);
  db.prepare('INSERT INTO academy_course_instructors (course_id,instructor_id) VALUES (?,?)')
    .run(assignedCourse.id,Number(instructor.lastInsertRowid));

  const server=app.listen(0);
  await new Promise(resolve=>server.once('listening',resolve));
  const port=server.address().port;
  let moduleId,lessonId,cookie='';
  try{
    const login=await fetch(`http://127.0.0.1:${port}/api/admin/login`,{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({email:`scoped-instructor-${suffix}@example.test`,password})
    });
    assert.equal(login.status,200);
    cookie=(login.headers.get('set-cookie')||'').split(';')[0];
    const csrf=(await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:cookie}})).json()).csrfToken;
    const headers={'Content-Type':'application/json','X-CSRF-Token':csrf,Cookie:cookie};

    const allowed=await fetch(`http://127.0.0.1:${port}/api/admin/academy/courses/${assignedCourse.id}/modules`,{headers:{Cookie:cookie}});
    assert.equal(allowed.status,200);
    const denied=await fetch(`http://127.0.0.1:${port}/api/admin/academy/courses/${otherCourse.id}/modules`,{headers:{Cookie:cookie}});
    assert.equal(denied.status,403);

    const createModule=await fetch(`http://127.0.0.1:${port}/api/admin/academy/courses/${assignedCourse.id}/modules`,{
      method:'POST',headers,body:JSON.stringify({title:`Scoped Module ${suffix}`,description:'Assigned course module'})
    });
    assert.equal(createModule.status,201);
    moduleId=(await createModule.json()).moduleId;
    const createLesson=await fetch(`http://127.0.0.1:${port}/api/admin/academy/modules/${moduleId}/lessons`,{
      method:'POST',headers,body:JSON.stringify({title:`Scoped Lesson ${suffix}`,lessonType:'TEXT',content:'Lesson content'})
    });
    assert.equal(createLesson.status,201);
    lessonId=(await createLesson.json()).lessonId;

    const reorder=await fetch(`http://127.0.0.1:${port}/api/admin/academy/modules/${moduleId}/lessons/reorder`,{
      method:'POST',headers,body:JSON.stringify({lessonIds:[lessonId]})
    });
    assert.equal(reorder.status,200);

    const deniedCourseCreate=await fetch(`http://127.0.0.1:${port}/api/admin/academy/courses`,{
      method:'POST',headers,body:JSON.stringify({title:'Not Allowed',slug:`not-allowed-${suffix}`,description:'Should be rejected',categoryId:1})
    });
    assert.equal(deniedCourseCreate.status,403);
    const deniedAssignment=await fetch(`http://127.0.0.1:${port}/api/admin/academy/assignments`,{
      method:'POST',headers,body:JSON.stringify({courseId:otherCourse.id,title:'Not Allowed',instructions:'Should be rejected'})
    });
    assert.equal(deniedAssignment.status,403);

    const scopedAssignments=await fetch(`http://127.0.0.1:${port}/api/admin/academy/assignments`,{headers:{Cookie:cookie}});
    assert.equal(scopedAssignments.status,200);
    assert.ok((await scopedAssignments.json()).assignments.every(item=>item.course_id===assignedCourse.id));
  }finally{
    await new Promise(resolve=>server.close(resolve));
    if(lessonId){
      db.prepare('DELETE FROM academy_learning_resources WHERE lesson_id=?').run(lessonId);
      db.prepare('DELETE FROM academy_lessons WHERE id=?').run(lessonId);
    }
    if(moduleId)db.prepare('DELETE FROM academy_modules WHERE id=?').run(moduleId);
    db.prepare("DELETE FROM sessions WHERE user_type='admin' AND user_id=?").run(Number(administrator.lastInsertRowid));
    db.prepare('DELETE FROM academy_course_instructors WHERE instructor_id=?').run(Number(instructor.lastInsertRowid));
    db.prepare('DELETE FROM academy_instructors WHERE id=?').run(Number(instructor.lastInsertRowid));
    db.prepare('DELETE FROM administrators WHERE id=?').run(Number(administrator.lastInsertRowid));
  }
});

test('Support ticket evidence is private and staff access is department/assignment scoped', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const password = `Support-${suffix}-Password!`;
  const customerA = db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
    VALUES (?, ?, ?, ?, 0)
  `).run(`IC-REC-SUPPORT-A-${suffix}`, 'Support Owner A', `support-owner-a-${suffix}@example.test`, await bcrypt.hash(password, 10));
  const customerB = db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
    VALUES (?, ?, ?, ?, 0)
  `).run(`IC-REC-SUPPORT-B-${suffix}`, 'Support Owner B', `support-owner-b-${suffix}@example.test`, await bcrypt.hash(password, 10));
  const customerAId = Number(customerA.lastInsertRowid);
  const customerBId = Number(customerB.lastInsertRowid);
  const identityA = Number(db.prepare(`
    INSERT INTO unified_user_identities (username,normalized_email,recipient_id,full_name,account_status,profile_visibility)
    VALUES (?, ?, ?, ?, 'ACTIVE', 'PRIVATE')
  `).run(`support-a-${suffix}`, `support-owner-a-${suffix}@example.test`, customerAId, 'Support Owner A').lastInsertRowid);
  const identityB = Number(db.prepare(`
    INSERT INTO unified_user_identities (username,normalized_email,recipient_id,full_name,account_status,profile_visibility)
    VALUES (?, ?, ?, ?, 'ACTIVE', 'PRIVATE')
  `).run(`support-b-${suffix}`, `support-owner-b-${suffix}@example.test`, customerBId, 'Support Owner B').lastInsertRowid);
  const staffRole = Number(db.prepare('INSERT INTO roles (name,permissions) VALUES (?,?)')
    .run(`SUPPORT_STAFF_${suffix}`, JSON.stringify(['support.manage'])).lastInsertRowid);
  const staffEmail = `support-staff-${suffix}@example.test`;
  const staffAdmin = Number(db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?, ?, ?, ?, 1)
  `).run('Scoped Support Staff', staffEmail, await bcrypt.hash(password, 10), staffRole).lastInsertRowid);
  const staffIdentity = Number(db.prepare(`
    INSERT INTO unified_user_identities (username,normalized_email,administrator_id,full_name,account_status,profile_visibility,email_verified)
    VALUES (?, ?, ?, ?, 'ACTIVE', 'PRIVATE', 1)
  `).run(`support-staff-${suffix}`, staffEmail, staffAdmin, 'Scoped Support Staff').lastInsertRowid);
  const departmentId = Number(db.prepare(`
    INSERT INTO unified_departments (name,slug,description,is_active) VALUES (?, ?, ?, 1)
  `).run(`Support Department ${suffix}`, `support-dept-${suffix}`, 'Isolated Support test').lastInsertRowid);
  db.prepare('INSERT INTO unified_department_memberships (identity_id,department_id,membership_role) VALUES (?, ?, ?)')
    .run(staffIdentity, departmentId, 'STAFF');
  const globalRole = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const globalEmail = `support-global-${suffix}@example.test`;
  const globalAdmin = Number(db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?, ?, ?, ?, 1)
  `).run('Support Global Admin', globalEmail, await bcrypt.hash(password, 10), globalRole.id).lastInsertRowid);
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  let ticketId = null;
  let otherTicketId = null;
  try {
    const login = async email => {
      const response = await fetch(`http://127.0.0.1:${port}/api/recipient/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password })
      });
      assert.equal(response.status, 200);
      return (response.headers.get('set-cookie') || '').split(';')[0];
    };
    const adminLogin = async email => {
      const response = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password })
      });
      assert.equal(response.status, 200);
      const cookie = (response.headers.get('set-cookie') || '').split(';')[0];
      const csrf = await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`, { headers: { Cookie: cookie } })).json();
      return { cookie, csrf: csrf.csrfToken };
    };
    const ownerCookie = await login(`support-owner-a-${suffix}@example.test`);
    const otherCookie = await login(`support-owner-b-${suffix}@example.test`);
    const ownerCsrf = (await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`, { headers: { Cookie: ownerCookie } })).json()).csrfToken;
    const otherCsrf = (await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`, { headers: { Cookie: otherCookie } })).json()).csrfToken;
    const missingCsrfForm = new FormData();
    missingCsrfForm.set('subject', 'Reject missing CSRF');
    missingCsrfForm.set('description', 'Support ticket creation must require CSRF.');
    missingCsrfForm.set('category', 'TECHNICAL PROBLEM');
    missingCsrfForm.set('priority', 'HIGH');
    const missingCsrf = await fetch(`http://127.0.0.1:${port}/api/support/tickets`, {
      method: 'POST', headers: { Cookie: ownerCookie }, body: missingCsrfForm
    });
    assert.equal(missingCsrf.status, 403);
    const form = new FormData();
    form.set('subject', 'Private attachment access test');
    form.set('description', 'Verify ownership and department access boundaries.');
    form.set('category', 'TECHNICAL PROBLEM');
    form.set('priority', 'HIGH');
    form.set('attachments', new Blob(['%PDF-1.4\nSupport attachment test'], { type: 'application/pdf' }), '../../support-evidence.pdf');
    const created = await fetch(`http://127.0.0.1:${port}/api/support/tickets`, {
      method: 'POST', headers: { Cookie: ownerCookie, 'X-CSRF-Token': ownerCsrf }, body: form
    });
    assert.equal(created.status, 201);
    const createdBody = await created.json();
    ticketId = createdBody.ticketId;

    const duplicate = new FormData();
    duplicate.set('subject', 'Private attachment access test');
    duplicate.set('description', 'Verify ownership and department access boundaries.');
    duplicate.set('category', 'TECHNICAL PROBLEM');
    duplicate.set('priority', 'HIGH');
    const duplicateResponse = await fetch(`http://127.0.0.1:${port}/api/support/tickets`, {
      method: 'POST', headers: { Cookie: ownerCookie, 'X-CSRF-Token': ownerCsrf }, body: duplicate
    });
    assert.equal(duplicateResponse.status, 409);

    const otherForm = new FormData();
    otherForm.set('subject', 'Cross-customer SQL marker');
    otherForm.set('description', 'This ticket must not leak through a search query.');
    otherForm.set('category', 'TECHNICAL PROBLEM');
    otherForm.set('priority', 'NORMAL');
    const otherCreated = await fetch(`http://127.0.0.1:${port}/api/support/tickets`, {
      method: 'POST', headers: { Cookie: otherCookie, 'X-CSRF-Token': otherCsrf }, body: otherForm
    });
    assert.equal(otherCreated.status, 201);
    otherTicketId = (await otherCreated.json()).ticketId;
    const injectionSearch = await fetch(
      `http://127.0.0.1:${port}/api/support/tickets?search=${encodeURIComponent("%') OR 1=1 --")}`,
      { headers: { Cookie: ownerCookie } }
    );
    assert.equal(injectionSearch.status, 200);
    assert.equal((await injectionSearch.json()).tickets.some(ticket => ticket.id === otherTicketId), false);

    const ownerDetail = await fetch(`http://127.0.0.1:${port}/api/support/tickets/${ticketId}`, { headers: { Cookie: ownerCookie } });
    assert.equal(ownerDetail.status, 200);
    const detail = await ownerDetail.json();
    assert.equal(detail.attachments.length, 1);
    assert.ok(!/[\\/]/.test(detail.attachments[0].original_filename));
    const ownerDownload = await fetch(`http://127.0.0.1:${port}/api/support/tickets/${ticketId}/attachments/${detail.attachments[0].id}`, { headers: { Cookie: ownerCookie } });
    assert.equal(ownerDownload.status, 200);
    assert.match(await ownerDownload.text(), /^%PDF-/);
    const crossCustomer = await fetch(`http://127.0.0.1:${port}/api/support/tickets/${ticketId}`, { headers: { Cookie: otherCookie } });
    assert.equal(crossCustomer.status, 404);
    const crossDownload = await fetch(`http://127.0.0.1:${port}/api/support/tickets/${ticketId}/attachments/${detail.attachments[0].id}`, { headers: { Cookie: otherCookie } });
    assert.equal(crossDownload.status, 404);

    const staff = await adminLogin(staffEmail);
    const unassigned = await fetch(`http://127.0.0.1:${port}/api/admin/support/tickets/${ticketId}`, { headers: { Cookie: staff.cookie } });
    assert.equal(unassigned.status, 404);
    const global = await adminLogin(globalEmail);
    const assign = await fetch(`http://127.0.0.1:${port}/api/admin/support/tickets/${ticketId}/assign`, {
      method: 'POST',
      headers: { Cookie: global.cookie, 'X-CSRF-Token': global.csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ identityId: staffIdentity, departmentId })
    });
    assert.equal(assign.status, 200);
    const assignedTicket = await fetch(`http://127.0.0.1:${port}/api/admin/support/tickets/${ticketId}`, { headers: { Cookie: staff.cookie } });
    assert.equal(assignedTicket.status, 200);
    const internal = await fetch(`http://127.0.0.1:${port}/api/admin/support/tickets/${ticketId}/internal-notes`, {
      method: 'POST',
      headers: { Cookie: staff.cookie, 'X-CSRF-Token': staff.csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: 'Private staff-only note.' })
    });
    assert.equal(internal.status, 201);
    const customerView = await (await fetch(`http://127.0.0.1:${port}/api/support/tickets/${ticketId}`, { headers: { Cookie: ownerCookie } })).json();
    assert.equal(customerView.messages.some(message => message.message === 'Private staff-only note.'), false);

    const invalidMime = new FormData();
    invalidMime.set('subject', 'Invalid upload signature');
    invalidMime.set('description', 'Reject a mismatched declared media type.');
    invalidMime.set('category', 'TECHNICAL PROBLEM');
    invalidMime.set('priority', 'NORMAL');
    invalidMime.set('attachments', new Blob(['%PDF-1.4\ninvalid mime'], { type: 'text/plain' }), 'invalid.pdf');
    const invalidUpload = await fetch(`http://127.0.0.1:${port}/api/support/tickets`, {
      method: 'POST', headers: { Cookie: ownerCookie, 'X-CSRF-Token': ownerCsrf }, body: invalidMime
    });
    assert.equal(invalidUpload.status, 400);

    const invalidSignature = new FormData();
    invalidSignature.set('subject', 'Reject invalid signature');
    invalidSignature.set('description', 'Reject an uploaded document with a false signature.');
    invalidSignature.set('category', 'TECHNICAL PROBLEM');
    invalidSignature.set('priority', 'NORMAL');
    invalidSignature.set('attachments', new Blob(['not a PDF'], { type: 'application/pdf' }), 'invalid-signature.pdf');
    const badSignature = await fetch(`http://127.0.0.1:${port}/api/support/tickets`, {
      method: 'POST', headers: { Cookie: ownerCookie, 'X-CSRF-Token': ownerCsrf }, body: invalidSignature
    });
    assert.equal(badSignature.status, 400);

    const oversized = new FormData();
    oversized.set('subject', 'Reject oversized evidence');
    oversized.set('description', 'Support evidence must respect the per-file size limit.');
    oversized.set('category', 'TECHNICAL PROBLEM');
    oversized.set('priority', 'NORMAL');
    oversized.set('attachments', new Blob([new Uint8Array(10 * 1024 * 1024 + 1)], { type: 'text/plain' }), 'oversized.txt');
    const oversizedResponse = await fetch(`http://127.0.0.1:${port}/api/support/tickets`, {
      method: 'POST', headers: { Cookie: ownerCookie, 'X-CSRF-Token': ownerCsrf }, body: oversized
    });
    assert.equal(oversizedResponse.status, 413);

    assert.equal(db.prepare(`
      SELECT COUNT(*) AS count FROM audit_logs
      WHERE entity_type='support_ticket' AND entity_id=? AND action='SUPPORT_TICKET_CREATED'
    `).get(String(ticketId)).count, 1);

    const remove = await fetch(`http://127.0.0.1:${port}/api/support/tickets/${ticketId}/attachments/${detail.attachments[0].id}`, {
      method: 'DELETE', headers: { Cookie: ownerCookie, 'X-CSRF-Token': ownerCsrf }
    });
    assert.equal(remove.status, 200);
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (ticketId) {
      for (const file of db.prepare('SELECT storage_key FROM support_ticket_attachments WHERE ticket_id=?').all(ticketId)) {
        fs.rmSync(path.join(projectRoot, 'data', 'support-uploads', file.storage_key), { force: true });
      }
      db.prepare('DELETE FROM support_escalations WHERE ticket_id=?').run(ticketId);
      db.prepare('DELETE FROM support_sla_events WHERE ticket_id=?').run(ticketId);
      db.prepare('DELETE FROM support_ticket_attachments WHERE ticket_id=?').run(ticketId);
      db.prepare('DELETE FROM support_ticket_messages WHERE ticket_id=?').run(ticketId);
      db.prepare('DELETE FROM support_ticket_status_history WHERE ticket_id=?').run(ticketId);
      db.prepare('DELETE FROM support_ticket_assignment_history WHERE ticket_id=?').run(ticketId);
      db.prepare('DELETE FROM support_tickets WHERE id=?').run(ticketId);
      db.prepare("DELETE FROM audit_logs WHERE entity_type='support_ticket' AND entity_id=?").run(String(ticketId));
    }
    if (otherTicketId) {
      db.prepare('DELETE FROM support_escalations WHERE ticket_id=?').run(otherTicketId);
      db.prepare('DELETE FROM support_sla_events WHERE ticket_id=?').run(otherTicketId);
      db.prepare('DELETE FROM support_ticket_status_history WHERE ticket_id=?').run(otherTicketId);
      db.prepare('DELETE FROM support_ticket_assignment_history WHERE ticket_id=?').run(otherTicketId);
      db.prepare('DELETE FROM support_tickets WHERE id=?').run(otherTicketId);
      db.prepare("DELETE FROM audit_logs WHERE entity_type='support_ticket' AND entity_id=?").run(String(otherTicketId));
    }
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id IN (?,?)').run('recipient', customerAId, customerBId);
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id IN (?,?)').run('admin', staffAdmin, globalAdmin);
    db.prepare('DELETE FROM unified_notifications WHERE identity_id IN (?,?,?,?)').run(identityA, identityB, staffIdentity, db.prepare('SELECT id FROM unified_user_identities WHERE administrator_id=?').get(globalAdmin)?.id || -1);
    db.prepare('DELETE FROM unified_department_memberships WHERE identity_id=?').run(staffIdentity);
    db.prepare('DELETE FROM unified_user_identities WHERE recipient_id IN (?,?)').run(customerAId, customerBId);
    db.prepare('DELETE FROM unified_user_identities WHERE administrator_id IN (?,?)').run(staffAdmin, globalAdmin);
    db.prepare('DELETE FROM audit_logs WHERE administrator_id IN (?,?)').run(staffAdmin, globalAdmin);
    db.prepare('DELETE FROM administrators WHERE id IN (?,?)').run(staffAdmin, globalAdmin);
    db.prepare('DELETE FROM roles WHERE id=?').run(staffRole);
    db.prepare('DELETE FROM unified_departments WHERE id=?').run(departmentId);
    db.prepare('DELETE FROM recipients WHERE id IN (?,?)').run(customerAId, customerBId);
  }
});

test('Support SLA calendars honor configured hours and breach processing is idempotent', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const departmentId = Number(db.prepare(`
    INSERT INTO unified_departments (name,slug,description,is_active) VALUES (?, ?, ?, 1)
  `).run(`SLA Department ${suffix}`, `sla-dept-${suffix}`, 'Isolated SLA test').lastInsertRowid);
  const hours = { 1: { start: '09:00', end: '17:00' }, 2: { start: '09:00', end: '17:00' },
    3: { start: '09:00', end: '17:00' }, 4: { start: '09:00', end: '17:00' },
    5: { start: '09:00', end: '17:00' } };
  let recipientId;
  let identityId;
  let ticketId;
  try {
    db.prepare(`
      INSERT INTO support_sla_calendars (department_id,timezone,weekly_hours_json,holiday_dates_json)
      VALUES (?, 'UTC', ?, ?)
    `).run(departmentId, JSON.stringify(hours), JSON.stringify(['2026-12-21']));
    const deadline = await addSlaMinutes(db, '2026-12-18T16:30:00.000Z', 60, departmentId);
    assert.equal(deadline, '2026-12-22T09:30:00.000Z');
    assert.equal(await businessMinutesBetween(db, '2026-12-18T16:30:00.000Z', deadline, departmentId), 60);

    recipientId = Number(db.prepare(`
      INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
      VALUES (?, ?, ?, ?, 0)
    `).run(`IC-REC-SLA-${suffix}`, 'SLA Test Customer', `sla-${suffix}@example.test`, 'not-used').lastInsertRowid);
    identityId = Number(db.prepare(`
      INSERT INTO unified_user_identities (username,normalized_email,recipient_id,full_name,account_status,profile_visibility)
      VALUES (?, ?, ?, ?, 'ACTIVE', 'PRIVATE')
    `).run(`sla-${suffix}`, `sla-${suffix}@example.test`, recipientId, 'SLA Test Customer').lastInsertRowid);
    ticketId = Number(db.prepare(`
      INSERT INTO support_tickets (ticket_number,identity_id,subject,description,category,department_id,priority,status)
      VALUES (?, ?, 'SLA sweep test', 'Verify duplicate-safe breach processing.', 'GENERAL INQUIRY', ?, 'TEST', 'OPEN')
    `).run(`IC-TKT-SLA-${suffix}`, identityId, departmentId).lastInsertRowid);
    const eventId = Number(db.prepare(`
      INSERT INTO support_sla_events (ticket_id,event_type,deadline_at,cycle_number)
      VALUES (?, 'FIRST_RESPONSE', '2020-01-01T00:00:00.000Z', 1)
    `).run(ticketId).lastInsertRowid);
    db.prepare(`
      INSERT INTO support_sla_escalation_rules (department_id,priority,event_type,escalated_to_identity_id,is_active)
      VALUES (?, 'TEST', 'FIRST_RESPONSE', NULL, 1)
    `).run(departmentId);
    const firstRun = await runSlaSweep(db, new Date('2026-12-22T12:00:00.000Z'));
    const secondRun = await runSlaSweep(db, new Date('2026-12-22T12:01:00.000Z'));
    assert.deepEqual(firstRun, [{ ticketId, eventType: 'FIRST_RESPONSE', escalationRuleId: db.prepare(`
      SELECT id FROM support_sla_escalation_rules WHERE department_id=? AND priority='TEST' AND event_type='FIRST_RESPONSE'
    `).get(departmentId).id }]);
    assert.deepEqual(secondRun, []);
    assert.equal(db.prepare('SELECT breached FROM support_sla_events WHERE id=?').get(eventId).breached, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM support_escalations WHERE sla_event_id=?').get(eventId).count, 1);
  } finally {
    if (ticketId) {
      db.prepare('DELETE FROM support_escalations WHERE ticket_id=?').run(ticketId);
      db.prepare('DELETE FROM support_sla_events WHERE ticket_id=?').run(ticketId);
      db.prepare('DELETE FROM support_tickets WHERE id=?').run(ticketId);
      db.prepare("DELETE FROM audit_logs WHERE entity_type='support_ticket' AND entity_id=?").run(String(ticketId));
    }
    if (departmentId) {
      db.prepare('DELETE FROM support_sla_escalation_rules WHERE department_id=?').run(departmentId);
      db.prepare('DELETE FROM support_sla_calendars WHERE department_id=?').run(departmentId);
      db.prepare('DELETE FROM unified_departments WHERE id=?').run(departmentId);
    }
    if (identityId) db.prepare('DELETE FROM unified_user_identities WHERE id=?').run(identityId);
    if (recipientId) db.prepare('DELETE FROM recipients WHERE id=?').run(recipientId);
  }
});

test('Support knowledge articles publish through review and FAQ feedback updates real counts', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const role = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const password = `Help-${suffix}-Password!`;
  const adminEmail = `help-admin-${suffix}@example.test`;
  const adminId = Number(db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?, ?, ?, ?, 1)
  `).run('Help Review Admin', adminEmail, await bcrypt.hash(password, 10), role.id).lastInsertRowid);
  const customerId = Number(db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
    VALUES (?, ?, ?, ?, 0)
  `).run(`IC-REC-HELP-${suffix}`, 'Help Feedback User', `help-user-${suffix}@example.test`, await bcrypt.hash(password, 10)).lastInsertRowid);
  const identityId = Number(db.prepare(`
    INSERT INTO unified_user_identities (username,normalized_email,recipient_id,full_name,account_status,profile_visibility)
    VALUES (?, ?, ?, ?, 'ACTIVE', 'PRIVATE')
  `).run(`help-user-${suffix}`, `help-user-${suffix}@example.test`, customerId, 'Help Feedback User').lastInsertRowid);
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  let articleId;
  let faqId;
  try {
    const adminLogin = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: adminEmail, password })
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = (adminLogin.headers.get('set-cookie') || '').split(';')[0];
    const adminCsrf = (await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`, { headers: { Cookie: adminCookie } })).json()).csrfToken;
    const adminHeaders = { Cookie: adminCookie, 'X-CSRF-Token': adminCsrf, 'Content-Type': 'application/json' };
    const slug = `support-help-${suffix}`;
    const createArticle = await fetch(`http://127.0.0.1:${port}/api/admin/support/knowledge/articles`, {
      method: 'POST', headers: adminHeaders,
      body: JSON.stringify({ title: 'Support lifecycle test', slug, category: 'Support', content: '<script>not executable</script>' })
    });
    assert.equal(createArticle.status, 201);
    articleId = (await createArticle.json()).articleId;
    assert.equal((await (await fetch(`http://127.0.0.1:${port}/api/help/articles?q=${encodeURIComponent(slug)}`)).json()).articles.length, 0);
    const submit = await fetch(`http://127.0.0.1:${port}/api/admin/support/knowledge/articles/${articleId}/submit`, {
      method: 'POST', headers: { Cookie: adminCookie, 'X-CSRF-Token': adminCsrf }
    });
    assert.equal(submit.status, 200);
    const publish = await fetch(`http://127.0.0.1:${port}/api/admin/support/knowledge/articles/${articleId}/review`, {
      method: 'POST', headers: adminHeaders, body: JSON.stringify({ decision: 'PUBLISHED' })
    });
    assert.equal(publish.status, 200);
    const article = await fetch(`http://127.0.0.1:${port}/api/help/articles/${slug}`);
    assert.equal(article.status, 200);
    assert.equal((await article.json()).article.content, '<script>not executable</script>');
    assert.equal(db.prepare('SELECT view_count FROM help_articles WHERE id=?').get(articleId).view_count, 1);

    const faq = await fetch(`http://127.0.0.1:${port}/api/admin/support/knowledge/faqs`, {
      method: 'POST', headers: adminHeaders,
      body: JSON.stringify({ category: 'Support', question: `Feedback ${suffix}`, answer: 'Answer text', isPublished: true })
    });
    assert.equal(faq.status, 201);
    faqId = (await faq.json()).faqId;
    const customerLogin = await fetch(`http://127.0.0.1:${port}/api/recipient/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `help-user-${suffix}@example.test`, password })
    });
    assert.equal(customerLogin.status, 200);
    const customerCookie = (customerLogin.headers.get('set-cookie') || '').split(';')[0];
    const customerCsrf = (await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`, { headers: { Cookie: customerCookie } })).json()).csrfToken;
    for (const helpful of [true, false]) {
      const feedback = await fetch(`http://127.0.0.1:${port}/api/help/faqs/${faqId}/feedback`, {
        method: 'POST', headers: { Cookie: customerCookie, 'X-CSRF-Token': customerCsrf, 'Content-Type': 'application/json' },
        body: JSON.stringify({ helpful })
      });
      assert.equal(feedback.status, 200);
    }
    const faqCounts = db.prepare('SELECT helpful_count,not_helpful_count FROM support_faqs WHERE id=?').get(faqId);
    assert.equal(faqCounts.helpful_count, 0);
    assert.equal(faqCounts.not_helpful_count, 1);
    const unpublish = await fetch(`http://127.0.0.1:${port}/api/admin/support/knowledge/articles/${articleId}/unpublish`, {
      method: 'POST', headers: { Cookie: adminCookie, 'X-CSRF-Token': adminCsrf }
    });
    assert.equal(unpublish.status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/help/articles/${slug}`)).status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (articleId) {
      db.prepare('DELETE FROM support_article_views WHERE article_id=?').run(articleId);
      db.prepare('DELETE FROM help_articles WHERE id=?').run(articleId);
    }
    if (faqId) {
      db.prepare('DELETE FROM support_faq_feedback WHERE faq_id=?').run(faqId);
      db.prepare('DELETE FROM support_faqs WHERE id=?').run(faqId);
    }
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id IN (?,?)').run('recipient', customerId, customerId);
    db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('admin', adminId);
    db.prepare('DELETE FROM unified_notifications WHERE identity_id=?').run(identityId);
    db.prepare('DELETE FROM unified_user_identities WHERE recipient_id=?').run(customerId);
    db.prepare('DELETE FROM unified_user_identities WHERE administrator_id=?').run(adminId);
    db.prepare('DELETE FROM audit_logs WHERE administrator_id=?').run(adminId);
    db.prepare('DELETE FROM administrators WHERE id=?').run(adminId);
    db.prepare('DELETE FROM recipients WHERE id=?').run(customerId);
  }
});

test('Academy exam enrollment, question privacy, grading and certificate journey', async () => {
  const suffix=`${process.pid}-${Date.now()}`;
  const role=db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const adminPassword=`AcademyAdmin-${suffix}-Password!`;
  const adminEmail=`academy-admin-${suffix}@example.test`;
  const adminId=Number(db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?, ?, ?, ?, 1)
  `).run('Academy Workflow Admin',adminEmail,await bcrypt.hash(adminPassword,12),role.id).lastInsertRowid);
  const studentPassword=`AcademyStudent-${suffix}-Password!`;
  const studentIds=[];
  for(const [index,name] of ['Exam Student','Failing Student'].entries()){
    studentIds.push(Number(db.prepare(`
      INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
      VALUES (?, ?, ?, ?, 0)
    `).run(`IC-REC-EXAM-${suffix}-${index}`,name,`academy-student-${suffix}-${index}@example.test`,await bcrypt.hash(studentPassword,12)).lastInsertRowid));
  }
  const category=db.prepare("SELECT id FROM academy_categories WHERE slug='computer-skills'").get();
  const courseIds=[];
  const lessonIds=[];
  for(const [index,title] of ['Workflow Test Course','Other Course'].entries()){
    const courseId=Number(db.prepare(`
      INSERT INTO academy_courses
        (category_id,slug,title,description,learning_objectives,difficulty,duration_minutes,access_type,price_minor,currency,status,is_featured,created_by)
      VALUES (?, ?, ?, 'Isolated examination workflow fixture', '[]', 'BEGINNER', 60, 'FREE', 0, 'PKR', 'PUBLISHED', 0, ?)
    `).run(category.id,`academy-workflow-${suffix}-${index}`,title,adminId).lastInsertRowid);
    courseIds.push(courseId);
    const moduleId=Number(db.prepare(`
      INSERT INTO academy_modules (course_id,title,description,sort_order,is_published,is_archived)
      VALUES (?, 'Workflow module', 'Test module', 10, 1, 0)
    `).run(courseId).lastInsertRowid);
    lessonIds.push(Number(db.prepare(`
      INSERT INTO academy_lessons (module_id,course_id,title,content,lesson_type,duration_minutes,sort_order,is_published,is_archived)
      VALUES (?, ?, 'Workflow lesson', 'Test learning content', 'TEXT', 5, 10, 1, 0)
    `).run(moduleId,courseId).lastInsertRowid));
  }

  const server=app.listen(0);
  await new Promise(resolve=>server.once('listening',resolve));
  const port=server.address().port;
  const base=`http://127.0.0.1:${port}`;
  const cookies=[];
  let enrollmentIds=[],questionIds=[],examIds=[],attemptIds=[],certificateId=null,documentId=null,
    programmeCertificateId=null,programmeDocumentId=null,programmeId=null;
  const jsonRequest=(url,method,body,cookie,csrf)=>fetch(`${base}${url}`,{
    method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{}),...(csrf?{'X-CSRF-Token':csrf}:{})},
    body:body===undefined?undefined:JSON.stringify(body)
  });
  const safe=fn=>{try{fn();}catch(error){console.error('Academy workflow cleanup failed:',error.message);}};
  try{
    const adminLogin=await jsonRequest('/api/admin/login','POST',{email:adminEmail,password:adminPassword});
    assert.equal(adminLogin.status,200);
    const adminCookie=(adminLogin.headers.get('set-cookie')||'').split(';')[0];
    cookies.push(['admin',adminId]);
    const adminCsrf=(await (await fetch(`${base}/api/auth/csrf`,{headers:{Cookie:adminCookie}})).json()).csrfToken;
    const adminCall=(url,method,body)=>jsonRequest(url,method,body,adminCookie,adminCsrf);

    for(let index=0;index<studentIds.length;index++){
      const login=await jsonRequest('/api/recipient/login','POST',{email:`academy-student-${suffix}-${index}@example.test`,password:studentPassword});
      assert.equal(login.status,200);
      const cookie=(login.headers.get('set-cookie')||'').split(';')[0];
      cookies.push(['recipient',studentIds[index]]);
      const csrf=(await (await fetch(`${base}/api/auth/csrf`,{headers:{Cookie:cookie}})).json()).csrfToken;
      enrollmentIds.push({cookie,csrf,recipientId:studentIds[index]});
    }

    const courseSlugs=courseIds.map((_,index)=>`academy-workflow-${suffix}-${index}`);
    const initialEnrollment=await jsonRequest('/api/recipient/academy/enroll','POST',{courseSlug:courseSlugs[0]},enrollmentIds[0].cookie,enrollmentIds[0].csrf);
    assert.equal(initialEnrollment.status,201);
    enrollmentIds[0].id=(await initialEnrollment.json()).enrollmentId;
    const duplicateEnrollment=await jsonRequest('/api/recipient/academy/enroll','POST',{courseSlug:courseSlugs[0]},enrollmentIds[0].cookie,enrollmentIds[0].csrf);
    assert.equal(duplicateEnrollment.status,200);
    assert.equal((await duplicateEnrollment.json()).alreadyEnrolled,true);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM academy_enrollments WHERE recipient_id=? AND course_id=?').get(studentIds[0],courseIds[0]).count,1);

    const outsiderLearning=await fetch(`${base}/api/recipient/academy/courses/${courseSlugs[0]}/learning`,{headers:{Cookie:enrollmentIds[1].cookie}});
    assert.equal(outsiderLearning.status,403);
    const dashboard=await fetch(`${base}/api/recipient/academy`,{headers:{Cookie:enrollmentIds[0].cookie}});
    assert.equal(dashboard.status,200);
    assert.ok((await dashboard.json()).enrollments.some(enrollment=>enrollment.slug===courseSlugs[0]));
    const overview=await fetch(`${base}/api/academy/courses/${courseSlugs[0]}`);
    assert.equal(overview.status,200);
    assert.equal((await overview.json()).modules[0].lessons[0].title,'Workflow lesson');
    const programmeCreate=await adminCall('/api/admin/academy/programmes','POST',{
      name:`Workflow Programme ${suffix}`,description:'Programme certificate integration test',
      requiredCourseIds:[courseIds[0]],optionalCourseIds:[courseIds[1]]
    });
    assert.equal(programmeCreate.status,201);
    programmeId=(await programmeCreate.json()).programmeId;
    const programmeAssign=await adminCall(`/api/admin/academy/programmes/${programmeId}/students`,'POST',{recipientId:studentIds[0]});
    assert.equal(programmeAssign.status,201);
    const initialProgrammeProgress=await fetch(`${base}/api/recipient/academy/programme-progress`,{headers:{Cookie:enrollmentIds[0].cookie}});
    assert.equal(initialProgrammeProgress.status,200);
    const initialProgramme=(await initialProgrammeProgress.json()).programmes[0];
    assert.equal(initialProgramme.totalRequired,1);
    assert.equal(initialProgramme.completedRequired,0);
    assert.equal(initialProgramme.remainingCourses[0].title,'Workflow Test Course');
    const arbitraryResult=await adminCall(`/api/admin/academy/enrollments/${enrollmentIds[0].id}/result`,'POST',{score:100});
    assert.equal(arbitraryResult.status,400);
    const requirements=await adminCall(`/api/admin/academy/courses/${courseIds[0]}/requirements`,'PUT',{
      requireAllLessons:true,requireExamPass:true,requireFinalProject:false,
      minimumApprovedAssignments:0,minimumOverallScore:60,minimumProgress:100,minimumAttendance:0,minimumFinalScore:60
    });
    assert.equal(requirements.status,200);

    const missingOptions=await adminCall('/api/admin/academy/questions','POST',{
      courseId:courseIds[0],prompt:'Invalid options question',questionType:'MULTIPLE_CHOICE',marks:1,options:[]
    });
    assert.equal(missingOptions.status,400);
    const invalidType=await adminCall('/api/admin/academy/questions','POST',{
      courseId:courseIds[0],prompt:'Invalid type question',questionType:'NOT_A_QUESTION',marks:1
    });
    assert.equal(invalidType.status,400);

    const multipleChoice=await adminCall('/api/admin/academy/questions','POST',{
      courseId:courseIds[0],prompt:'Select the approved answer.',questionType:'MULTIPLE_CHOICE',marks:10,
      options:[{text:'Approved answer',isCorrect:true},{text:'Other answer',isCorrect:false}]
    });
    assert.equal(multipleChoice.status,201);
    questionIds.push((await multipleChoice.json()).questionId);
    const otherQuestion=await adminCall('/api/admin/academy/questions','POST',{
      courseId:courseIds[1],prompt:'Other-course answer.',questionType:'MULTIPLE_CHOICE',marks:10,
      options:[{text:'Other correct',isCorrect:true},{text:'Other wrong',isCorrect:false}]
    });
    assert.equal(otherQuestion.status,201);
    questionIds.push((await otherQuestion.json()).questionId);

    assert.equal((await adminCall(`/api/admin/academy/courses/${courseIds[1]}/status`,'POST',{status:'DRAFT'})).status,200);
    const readinessResponse=await adminCall(`/api/admin/academy/courses/${courseIds[1]}/readiness`,'GET');
    assert.equal(readinessResponse.status,200);
    const draftReadiness=(await readinessResponse.json()).readiness;
    assert.equal(draftReadiness.ready,false);
    assert.equal(draftReadiness.checklist.find(item=>item.key==='examination').ready,false);
    const prematureCoursePublish=await adminCall(`/api/admin/academy/courses/${courseIds[1]}/status`,'POST',{status:'PUBLISHED'});
    assert.equal(prematureCoursePublish.status,409);
    assert.equal(db.prepare('SELECT status FROM academy_courses WHERE id=?').get(courseIds[1]).status,'DRAFT');

    const emptyExam=await adminCall('/api/admin/academy/exams','POST',{
      courseId:courseIds[1],title:'Unconfigured exam',durationMinutes:10,totalMarks:10,passingMarks:5,questionCount:1
    });
    assert.equal(emptyExam.status,201);
    const emptyExamId=(await emptyExam.json()).examId;
    examIds.push(emptyExamId);
    const examPreview=await adminCall(`/api/admin/academy/exams/${emptyExamId}/preview`,'GET');
    assert.equal(examPreview.status,200);
    const examPreviewBody=await examPreview.json();
    assert.equal(examPreviewBody.questions.length,0);
    assert.ok(examPreviewBody.configurationErrors.length>0);
    const rejectEmptyPublish=await adminCall(`/api/admin/academy/exams/${emptyExamId}/status`,'POST',{action:'PUBLISH'});
    assert.equal(rejectEmptyPublish.status,409);

    const exam=await adminCall('/api/admin/academy/exams','POST',{
      courseId:courseIds[0],title:'Workflow Examination',durationMinutes:30,totalMarks:10,passingMarks:6,
      questionCount:1,attemptsAllowed:2,retakeWaitMinutes:0,status:'PUBLISHED'
    });
    assert.equal(exam.status,201);
    const examBody=await exam.json();
    const examId=examBody.examId;
    examIds.push(examId);
    assert.equal(examBody.status,'DRAFT');
    const wrongCourseLink=await adminCall(`/api/admin/academy/exams/${examId}/questions`,'PUT',{questions:[{questionId:questionIds[1],marks:10}]});
    assert.equal(wrongCourseLink.status,400);
    const links=await adminCall(`/api/admin/academy/exams/${examId}/questions`,'PUT',{questions:[{questionId:questionIds[0],marks:10}]});
    assert.equal(links.status,200);
    const publish=await adminCall(`/api/admin/academy/exams/${examId}/status`,'POST',{action:'PUBLISH'});
    assert.equal(publish.status,200);

    const otherExam=await adminCall('/api/admin/academy/exams','POST',{
      courseId:courseIds[1],title:'Other course examination',durationMinutes:20,totalMarks:10,passingMarks:5,questionCount:1
    });
    assert.equal(otherExam.status,201);
    const otherExamId=(await otherExam.json()).examId;
    examIds.push(otherExamId);
    assert.equal((await adminCall(`/api/admin/academy/exams/${otherExamId}/questions`,'PUT',{questions:[{questionId:questionIds[1],marks:10}]})).status,200);
    const configuredPreview=await adminCall(`/api/admin/academy/exams/${otherExamId}/preview`,'GET');
    assert.equal(configuredPreview.status,200);
    const configuredPreviewBody=await configuredPreview.json();
    assert.equal(configuredPreviewBody.questions.length,1);
    assert.equal(configuredPreviewBody.questions[0].options.filter(option=>option.is_correct).length,1);
    const studentPreview=await fetch(`${base}/api/admin/academy/exams/${otherExamId}/preview`,{headers:{Cookie:enrollmentIds[0].cookie}});
    assert.equal(studentPreview.status,401);
    assert.equal((await adminCall(`/api/admin/academy/exams/${otherExamId}/status`,'POST',{action:'PUBLISH'})).status,200);

    const studentExamList=await fetch(`${base}/api/recipient/academy/exams`,{headers:{Cookie:enrollmentIds[0].cookie}});
    assert.equal(studentExamList.status,200);
    const beforeLessons=(await studentExamList.json()).exams.find(item=>item.id===examId);
    assert.equal(beforeLessons.canStart,false);
    assert.equal(JSON.stringify(beforeLessons).includes('assigned_student_ids'),false);
    const prematureStart=await jsonRequest(`/api/recipient/academy/exams/${examId}/start`,'POST',{},enrollmentIds[0].cookie,enrollmentIds[0].csrf);
    assert.equal(prematureStart.status,409);
    const wrongCourseStart=await jsonRequest(`/api/recipient/academy/exams/${otherExamId}/start`,'POST',{},enrollmentIds[0].cookie,enrollmentIds[0].csrf);
    assert.equal(wrongCourseStart.status,404);

    const lessonAccess=await jsonRequest(`/api/recipient/academy/lessons/${lessonIds[0]}/access`,'POST',{},enrollmentIds[0].cookie,enrollmentIds[0].csrf);
    assert.equal(lessonAccess.status,200);
    const lessonComplete=await jsonRequest(`/api/recipient/academy/lessons/${lessonIds[0]}/complete`,'POST',{},enrollmentIds[0].cookie,enrollmentIds[0].csrf);
    assert.equal(lessonComplete.status,200);
    const availableExams=await (await fetch(`${base}/api/recipient/academy/exams`,{headers:{Cookie:enrollmentIds[0].cookie}})).json();
    assert.equal(availableExams.exams.find(item=>item.id===examId).canStart,true);

    const notEnrolledStart=await jsonRequest(`/api/recipient/academy/exams/${examId}/start`,'POST',{},enrollmentIds[1].cookie,enrollmentIds[1].csrf);
    assert.equal(notEnrolledStart.status,403);
    const started=await jsonRequest(`/api/recipient/academy/exams/${examId}/start`,'POST',{},enrollmentIds[0].cookie,enrollmentIds[0].csrf);
    assert.equal(started.status,201);
    const firstAttempt=await started.json();
    attemptIds.push(firstAttempt.attemptId);
    assert.equal(firstAttempt.questions.length,1);
    assert.equal(firstAttempt.questions[0].options.length,2);
    assert.equal(JSON.stringify(firstAttempt).includes('answer_key_json'),false);
    assert.equal(JSON.stringify(firstAttempt).includes('is_correct'),false);
    const crossQuestion=await jsonRequest(`/api/recipient/academy/exam-attempts/${firstAttempt.attemptId}/answers`,'POST',{
      questionId:questionIds[1],answer:'Other correct'
    },enrollmentIds[0].cookie,enrollmentIds[0].csrf);
    assert.equal(crossQuestion.status,400);
    const wrongOwner=await jsonRequest(`/api/recipient/academy/exam-attempts/${firstAttempt.attemptId}/answers`,'POST',{
      questionId:questionIds[0],answer:'Approved answer'
    },enrollmentIds[1].cookie,enrollmentIds[1].csrf);
    assert.equal(wrongOwner.status,403);
    assert.equal((await jsonRequest(`/api/recipient/academy/exam-attempts/${firstAttempt.attemptId}/answers`,'POST',{
      questionId:questionIds[0],answer:'Other answer'
    },enrollmentIds[0].cookie,enrollmentIds[0].csrf)).status,200);
    const resumed=await jsonRequest(`/api/recipient/academy/exams/${examId}/start`,'POST',{},enrollmentIds[0].cookie,enrollmentIds[0].csrf);
    assert.equal(resumed.status,200);
    const resumedBody=await resumed.json();
    assert.equal(resumedBody.resumed,true);
    assert.equal(resumedBody.questions.length,1);
    assert.equal(resumedBody.answers[0].answer,'Other answer');
    const firstSubmit=await jsonRequest(`/api/recipient/academy/exam-attempts/${firstAttempt.attemptId}/submit`,'POST',{},enrollmentIds[0].cookie,enrollmentIds[0].csrf);
    assert.equal(firstSubmit.status,200);
    assert.equal((await firstSubmit.json()).result.passed,false);
    const resultsAfterFail=await (await fetch(`${base}/api/recipient/academy/exams`,{headers:{Cookie:enrollmentIds[0].cookie}})).json();
    assert.equal(resultsAfterFail.exams.find(item=>item.id===examId).latestAttempt.passed,false);
    const beforeEnrollmentCertificates=await fetch(`${base}/api/recipient/academy/certificates`,{headers:{Cookie:enrollmentIds[1].cookie}});
    assert.equal(beforeEnrollmentCertificates.status,200);
    assert.equal((await beforeEnrollmentCertificates.json()).certificates.length,0);

    const retake=await jsonRequest(`/api/recipient/academy/exams/${examId}/start`,'POST',{},enrollmentIds[0].cookie,enrollmentIds[0].csrf);
    assert.equal(retake.status,201);
    const secondAttempt=await retake.json();
    attemptIds.push(secondAttempt.attemptId);
    assert.equal((await jsonRequest(`/api/recipient/academy/exam-attempts/${secondAttempt.attemptId}/answers`,'POST',{
      questionId:questionIds[0],answer:'Approved answer'
    },enrollmentIds[0].cookie,enrollmentIds[0].csrf)).status,200);
    const passedSubmit=await jsonRequest(`/api/recipient/academy/exam-attempts/${secondAttempt.attemptId}/submit`,'POST',{},enrollmentIds[0].cookie,enrollmentIds[0].csrf);
    assert.equal(passedSubmit.status,200);
    const passedSubmitBody=await passedSubmit.json();
    const passedResult=passedSubmitBody.result;
    assert.equal(passedResult.score,10);
    assert.equal(passedResult.passed,true);
    assert.equal(passedSubmitBody.certificates.individual.length,1);
    assert.equal(passedSubmitBody.certificates.final.length,1);
    assert.equal((await adminCall(`/api/admin/academy/exams/${examId}/questions`,'PUT',{questions:[{questionId:questionIds[0],marks:10}]})).status,409);
    assert.equal((await adminCall(`/api/admin/academy/questions/${questionIds[0]}`,'PUT',{})).status,409);
    assert.equal((await adminCall(`/api/admin/academy/exam-attempts/${secondAttempt.attemptId}/grade`,'POST',{answers:[]})).status,409);
    assert.equal((await jsonRequest(`/api/admin/academy/exam-attempts/${secondAttempt.attemptId}/grade`,'POST',{answers:[]},enrollmentIds[0].cookie,enrollmentIds[0].csrf)).status,401);

    const manualQuestion=await adminCall('/api/admin/academy/questions','POST',{
      courseId:courseIds[0],prompt:'Explain the verified workflow.',questionType:'SHORT_ANSWER',marks:5
    });
    assert.equal(manualQuestion.status,201);
    const manualQuestionId=(await manualQuestion.json()).questionId;
    questionIds.push(manualQuestionId);
    const manualExamResponse=await adminCall('/api/admin/academy/exams','POST',{
      courseId:courseIds[0],title:'Manual grading examination',durationMinutes:20,totalMarks:5,passingMarks:3,questionCount:1
    });
    assert.equal(manualExamResponse.status,201);
    const manualExamId=(await manualExamResponse.json()).examId;
    examIds.push(manualExamId);
    assert.equal((await adminCall(`/api/admin/academy/exams/${manualExamId}/questions`,'PUT',{questions:[{questionId:manualQuestionId,marks:5}]})).status,200);
    assert.equal((await adminCall(`/api/admin/academy/exams/${manualExamId}/status`,'POST',{action:'PUBLISH'})).status,200);
    const manualStart=await jsonRequest(`/api/recipient/academy/exams/${manualExamId}/start`,'POST',{},enrollmentIds[0].cookie,enrollmentIds[0].csrf);
    assert.equal(manualStart.status,201);
    const manualAttempt=await manualStart.json();
    attemptIds.push(manualAttempt.attemptId);
    assert.equal((await jsonRequest(`/api/recipient/academy/exam-attempts/${manualAttempt.attemptId}/answers`,'POST',{
      questionId:manualQuestionId,answer:'Verified response'
    },enrollmentIds[0].cookie,enrollmentIds[0].csrf)).status,200);
    const manualSubmit=await jsonRequest(`/api/recipient/academy/exam-attempts/${manualAttempt.attemptId}/submit`,'POST',{},enrollmentIds[0].cookie,enrollmentIds[0].csrf);
    assert.equal(manualSubmit.status,200);
    assert.equal((await manualSubmit.json()).status,'SUBMITTED');
    const graded=await adminCall(`/api/admin/academy/exam-attempts/${manualAttempt.attemptId}/grade`,'POST',{
      answers:[{questionId:manualQuestionId,marks:4,feedback:'Clear answer.'}]
    });
    assert.equal(graded.status,200);
    assert.equal((await graded.json()).passed,true);
    assert.equal((await adminCall(`/api/admin/academy/exam-attempts/${manualAttempt.attemptId}/grade`,'POST',{
      answers:[{questionId:manualQuestionId,marks:4}]
    })).status,409);

    const secondEnrollment=await jsonRequest('/api/recipient/academy/enroll','POST',{courseSlug:courseSlugs[0]},enrollmentIds[1].cookie,enrollmentIds[1].csrf);
    assert.equal(secondEnrollment.status,201);
    enrollmentIds[1].id=(await secondEnrollment.json()).enrollmentId;
    assert.equal((await adminCall(`/api/admin/academy/programmes/${programmeId}/students`,'POST',{recipientId:studentIds[1]})).status,201);
    const secondAccess=await jsonRequest(`/api/recipient/academy/lessons/${lessonIds[0]}/access`,'POST',{},enrollmentIds[1].cookie,enrollmentIds[1].csrf);
    assert.equal(secondAccess.status,200);
    assert.equal((await jsonRequest(`/api/recipient/academy/lessons/${lessonIds[0]}/complete`,'POST',{},enrollmentIds[1].cookie,enrollmentIds[1].csrf)).status,200);
    const failedStudentStart=await jsonRequest(`/api/recipient/academy/exams/${examId}/start`,'POST',{},enrollmentIds[1].cookie,enrollmentIds[1].csrf);
    assert.equal(failedStudentStart.status,201);
    const failedStudentAttempt=await failedStudentStart.json();
    attemptIds.push(failedStudentAttempt.attemptId);
    assert.equal((await jsonRequest(`/api/recipient/academy/exam-attempts/${failedStudentAttempt.attemptId}/answers`,'POST',{
      questionId:questionIds[0],answer:'Other answer'
    },enrollmentIds[1].cookie,enrollmentIds[1].csrf)).status,200);
    const failedStudentSubmit=await jsonRequest(`/api/recipient/academy/exam-attempts/${failedStudentAttempt.attemptId}/submit`,'POST',{},enrollmentIds[1].cookie,enrollmentIds[1].csrf);
    assert.equal((await failedStudentSubmit.json()).result.passed,false);
    const failedStudentIssue=await adminCall('/api/admin/academy/certificates/issue','POST',{enrollmentId:enrollmentIds[1].id});
    assert.equal(failedStudentIssue.status,409);
    assert.equal((await fetch(`${base}/api/recipient/academy/certificates`,{headers:{Cookie:enrollmentIds[1].cookie}})).status,200);
    assert.equal((await (await fetch(`${base}/api/recipient/academy/certificates`,{headers:{Cookie:enrollmentIds[1].cookie}})).json()).certificates.length,0);
    const failedProgrammeProgress=await fetch(`${base}/api/recipient/academy/programme-progress`,{headers:{Cookie:enrollmentIds[1].cookie}});
    const failedProgramme=(await failedProgrammeProgress.json()).programmes[0];
    assert.equal(failedProgramme.completedRequired,0);
    assert.equal(failedProgramme.certificate,null);
    const unansweredStart=await jsonRequest(`/api/recipient/academy/exams/${manualExamId}/start`,'POST',{},enrollmentIds[1].cookie,enrollmentIds[1].csrf);
    assert.equal(unansweredStart.status,201);
    const unansweredAttempt=await unansweredStart.json();
    attemptIds.push(unansweredAttempt.attemptId);
    assert.equal((await jsonRequest(`/api/recipient/academy/exam-attempts/${unansweredAttempt.attemptId}/submit`,'POST',{},enrollmentIds[1].cookie,enrollmentIds[1].csrf)).status,200);
    const rejectUnansweredMarks=await adminCall(`/api/admin/academy/exam-attempts/${unansweredAttempt.attemptId}/grade`,'POST',{
      answers:[{questionId:manualQuestionId,marks:1}]
    });
    assert.equal(rejectUnansweredMarks.status,400);

    const finalResult=await adminCall(`/api/admin/academy/enrollments/${enrollmentIds[0].id}/result`,'POST',{});
    assert.equal(finalResult.status,409);
    const savedResult=db.prepare('SELECT score,outcome FROM academy_enrollment_results WHERE enrollment_id=?').get(enrollmentIds[0].id);
    assert.equal(savedResult.outcome,'PASS');
    assert.ok(savedResult.score>=60);
    const courseCertificate=db.prepare(`
      SELECT ci.id,ci.certificate_code,d.document_id FROM academy_certificate_issuances ci
      JOIN documents d ON d.id=ci.document_id
      WHERE ci.enrollment_id=? AND ci.certificate_type='COURSE' AND ci.is_current=1
    `).get(enrollmentIds[0].id);
    assert.ok(courseCertificate);
    certificateId=courseCertificate.id;
    documentId=courseCertificate.document_id;
    assert.ok(courseCertificate.certificate_code);
    const programmeCertificate=db.prepare(`
      SELECT ci.id,ci.certificate_code,d.document_id,d.title FROM academy_certificate_issuances ci
      JOIN documents d ON d.id=ci.document_id
      WHERE ci.programme_id=? AND ci.certificate_type='PROGRAMME' AND ci.is_current=1
    `).get(programmeId);
    assert.ok(programmeCertificate);
    assert.equal(programmeCertificate.title,'INFINITY CREATORS — SKILLS ACADEMY PROGRAM COMPLETION CERTIFICATE');
    programmeCertificateId=programmeCertificate.id;
    programmeDocumentId=programmeCertificate.document_id;
    const completedProgrammeResponse=await fetch(`${base}/api/recipient/academy/programme-progress`,{headers:{Cookie:enrollmentIds[0].cookie}});
    const completedProgramme=(await completedProgrammeResponse.json()).programmes[0];
    assert.equal(completedProgramme.completedRequired,1);
    assert.equal(completedProgramme.remainingCourses.length,0);
    assert.equal(completedProgramme.certificate.id,programmeCertificateId);
    assert.equal(completedProgramme.status,'COMPLETED');
    const repeatedRecalculation=await adminCall('/api/admin/academy/certificates/recalculate','POST',{recipientId:studentIds[0]});
    assert.equal(repeatedRecalculation.status,200);
    assert.equal((await repeatedRecalculation.json()).programmeCertificatesIssued,0);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM academy_certificate_issuances WHERE programme_id=? AND certificate_type='PROGRAMME'").get(programmeId).count,1);
    const duplicateResult=await adminCall(`/api/admin/academy/enrollments/${enrollmentIds[0].id}/result`,'POST',{});
    assert.equal(duplicateResult.status,409);
    const duplicateCertificate=await adminCall('/api/admin/academy/certificates/issue','POST',{enrollmentId:enrollmentIds[0].id});
    assert.equal(duplicateCertificate.status,409);
    const eligibility=await adminCall(`/api/admin/academy/certificates/eligibility?courseId=${courseIds[0]}`,'GET');
    const eligibleStudent=(await eligibility.json()).eligibility.find(row=>row.id===enrollmentIds[0].id);
    assert.equal(eligibleStudent.eligible,true);
    assert.equal(eligibleStudent.hasCertificate,true);
    const verified=await jsonRequest('/api/verify','POST',{identifier:documentId});
    assert.equal(verified.status,200);
    assert.equal((await verified.json()).status,'VERIFIED');
    const verifiedProgramme=await jsonRequest('/api/verify','POST',{identifier:programmeDocumentId});
    assert.equal(verifiedProgramme.status,200);
    const verificationData=await verifiedProgramme.json();
    assert.equal(verificationData.status,'VERIFIED');
    assert.equal(verificationData.data.category,'Certificate');
    assert.equal(verificationData.data.title,'INFINITY CREATORS — SKILLS ACADEMY PROGRAM COMPLETION CERTIFICATE');
    const certificates=await fetch(`${base}/api/recipient/academy/certificates`,{headers:{Cookie:enrollmentIds[0].cookie}});
    assert.equal(certificates.status,200);
    const certificate=(await certificates.json()).certificates.find(item=>item.certificate_type==='COURSE');
    assert.equal(certificate.id,certificateId);
    const download=await fetch(`${base}/api/recipient/academy/certificates/${certificateId}/download`,{headers:{Cookie:enrollmentIds[0].cookie}});
    assert.equal(download.status,200);
    assert.match(download.headers.get('content-type'),/application\/pdf/);
    assert.equal(Buffer.from(await download.arrayBuffer()).subarray(0,4).toString(),'%PDF');
    const privateDownload=await fetch(`${base}/api/recipient/academy/certificates/${certificateId}/download`,{headers:{Cookie:enrollmentIds[1].cookie}});
    assert.equal(privateDownload.status,404);
    const programmeDownload=await fetch(`${base}/api/recipient/academy/certificates/${programmeCertificateId}/download`,{headers:{Cookie:enrollmentIds[0].cookie}});
    assert.equal(programmeDownload.status,200);
    assert.equal(Buffer.from(await programmeDownload.arrayBuffer()).subarray(0,4).toString(),'%PDF');
    const privateProgrammeDownload=await fetch(`${base}/api/recipient/academy/certificates/${programmeCertificateId}/download`,{headers:{Cookie:enrollmentIds[1].cookie}});
    assert.equal(privateProgrammeDownload.status,404);
    assert.equal((await fetch(`${base}/api/recipient/academy/certificates`)).status,401);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  }finally{
    await new Promise(resolve=>server.close(resolve));
    if(certificateId)safe(()=>db.prepare('DELETE FROM academy_certificate_issuances WHERE id=?').run(certificateId));
    if(programmeCertificateId)safe(()=>db.prepare('DELETE FROM academy_certificate_issuances WHERE id=?').run(programmeCertificateId));
    for(const certificateDocumentId of [documentId,programmeDocumentId].filter(Boolean)){
      safe(()=>db.prepare('DELETE FROM verification_attempts WHERE document_id IN (SELECT id FROM documents WHERE document_id=?)').run(certificateDocumentId));
      safe(()=>db.prepare('DELETE FROM document_lifecycle WHERE document_id IN (SELECT id FROM documents WHERE document_id=?)').run(certificateDocumentId));
      safe(()=>db.prepare('DELETE FROM document_visibility WHERE document_id IN (SELECT id FROM documents WHERE document_id=?)').run(certificateDocumentId));
      safe(()=>db.prepare('DELETE FROM documents WHERE document_id=?').run(certificateDocumentId));
    }
    if(programmeId){
      safe(()=>db.prepare('DELETE FROM academy_student_programmes WHERE programme_id=?').run(programmeId));
      safe(()=>db.prepare('DELETE FROM academy_programme_courses WHERE programme_id=?').run(programmeId));
      safe(()=>db.prepare('DELETE FROM academy_programmes WHERE id=?').run(programmeId));
    }
    for(const id of enrollmentIds.map(item=>item.id).filter(Boolean)){
      safe(()=>db.prepare('DELETE FROM academy_eligibility_checks WHERE enrollment_id=?').run(id));
      safe(()=>db.prepare('DELETE FROM academy_enrollment_results WHERE enrollment_id=?').run(id));
      safe(()=>db.prepare('DELETE FROM academy_exam_answers WHERE attempt_id IN (SELECT id FROM academy_exam_attempts WHERE enrollment_id=?)').run(id));
      safe(()=>db.prepare('DELETE FROM academy_exam_attempts WHERE enrollment_id=?').run(id));
      safe(()=>db.prepare('DELETE FROM academy_lesson_progress WHERE enrollment_id=?').run(id));
      safe(()=>db.prepare('DELETE FROM academy_enrollments WHERE id=?').run(id));
    }
    for(const examId of examIds){
      safe(()=>db.prepare('DELETE FROM academy_exam_questions WHERE exam_id=?').run(examId));
      safe(()=>db.prepare('DELETE FROM academy_exams WHERE id=?').run(examId));
    }
    for(const questionId of questionIds){
      safe(()=>db.prepare('DELETE FROM academy_question_options WHERE question_id=?').run(questionId));
      safe(()=>db.prepare('DELETE FROM academy_question_bank_items WHERE id=?').run(questionId));
    }
    for(const courseId of courseIds){
      safe(()=>db.prepare('DELETE FROM academy_course_requirements WHERE course_id=?').run(courseId));
      safe(()=>db.prepare('DELETE FROM academy_lessons WHERE course_id=?').run(courseId));
      safe(()=>db.prepare('DELETE FROM academy_modules WHERE course_id=?').run(courseId));
      safe(()=>db.prepare('DELETE FROM academy_courses WHERE id=?').run(courseId));
    }
    for(const [type,id] of cookies)safe(()=>db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run(type,id));
    safe(()=>db.prepare('DELETE FROM audit_logs WHERE administrator_id=?').run(adminId));
    safe(()=>db.prepare('DELETE FROM administrators WHERE id=?').run(adminId));
    for(const recipientId of studentIds)safe(()=>db.prepare('DELETE FROM recipients WHERE id=?').run(recipientId));
  }
});
