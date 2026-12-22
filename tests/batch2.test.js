const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');

const testDataPath=path.join(os.tmpdir(),`infinity-batch2-${process.pid}.db`);
const testUploadPath=path.join(os.tmpdir(),`infinity-batch2-uploads-${process.pid}`);
process.env.NODE_ENV='test';
process.env.APP_URL='http://127.0.0.1:0';
process.env.DATABASE_PATH=testDataPath;
process.env.UPLOAD_DIR=testUploadPath;

const app=require('../src/app');
const {db}=require('../src/db/database');

async function register(origin,suffix,accountType='INDIVIDUAL'){
  const email=`${suffix}-${process.pid}-${Date.now()}@example.test`;
  const password=`Batch2-${suffix}-${process.pid}-Password!`;
  const response=await fetch(`${origin}/api/auth/register`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({fullName:`Batch2 ${suffix}`,username:`${suffix}-${process.pid}-${Date.now()}`,email,password,confirmPassword:password,phone:'+920000000000',country:'Pakistan',city:'Lahore',accountType})});
  assert.equal(response.status,201);
  const cookie=(response.headers.get('set-cookie')||'').split(';')[0];
  const body=await response.json();
  return {cookie,identityId:body.identityId,email,password};
}

test('Batch 2 notification center is owned, searchable and read-state safe',async()=>{
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  const origin=`http://127.0.0.1:${server.address().port}`;
  try{
    const owner=await register(origin,'notification-owner','INDIVIDUAL');
    const csrf=await (await fetch(`${origin}/api/auth/csrf`,{headers:{Cookie:owner.cookie}})).json();
    const identity=db.prepare('SELECT id FROM unified_user_identities WHERE id=?').get(owner.identityId);
    db.prepare("INSERT INTO unified_notifications (identity_id,category,title,message,relevant_url,is_read) VALUES (?, 'ORDERS', 'Order received', 'Your test order was received.', '/my-orders', 0)").run(identity.id);
    db.prepare("INSERT INTO unified_notifications (identity_id,category,title,message,relevant_url,is_read) VALUES (?, 'MESSAGES', 'Staff replied', 'A test reply is available.', '/messages', 1)").run(identity.id);

    const list=await fetch(`${origin}/api/notifications?search=order&category=ORDERS&page=1&pageSize=10`,{headers:{Cookie:owner.cookie}});
    assert.equal(list.status,200);
    const body=await list.json();
    assert.equal(body.notifications.length,1);
    assert.equal(body.total,1);
    assert.ok(body.unread>=1);

    const unreadOnly=await fetch(`${origin}/api/notifications?unread=true`,{headers:{Cookie:owner.cookie}});
    assert.equal(unreadOnly.status,200);
    assert.ok((await unreadOnly.json()).notifications.every(item=>item.is_read===0));

    const notificationId=body.notifications[0].id;
    const marked=await fetch(`${origin}/api/notifications/${notificationId}/read`,{method:'POST',headers:{Cookie:owner.cookie,'X-CSRF-Token':csrf.csrfToken}});
    assert.equal(marked.status,200);
    const deleted=await fetch(`${origin}/api/notifications/${notificationId}`,{method:'DELETE',headers:{Cookie:owner.cookie,'X-CSRF-Token':csrf.csrfToken}});
    assert.equal(deleted.status,200);

    const other=await register(origin,'notification-other','INDIVIDUAL');
    const cross=await fetch(`${origin}/api/notifications`,{headers:{Cookie:other.cookie}});
    assert.equal(cross.status,200);
    assert.equal((await cross.json()).notifications.length,0);
  }finally{await new Promise(resolve=>server.close(resolve));}
});

