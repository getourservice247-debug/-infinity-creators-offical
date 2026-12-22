const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const bcrypt=require('bcryptjs');

const projectRoot=path.resolve(__dirname,'..');
const isolatedRoot=fs.mkdtempSync(path.join(os.tmpdir(),'ic-crm-batch3-'));
process.env.NODE_ENV='test';
process.env.APP_URL='http://127.0.0.1:3001';
process.env.DATABASE_PATH=path.join(isolatedRoot,'crm-test.db');
process.env.UPLOAD_DIR=path.join(isolatedRoot,'uploads');

const app=require('../src/app');
const {db,initializeDatabase}=require('../src/db/database');

async function registerRecipient(port,suffix,label){
  const password=`CRM-Test-${suffix}-Password!`;
  const response=await fetch(`http://127.0.0.1:${port}/api/recipient/register`,{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({fullName:`${label} CRM Customer`,username:`${label.toLowerCase()}-${suffix}`,email:`${label.toLowerCase()}-${suffix}@example.test`,password,phone:'+920000000000',country:'Pakistan',city:'Karachi',accountType:'BUSINESS'})
  });
  assert.equal(response.status,201);
  const body=await response.json();
  const cookie=(response.headers.get('set-cookie')||'').split(';')[0];
  const csrf=(await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:cookie}})).json()).csrfToken;
  return {id:db.prepare('SELECT id FROM recipients WHERE recipient_id=?').get(body.recipientId).id,cookie,csrf};
}

async function createAdmin(port,suffix,name,roleName,permissions){
  let role=db.prepare('SELECT id FROM roles WHERE name=?').get(roleName);
  if(!role){
    role=db.prepare('INSERT INTO roles (name,permissions) VALUES (?,?)').run(roleName,JSON.stringify(permissions));
    role={id:Number(role.lastInsertRowid)};
  }else if(permissions)db.prepare('UPDATE roles SET permissions=? WHERE id=?').run(JSON.stringify(permissions),role.id);
  const email=`${name}-${suffix}@example.test`;
  const password=`${name}-${suffix}-Password!`;
  const result=db.prepare('INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES (?,?,?,?,1)')
    .run(`${name} CRM Test`,email,await bcrypt.hash(password,8),role.id);
  const response=await fetch(`http://127.0.0.1:${port}/api/admin/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});
  assert.equal(response.status,200);
  const cookie=(response.headers.get('set-cookie')||'').split(';')[0];
  const csrf=(await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:cookie}})).json()).csrfToken;
  return {id:Number(result.lastInsertRowid),cookie,csrf,email};
}

test('CRM delivery lifecycle, authorization, file safety, reporting and audit evidence',async()=>{
  const suffix=`${process.pid}-${Date.now()}`;
  const server=app.listen(0);
  await new Promise(resolve=>server.once('listening',resolve));
  const port=server.address().port;
  let customerA,customerB,superAdmin,standardAdmin,crmManager,unprivileged,orderA,orderB,orderC,quotationA,quotationB,projectId,projectBId,crmCategoryId,crmServiceId,crmPackageId;
  const storedFiles=[];
  try{
    initializeDatabase();
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='crm_project_deliveries'").get().count,1);
    customerA=await registerRecipient(port,suffix,'alpha');
    customerB=await registerRecipient(port,suffix,'beta');
    superAdmin=await createAdmin(port,suffix,'super','SUPER_ADMIN');
    standardAdmin=await createAdmin(port,suffix,'standard','ADMIN',['crm:manage','account.view']);
    crmManager=await createAdmin(port,suffix,'manager','DEPARTMENT_MANAGER',['crm:manage']);
    unprivileged=await createAdmin(port,suffix,'staff','CRM_BATCH3_STAFF',[]);

    async function createOrder(customer,title,filename){
      const form=new FormData();
      form.set('projectTitle',title);
      form.set('projectDescription','An isolated CRM integration test');
      form.set('customerRequirements','Test the complete private customer workflow');
      if(filename)form.set('files',new Blob(['%PDF-1.4\nCRM attachment test'],{type:'application/pdf'}),filename);
      const response=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders`,{
        method:'POST',headers:{'X-CSRF-Token':customer.csrf,Cookie:customer.cookie},body:form
      });
      assert.equal(response.status,201);
      return (await response.json()).orderId;
    }

    orderA=await createOrder(customerA,'Alpha CRM project','..\\private\\alpha.pdf');
    orderB=await createOrder(customerB,'Beta CRM project',null);
    orderC=await createOrder(customerA,'Cancelled CRM project',null);
    const cancellation=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders/${orderC}/cancel`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerA.csrf,Cookie:customerA.cookie},
      body:JSON.stringify({reason:'Synthetic cancellation regression'})
    });
    assert.equal(cancellation.status,200);
    assert.equal((await cancellation.json()).status,'CANCELLED');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders/${orderC}/cancel`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerA.csrf,Cookie:customerA.cookie},
      body:JSON.stringify({reason:'Duplicate cancellation'})
    })).status,409);
    const detailA=await (await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders/${orderA}`,{headers:{Cookie:customerA.cookie}})).json();
    assert.equal(detailA.documents.length,1);
    const documentId=detailA.documents[0].id;
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders/${orderA}`,{headers:{Cookie:customerB.cookie}})).status,404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders/${orderA}/documents/${documentId}`,{headers:{Cookie:customerB.cookie}})).status,404);
    const attachment=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders/${orderA}/documents/${documentId}`,{headers:{Cookie:customerA.cookie}});
    assert.equal(attachment.status,200);
    assert.match(attachment.headers.get('content-disposition')||'',/alpha\.pdf/i);
    assert.equal((attachment.headers.get('content-disposition')||'').includes('..'),false);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders/${orderA}/documents/${documentId}`,{
      method:'DELETE',headers:{'X-CSRF-Token':customerB.csrf,Cookie:customerB.cookie}
    })).status,404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders/${orderA}/documents/${documentId}`,{
      method:'DELETE',headers:{'X-CSRF-Token':customerA.csrf,Cookie:customerA.cookie}
    })).status,200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders/${orderA}/documents/${documentId}`,{
      headers:{Cookie:customerA.cookie}
    })).status,404);

    const missingCsrf=await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${orderA}/status`,{method:'POST',headers:{'Content-Type':'application/json',Cookie:superAdmin.cookie},body:JSON.stringify({status:'IN_PROGRESS'})});
    assert.equal(missingCsrf.status,403);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/1%20OR%201=1/project`,{headers:{Cookie:superAdmin.cookie}})).status,404);

    const rollbackOrder=await createOrder(customerA,'Quotation rollback regression',null);
    db.exec(`CREATE TRIGGER fail_crm_quotation_item BEFORE INSERT ON crm_quotation_items BEGIN SELECT RAISE(ABORT,'synthetic quotation item failure'); END`);
    let failedQuotation;
    try{
      failedQuotation=await fetch(`http://127.0.0.1:${port}/api/admin/crm/quotations`,{
        method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},
        body:JSON.stringify({orderId:rollbackOrder,status:'PUBLISHED',items:[{description:'Must roll back',quantity:1,unitPriceMinor:1000}]})
      });
    }finally{
      db.exec('DROP TRIGGER fail_crm_quotation_item');
    }
    assert.equal(failedQuotation.status,500);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM crm_quotations WHERE order_id=?').get(rollbackOrder).count,0);
    assert.equal(db.prepare('SELECT status FROM crm_orders WHERE id=?').get(rollbackOrder).status,'SUBMITTED');
    const manualProject=await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${rollbackOrder}/project`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},
      body:JSON.stringify({title:'Manual CRM project'})
    });
    assert.equal(manualProject.status,201);
    const manualProjectId=(await manualProject.json()).projectId;
    assert.ok(Number.isInteger(manualProjectId));
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${rollbackOrder}/project`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},
      body:JSON.stringify({})
    })).status,409);
    const categoryResponse=await fetch(`http://127.0.0.1:${port}/api/admin/crm/categories`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},
      body:JSON.stringify({name:'CRM migration category',slug:'crm-migration-category'})
    });
    assert.equal(categoryResponse.status,201);
    crmCategoryId=(await categoryResponse.json()).categoryId;
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/categories`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},
      body:JSON.stringify({name:'CRM migration category',slug:'crm-migration-category'})
    })).status,409);
    const serviceResponse=await fetch(`http://127.0.0.1:${port}/api/admin/crm/services`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},
      body:JSON.stringify({categoryId:crmCategoryId,name:'CRM migration service',indicativePriceMinor:15000,estimatedDays:5})
    });
    assert.equal(serviceResponse.status,201);
    crmServiceId=(await serviceResponse.json()).serviceId;
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/services`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},
      body:JSON.stringify({categoryId:crmCategoryId,name:'CRM migration service'})
    })).status,409);
    const packageResponse=await fetch(`http://127.0.0.1:${port}/api/admin/services/packages`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},
      body:JSON.stringify({serviceId:crmServiceId,name:'CRM migration package',priceMinor:12000,deliveryDays:4,revisionCount:2})
    });
    assert.equal(packageResponse.status,201);
    crmPackageId=(await packageResponse.json()).packageId;
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/services/packages`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},
      body:JSON.stringify({serviceId:crmServiceId,name:'CRM migration package',priceMinor:12000,deliveryDays:4,revisionCount:2})
    })).status,409);
    const packages=await fetch(`http://127.0.0.1:${port}/api/services/packages?serviceId=${crmServiceId}`);
    assert.equal(packages.status,200);
    assert.equal((await packages.json()).packages[0].id,crmPackageId);
    const versionResponse=await fetch(`http://127.0.0.1:${port}/api/admin/services/projects/${rollbackOrder}/versions`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},
      body:JSON.stringify({title:'Initial manual version',internalNote:'Internal review'})
    });
    assert.equal(versionResponse.status,201);
    assert.equal((await versionResponse.json()).versionNumber,1);

    const quoteResponse=await fetch(`http://127.0.0.1:${port}/api/admin/crm/quotations`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},
      body:JSON.stringify({orderId:orderA,status:'DRAFT',items:[{description:'Design and development',quantity:2,unitPriceMinor:250000}],discountMinor:10000,taxMinor:5000,terms:'Test approval workflow'})
    });
    assert.equal(quoteResponse.status,201);
    quotationA=(await quoteResponse.json()).quotationId;
    const quoteB=await fetch(`http://127.0.0.1:${port}/api/admin/crm/quotations`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},
      body:JSON.stringify({orderId:orderB,status:'PUBLISHED',items:[{description:'Other customer work',quantity:1,unitPriceMinor:90000}]})
    });
    assert.equal(quoteB.status,201);
    quotationB=(await quoteB.json()).quotationId;
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/quotations/${quotationA}`,{headers:{Cookie:customerB.cookie}})).status,404);
    const recipientQuote=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/quotations/${quotationA}`,{headers:{Cookie:customerA.cookie}});
    assert.equal(recipientQuote.status,200);
    assert.equal((await recipientQuote.json()).items[0].total_minor,500000);
    const quoteDetail=await (await fetch(`http://127.0.0.1:${port}/api/admin/crm/quotations/${quotationA}`,{headers:{Cookie:superAdmin.cookie}})).json();
    assert.equal(quoteDetail.items[0].total_minor,500000);
    const editQuote=await fetch(`http://127.0.0.1:${port}/api/admin/crm/quotations/${quotationA}`,{
      method:'PUT',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},
      body:JSON.stringify({items:[{description:'Design and development',quantity:2,unitPriceMinor:250000}],discountMinor:10000,taxMinor:5000,terms:'Updated test terms'})
    });
    assert.equal(editQuote.status,200);
    assert.equal((await editQuote.json()).totalMinor,495000);
    const quoteHistory=await fetch(`http://127.0.0.1:${port}/api/admin/crm/quotations/${quotationA}/history`,{headers:{Cookie:superAdmin.cookie}});
    assert.equal(quoteHistory.status,200);
    assert.ok((await quoteHistory.json()).history.some(item=>item.comment==='Quotation edited'));
    const publish=await fetch(`http://127.0.0.1:${port}/api/admin/crm/quotations/${quotationA}/publish`,{method:'POST',headers:{'X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie}});
    assert.equal(publish.status,200);
    const unauthorizedDecision=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/quotations/${quotationB}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerA.csrf,Cookie:customerA.cookie},body:JSON.stringify({decision:'APPROVED'})});
    assert.equal(unauthorizedDecision.status,404);
    const approved=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/quotations/${quotationA}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerA.csrf,Cookie:customerA.cookie},body:JSON.stringify({decision:'APPROVED'})});
    assert.equal(approved.status,200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/quotations/${quotationA}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerA.csrf,Cookie:customerA.cookie},body:JSON.stringify({decision:'APPROVED'})})).status,409);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/quotations/${quotationA}/pdf`,{headers:{Cookie:customerB.cookie}})).status,404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/quotations/${quotationA}/pdf`,{headers:{Cookie:customerA.cookie}})).headers.get('content-type')?.includes('application/pdf'),true);

    const convert=await fetch(`http://127.0.0.1:${port}/api/admin/crm/quotations/${quotationA}/convert`,{method:'POST',headers:{'X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie}});
    assert.equal(convert.status,201);
    projectId=(await convert.json()).projectId;
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/quotations/${quotationA}/convert`,{method:'POST',headers:{'X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie}})).status,409);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${orderA}/project`,{headers:{Cookie:crmManager.cookie}})).status,404,'unassigned CRM manager must not view an order');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/projects/${projectId}`,{method:'PUT',headers:{'Content-Type':'application/json','X-CSRF-Token':crmManager.csrf,Cookie:crmManager.cookie},body:JSON.stringify({title:'Unauthorized update'})})).status,404,'unassigned manager cannot edit a project');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${orderA}/project`,{headers:{Cookie:unprivileged.cookie}})).status,403,'staff without CRM permission must be denied');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/quotations/${quotationB}`,{headers:{Cookie:crmManager.cookie}})).status,404,'unassigned manager cannot read another order quotation');
    const assign=await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${orderA}/assign`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},body:JSON.stringify({administratorId:crmManager.id,comment:'Scoped test assignment'})});
    assert.equal(assign.status,201);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${orderA}/project`,{headers:{Cookie:crmManager.cookie}})).status,200,'assigned CRM manager may view the project');
    const scopedOrders=await (await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders`,{headers:{Cookie:crmManager.cookie}})).json();
    assert.ok(scopedOrders.orders.some(order=>order.id===orderA));
    assert.equal(scopedOrders.orders.some(order=>order.id===orderB),false);
    const scopedCustomers=await (await fetch(`http://127.0.0.1:${port}/api/admin/crm/customers`,{headers:{Cookie:crmManager.cookie}})).json();
    assert.equal(scopedCustomers.customers.some(customer=>customer.id===customerB.id),false);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${orderA}/assign`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':crmManager.csrf,Cookie:crmManager.cookie},body:JSON.stringify({administratorId:unprivileged.id})})).status,403,'CRM manager cannot reassign staff');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${orderB}/project`,{headers:{Cookie:crmManager.cookie}})).status,404,'assigned manager cannot cross into an unassigned order');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/quotations/${quotationB}`,{method:'PUT',headers:{'Content-Type':'application/json','X-CSRF-Token':crmManager.csrf,Cookie:crmManager.cookie},body:JSON.stringify({items:[{description:'Unauthorized',quantity:1,unitPriceMinor:10}]})})).status,404,'assigned manager cannot edit another order quotation');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${orderA}/project`,{headers:{Cookie:standardAdmin.cookie}})).status,200,'authorized administrator retains CRM-wide access');
    const projectEdit=await fetch(`http://127.0.0.1:${port}/api/admin/crm/projects/${projectId}`,{method:'PUT',headers:{'Content-Type':'application/json','X-CSRF-Token':crmManager.csrf,Cookie:crmManager.cookie},body:JSON.stringify({title:'Updated CRM project',description:'Updated by assigned manager'})});
    assert.equal(projectEdit.status,200);

    const milestone=await fetch(`http://127.0.0.1:${port}/api/admin/crm/projects/${projectId}/milestones`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},body:JSON.stringify({title:'Initial milestone',sortOrder:10})});
    assert.equal(milestone.status,201);
    const milestoneId=(await milestone.json()).milestoneId;
    const task=await fetch(`http://127.0.0.1:${port}/api/admin/crm/projects/${projectId}/tasks`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},body:JSON.stringify({title:'Initial task',milestoneId,assignedTo:crmManager.id,sortOrder:10})});
    assert.equal(task.status,201);
    const taskId=(await task.json()).taskId;
    const taskUpdate=await fetch(`http://127.0.0.1:${port}/api/admin/crm/tasks/${taskId}`,{method:'PUT',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},body:JSON.stringify({title:'Updated initial task',milestoneId,assignedTo:crmManager.id,status:'IN_PROGRESS',sortOrder:20})});
    assert.equal(taskUpdate.status,200);
    assert.equal((await taskUpdate.json()).status,'IN_PROGRESS');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/tasks/${taskId}/status`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':crmManager.csrf,Cookie:crmManager.cookie},body:JSON.stringify({status:'DONE'})})).status,200);
    const milestoneUpdate=await fetch(`http://127.0.0.1:${port}/api/admin/crm/milestones/${milestoneId}`,{method:'PUT',headers:{'Content-Type':'application/json','X-CSRF-Token':crmManager.csrf,Cookie:crmManager.cookie},body:JSON.stringify({title:'Milestone updated',status:'IN_PROGRESS',sortOrder:20})});
    assert.equal(milestoneUpdate.status,200);
    const internalNote=await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${orderA}/notes`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},body:JSON.stringify({note:'PRIVATE INTERNAL TEST NOTE'})});
    assert.equal(internalNote.status,201);
    const internalNotes=await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${orderA}/notes`,{headers:{Cookie:superAdmin.cookie}});
    assert.equal(internalNotes.status,200);
    assert.ok((await internalNotes.json()).notes.some(note=>note.note==='PRIVATE INTERNAL TEST NOTE'));
    const customerDetail=await (await fetch(`http://127.0.0.1:${port}/api/recipient/crm/orders/${orderA}`,{headers:{Cookie:customerA.cookie}})).json();
    assert.equal(JSON.stringify(customerDetail).includes('PRIVATE INTERNAL TEST NOTE'),false);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${orderA}/notes`,{headers:{Cookie:customerA.cookie}})).status,401);

    const invalidFile=new FormData();
    invalidFile.set('title','Bad signature');
    invalidFile.set('delivery',new Blob(['not a PDF'],{type:'application/pdf'}),'bad.pdf');
    const invalidUpload=await fetch(`http://127.0.0.1:${port}/api/admin/crm/projects/${projectId}/deliveries`,{method:'POST',headers:{'X-CSRF-Token':crmManager.csrf,Cookie:crmManager.cookie},body:invalidFile});
    assert.equal(invalidUpload.status,400);
    const mismatchedMime=new FormData();
    mismatchedMime.set('title','MIME mismatch');
    mismatchedMime.set('delivery',new Blob(['%PDF-1.4\nvalid signature'],{type:'text/plain'}),'mismatch.pdf');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/projects/${projectId}/deliveries`,{method:'POST',headers:{'X-CSRF-Token':crmManager.csrf,Cookie:crmManager.cookie},body:mismatchedMime})).status,400);
    const oversized=new FormData();
    oversized.set('title','Oversized delivery');
    oversized.set('delivery',new Blob([Buffer.alloc(25*1024*1024+1)],{type:'application/pdf'}),'oversized.pdf');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/projects/${projectId}/deliveries`,{method:'POST',headers:{'X-CSRF-Token':crmManager.csrf,Cookie:crmManager.cookie},body:oversized})).status,413);
    const uploadDelivery=async(title,content='CRM delivery PDF')=>{
      const form=new FormData();
      form.set('title',title);
      form.set('description','Customer deliverable');
      form.set('delivery',new Blob([`%PDF-1.4\n${content}`],{type:'application/pdf'}),`../../${title.replace(/\s/g,'-')}.pdf`);
      return fetch(`http://127.0.0.1:${port}/api/admin/crm/projects/${projectId}/deliveries`,{method:'POST',headers:{'X-CSRF-Token':crmManager.csrf,Cookie:crmManager.cookie},body:form});
    };
    const firstDelivery=await uploadDelivery('Delivery version one');
    assert.equal(firstDelivery.status,201);
    const first=(await firstDelivery.json());
    const deliveryRecord=db.prepare('SELECT storage_key FROM crm_project_deliveries WHERE id=?').get(first.deliveryId);
    storedFiles.push(path.join(projectRoot,'data','crm-deliveries',deliveryRecord.storage_key));
    const customerDeliveries=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/projects/${projectId}/deliveries`,{headers:{Cookie:customerA.cookie}});
    assert.equal(customerDeliveries.status,200);
    const listed=(await customerDeliveries.json()).deliveries[0];
    assert.equal(listed.history[0].actor_type,'Staff');
    assert.ok((await db.prepare("SELECT COUNT(*) AS count FROM unified_notifications WHERE identity_id=(SELECT id FROM unified_user_identities WHERE recipient_id=?) AND title='Project delivery ready'").get(customerA.id)).count>0);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/projects/${projectId}/deliveries`,{headers:{Cookie:customerB.cookie}})).status,404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/deliveries/${first.deliveryId}/file`,{headers:{Cookie:customerB.cookie}})).status,404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/deliveries/${first.deliveryId}/file`,{headers:{Cookie:customerA.cookie}})).status,200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/deliveries/${first.deliveryId}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerB.csrf,Cookie:customerB.cookie},body:JSON.stringify({decision:'ACCEPTED'})})).status,404);
    const revision=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/deliveries/${first.deliveryId}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerA.csrf,Cookie:customerA.cookie},body:JSON.stringify({decision:'REVISION_REQUESTED',reason:'Update the opening section'})});
    assert.equal(revision.status,200);
    assert.ok(db.prepare("SELECT COUNT(*) AS count FROM unified_notifications WHERE identity_id=(SELECT id FROM unified_user_identities WHERE administrator_id=?) AND title='Customer revision_requested'").get(crmManager.id).count>0);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/deliveries/${first.deliveryId}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerA.csrf,Cookie:customerA.cookie},body:JSON.stringify({decision:'ACCEPTED'})})).status,409);
    const secondDelivery=await uploadDelivery('Delivery version two','Updated CRM delivery');
    assert.equal(secondDelivery.status,201);
    const second=(await secondDelivery.json());
    const secondRecord=db.prepare('SELECT storage_key FROM crm_project_deliveries WHERE id=?').get(second.deliveryId);
    storedFiles.push(path.join(projectRoot,'data','crm-deliveries',secondRecord.storage_key));
    assert.equal(second.versionNumber,2);
    assert.equal((await uploadDelivery('Unexpected third delivery')).status,409);
    const accepted=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/deliveries/${second.deliveryId}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerA.csrf,Cookie:customerA.cookie},body:JSON.stringify({decision:'ACCEPTED'})});
    assert.equal(accepted.status,200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/deliveries/${second.deliveryId}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerA.csrf,Cookie:customerA.cookie},body:JSON.stringify({decision:'ACCEPTED'})})).status,409);
    const finalProject=await (await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${orderA}/project`,{headers:{Cookie:superAdmin.cookie}})).json();
    assert.equal(finalProject.project.status,'COMPLETED');
    assert.equal(finalProject.project.progress_percent,100);
    assert.equal(finalProject.deliveries.length,2);
    assert.equal(finalProject.deliveries[0].history.length,2);
    assert.equal(finalProject.deliveries[0].history[1].actor_type,'Customer');
    assert.ok(finalProject.assignmentHistory.length>=1);
    assert.ok(finalProject.history.length>=2);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action='crm.delivery.submit'").get().count,2);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action='crm.delivery.decision'").get().count,2);
    assert.ok(db.prepare("SELECT COUNT(*) AS count FROM unified_notifications WHERE identity_id=(SELECT id FROM unified_user_identities WHERE administrator_id=?) AND title='Customer revision_requested'").get(crmManager.id).count>0);

    const approveB=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/quotations/${quotationB}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerB.csrf,Cookie:customerB.cookie},body:JSON.stringify({decision:'APPROVED'})});
    assert.equal(approveB.status,200);
    const projectB=await fetch(`http://127.0.0.1:${port}/api/admin/crm/quotations/${quotationB}/convert`,{method:'POST',headers:{'X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie}});
    assert.equal(projectB.status,201);
    projectBId=(await projectB.json()).projectId;
    const assignB=await fetch(`http://127.0.0.1:${port}/api/admin/crm/orders/${orderB}/assign`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':superAdmin.csrf,Cookie:superAdmin.cookie},body:JSON.stringify({administratorId:crmManager.id,comment:'Scoped delivery test'})});
    assert.equal(assignB.status,201);
    projectId=projectBId;
    const rejectedUpload=await uploadDelivery('Delivery for rejection');
    assert.equal(rejectedUpload.status,201);
    const rejectedDelivery=(await rejectedUpload.json()).deliveryId;
    const rejectedFile=db.prepare('SELECT storage_key FROM crm_project_deliveries WHERE id=?').get(rejectedDelivery);
    storedFiles.push(path.join(projectRoot,'data','crm-deliveries',rejectedFile.storage_key));
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/deliveries/${rejectedDelivery}/file`,{headers:{Cookie:customerA.cookie}})).status,404);
    const rejection=await fetch(`http://127.0.0.1:${port}/api/recipient/crm/deliveries/${rejectedDelivery}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerB.csrf,Cookie:customerB.cookie},body:JSON.stringify({decision:'REJECTED',reason:'The submitted content is not acceptable'})});
    assert.equal(rejection.status,200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/crm/deliveries/${rejectedDelivery}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerB.csrf,Cookie:customerB.cookie},body:JSON.stringify({decision:'ACCEPTED'})})).status,409);
    assert.equal((await uploadDelivery('Attempt after rejection')).status,409);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action='crm.delivery.submit'").get().count,3);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action='crm.delivery.decision'").get().count,3);

    const report=await fetch(`http://127.0.0.1:${port}/api/admin/crm/reports.csv?report=projects&from=2020-01-01&to=2099-12-31`,{headers:{Cookie:superAdmin.cookie}});
    assert.equal(report.status,200);
    assert.match(report.headers.get('content-type')||'',/text\/csv/);
    assert.match(await report.text(),/project_number/);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/reports?from=2099-01-01&to=2020-01-01`,{headers:{Cookie:superAdmin.cookie}})).status,400);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/reports?from=2026-02-31`,{headers:{Cookie:superAdmin.cookie}})).status,400);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/reports.csv?report=unknown`,{headers:{Cookie:superAdmin.cookie}})).status,400);
    for(const reportName of ['orders','projects','quotations','workload']){
      const csvResponse=await fetch(`http://127.0.0.1:${port}/api/admin/crm/reports.csv?report=${reportName}&from=2020-01-01&to=2099-12-31`,{headers:{Cookie:superAdmin.cookie}});
      assert.equal(csvResponse.status,200,`${reportName} CSV should be available`);
      assert.match(await csvResponse.text(),/.+/);
    }
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/reports.csv?report=orders&from=2020-01-01%27%20OR%201%3D1`,{headers:{Cookie:superAdmin.cookie}})).status,400);
    const clientSource=fs.readFileSync(path.join(projectRoot,'public','assets','js','app.js'),'utf8');
    assert.match(clientSource,/escapeHtml\(message\.body\)/,'messages are rendered as escaped text in the customer workspace');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/quotations/${quotationA}/pdf`,{headers:{Cookie:superAdmin.cookie}})).headers.get('content-type')?.includes('application/pdf'),true);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/quotations/${quotationA}`,{headers:{Cookie:crmManager.cookie}})).status,200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/crm/quotations/${quotationB}`,{headers:{Cookie:crmManager.cookie}})).status,200);
    assert.equal(listed.status,'SUBMITTED');
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
  }finally{
    await new Promise(resolve=>server.close(resolve));
    for(const file of storedFiles)fs.rmSync(file,{force:true});
    if(customerA&&customerB){
      for(const recipient of [customerA,customerB]){
        const recipientId=recipient.id;
        const orderIds=db.prepare('SELECT id FROM crm_orders WHERE recipient_id=?').all(recipientId).map(row=>row.id);
        for(const orderId of orderIds){
          const project=db.prepare('SELECT id FROM crm_projects WHERE order_id=?').get(orderId);
          if(project){
            db.prepare('DELETE FROM service_project_versions WHERE project_id=?').run(project.id);
            db.prepare('DELETE FROM crm_project_delivery_history WHERE delivery_id IN (SELECT id FROM crm_project_deliveries WHERE project_id=?)').run(project.id);
            db.prepare('DELETE FROM crm_project_deliveries WHERE project_id=?').run(project.id);
            db.prepare('DELETE FROM crm_project_tasks WHERE project_id=?').run(project.id);
            db.prepare('DELETE FROM crm_project_milestones WHERE project_id=?').run(project.id);
            db.prepare('DELETE FROM crm_project_status_history WHERE project_id=?').run(project.id);
            db.prepare('DELETE FROM crm_projects WHERE id=?').run(project.id);
          }
          db.prepare('DELETE FROM crm_staff_assignment_history WHERE order_id=?').run(orderId);
          db.prepare('DELETE FROM crm_staff_assignments WHERE order_id=?').run(orderId);
          db.prepare('DELETE FROM crm_order_status_history WHERE order_id=?').run(orderId);
          for(const document of db.prepare('SELECT storage_key FROM crm_customer_documents WHERE order_id=?').all(orderId))fs.rmSync(path.join(projectRoot,'data','crm-uploads',path.basename(document.storage_key)),{force:true});
          db.prepare('DELETE FROM crm_customer_documents WHERE order_id=?').run(orderId);
          const quotes=db.prepare('SELECT id FROM crm_quotations WHERE order_id=?').all(orderId);
          for(const quote of quotes){db.prepare('DELETE FROM crm_quotation_items WHERE quotation_id=?').run(quote.id);db.prepare('DELETE FROM crm_quotation_history WHERE quotation_id=?').run(quote.id);}
          db.prepare('DELETE FROM crm_quotations WHERE order_id=?').run(orderId);
          db.prepare('DELETE FROM crm_messages WHERE conversation_id IN (SELECT id FROM crm_conversations WHERE order_id=?)').run(orderId);
          db.prepare('DELETE FROM crm_conversations WHERE order_id=?').run(orderId);
          db.prepare('DELETE FROM crm_orders WHERE id=?').run(orderId);
        }
        db.prepare('DELETE FROM crm_notes WHERE recipient_id=?').run(recipientId);
        db.prepare('DELETE FROM crm_customer_tags WHERE recipient_id=?').run(recipientId);
        db.prepare('DELETE FROM crm_followups WHERE recipient_id=?').run(recipientId);
        db.prepare('DELETE FROM crm_customer_profiles WHERE recipient_id=?').run(recipientId);
        if(crmPackageId)db.prepare('DELETE FROM service_packages WHERE id=?').run(crmPackageId);
        if(crmServiceId)db.prepare('DELETE FROM crm_services WHERE id=?').run(crmServiceId);
        if(crmCategoryId)db.prepare('DELETE FROM crm_service_categories WHERE id=?').run(crmCategoryId);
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
        db.prepare('DELETE FROM academy_notifications WHERE recipient_id=?').run(recipientId);
        db.prepare('DELETE FROM recipients WHERE id=?').run(recipientId);
      }
    }
    for(const admin of [superAdmin,standardAdmin,crmManager,unprivileged].filter(Boolean)){
      db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('admin',admin.id);
      db.prepare('DELETE FROM audit_logs WHERE administrator_id=?').run(admin.id);
      const identity=db.prepare('SELECT id FROM unified_user_identities WHERE administrator_id=?').get(admin.id);
      if(identity){
        db.prepare('DELETE FROM unified_notifications WHERE identity_id=?').run(identity.id);
        db.prepare('DELETE FROM unified_activity_log WHERE identity_id=?').run(identity.id);
        db.prepare('DELETE FROM unified_login_history WHERE identity_id=?').run(identity.id);
        db.prepare('DELETE FROM unified_user_preferences WHERE identity_id=?').run(identity.id);
        db.prepare('DELETE FROM unified_user_roles WHERE identity_id=?').run(identity.id);
        db.prepare('DELETE FROM unified_user_identities WHERE id=?').run(identity.id);
      }
      db.prepare('DELETE FROM administrators WHERE id=?').run(admin.id);
    }
    db.prepare('DELETE FROM roles WHERE name=?').run('CRM_BATCH3_STAFF');
    db.close();
    fs.rmSync(isolatedRoot,{recursive:true,force:true});
  }
});