test('Batch 2 customer orders and projects preserve ownership and expose real history',async()=>{
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  const origin=`http://127.0.0.1:${server.address().port}`;
  let orderId,projectId;
  try{
    const owner=await register(origin,'customer-owner','INDIVIDUAL');
    const other=await register(origin,'customer-other','INDIVIDUAL');
    const ownerRecipient=db.prepare('SELECT r.id FROM recipients r JOIN unified_user_identities u ON u.recipient_id=r.id WHERE u.id=?').get(owner.identityId);
    const otherRecipient=db.prepare('SELECT r.id FROM recipients r JOIN unified_user_identities u ON u.recipient_id=r.id WHERE u.id=?').get(other.identityId);
    const created=db.prepare("INSERT INTO crm_orders (order_number,recipient_id,project_title,project_description,status) VALUES (?, ?, ?, ?, 'SUBMITTED')").run(`B2-${process.pid}-${Date.now()}`,ownerRecipient.id,'Batch2 Test Order','Test only');
    orderId=Number(created.lastInsertRowid);
    db.prepare("INSERT INTO crm_order_status_history (order_id,previous_status,new_status,reason,customer_message) VALUES (?, NULL, 'SUBMITTED', 'Test status', 'Test order')").run(orderId);
    const projectCreated=db.prepare("INSERT INTO crm_projects (project_number,order_id,title,status,progress_percent) VALUES (?, ?, ?, 'IN_PROGRESS', 25)").run(`PRO-B2-${process.pid}-${Date.now()}`,orderId,'Batch2 Test Project');
    projectId=Number(projectCreated.lastInsertRowid);
    db.prepare("INSERT INTO crm_project_status_history (project_id,previous_status,new_status,progress_percent,comment) VALUES (?, 'PLANNED', 'IN_PROGRESS', 25, 'Test update')").run(projectId);
    db.prepare("INSERT INTO crm_project_milestones (project_id,title,status,sort_order) VALUES (?, 'Test milestone', 'IN_PROGRESS', 10)").run(projectId);

    const ownerOrders=await fetch(`${origin}/api/recipient/experience/orders`,{headers:{Cookie:owner.cookie}});
    assert.equal(ownerOrders.status,200);
    assert.ok((await ownerOrders.json()).orders.some(order=>order.id===orderId));
    const ownerDetail=await fetch(`${origin}/api/recipient/experience/orders/${orderId}`,{headers:{Cookie:owner.cookie}});
    assert.equal(ownerDetail.status,200);
    assert.ok((await ownerDetail.json()).history.length>=1);

    const ownerProjects=await fetch(`${origin}/api/recipient/experience/projects`,{headers:{Cookie:owner.cookie}});
    assert.equal(ownerProjects.status,200);
    assert.ok((await ownerProjects.json()).projects.some(project=>project.id===projectId));
    const ownerProject=await fetch(`${origin}/api/recipient/experience/projects/${projectId}`,{headers:{Cookie:owner.cookie}});
    assert.equal(ownerProject.status,200);
    assert.ok((await ownerProject.json()).milestones.length>=1);

    const crossOrder=await fetch(`${origin}/api/recipient/experience/orders/${orderId}`,{headers:{Cookie:other.cookie}});
    assert.equal(crossOrder.status,404);
    const crossProject=await fetch(`${origin}/api/recipient/experience/projects/${projectId}`,{headers:{Cookie:other.cookie}});
    assert.equal(crossProject.status,404);

    const csrf=await (await fetch(`${origin}/api/auth/csrf`,{headers:{Cookie:owner.cookie}})).json();
    const comment=await fetch(`${origin}/api/recipient/experience/projects/${projectId}/comments`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken,Cookie:owner.cookie},body:JSON.stringify({body:'Customer test comment'})});
    assert.equal(comment.status,201);

    const messages=await fetch(`${origin}/api/recipient/experience/messages`,{headers:{Cookie:owner.cookie}});
    assert.equal(messages.status,200);
    assert.ok((await messages.json()).crm.length>=1);
  }finally{
    await new Promise(resolve=>server.close(resolve));
  }
});

test('Batch 2 customer experience routes serve approved UI assets',async()=>{
  const server=app.listen(0);await new Promise(resolve=>server.once('listening',resolve));
  const origin=`http://127.0.0.1:${server.address().port}`;
  try{
    for(const route of ['/notifications','/my-orders','/my-projects','/messages','/orders/1','/projects/1']){
      const response=await fetch(`${origin}${route}`);
      assert.equal(response.status,200,`${route} should serve the customer experience page`);
      const html=await response.text();
      assert.ok(html.includes('/assets/js/customer-experience.js'));
    }
  }finally{await new Promise(resolve=>server.close(resolve));}
});
