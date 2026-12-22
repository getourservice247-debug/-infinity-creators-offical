const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const bcrypt=require('bcryptjs');

const temporaryDirectory=fs.mkdtempSync(path.join(os.tmpdir(),'ic-phase9-'));
process.env.NODE_ENV='test';
process.env.APP_URL='http://127.0.0.1:3001';
process.env.DATABASE_PATH=path.join(temporaryDirectory,'phase9-isolated.db');
process.env.UPLOAD_DIR=path.join(temporaryDirectory,'uploads');

const app=require('../src/app');
const {db,initializeDatabase}=require('../src/db/database');

async function registerRecipient(port,suffix,name){
  const response=await fetch(`http://127.0.0.1:${port}/api/recipient/register`,{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({fullName:`${name} Phase9`,username:`${name.toLowerCase()}-${suffix}`,
      email:`${name.toLowerCase()}-${suffix}@example.test`,password:`Phase9-${suffix}-Password!`,
      country:'Pakistan',city:'Karachi',accountType:'BUSINESS'})
  });
  assert.equal(response.status,201);
  const body=await response.json();
  const cookie=(response.headers.get('set-cookie')||'').split(';')[0];
  const csrf=(await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:cookie}})).json()).csrfToken;
  return {recipientId:body.recipientId,id:db.prepare('SELECT id FROM recipients WHERE recipient_id=?').get(body.recipientId).id,cookie,csrf};
}

async function createAdmin(port,suffix){
  const role=db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const password=`Phase9-Admin-${suffix}!`;
  const email=`phase9-admin-${suffix}@example.test`;
  db.prepare('INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES (?,?,?,?,1)')
    .run('Phase 9 Isolated Admin',email,await bcrypt.hash(password,8),role.id);
  const response=await fetch(`http://127.0.0.1:${port}/api/admin/login`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})
  });
  assert.equal(response.status,200);
  const cookie=(response.headers.get('set-cookie')||'').split(';')[0];
  const csrf=(await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`,{headers:{Cookie:cookie}})).json()).csrfToken;
  return {cookie,csrf};
}

test('Phase 9 catalogue, orders, quote-to-invoice and QA-gated delivery lifecycle',async()=>{
  initializeDatabase();
  initializeDatabase();
  const server=app.listen(0);
  await new Promise(resolve=>server.once('listening',resolve));
  const port=server.address().port;
  const suffix=`${process.pid}-${Date.now()}`;
  let assetPaths=[];
  try{
    const customerA=await registerRecipient(port,suffix,'alpha');
    const customerB=await registerRecipient(port,suffix,'beta');
    const admin=await createAdmin(port,suffix);
    const request=async(url,options={})=>fetch(`http://127.0.0.1:${port}${url}`,options);
    const postAdmin=(url,body,method='POST')=>request(url,{method,headers:{
      'Content-Type':'application/json','X-CSRF-Token':admin.csrf,Cookie:admin.cookie
    },body:JSON.stringify(body)});

    const categoryResponse=await postAdmin('/api/admin/creative/categories',{name:`Phase 9 ${suffix}`,slug:`phase9-${suffix}`});
    assert.equal(categoryResponse.status,201);
    const categoryId=(await categoryResponse.json()).categoryId;
    const serviceResponse=await postAdmin('/api/admin/creative/services',{
      categoryId,name:'Phase 9 test service',slug:`phase9-service-${suffix}`,description:'Isolated catalogue test',
      indicativePriceMinor:0,currency:'PKR',pricingType:'STARTING_AT',estimatedDays:5
    });
    assert.equal(serviceResponse.status,201);
    const serviceId=(await serviceResponse.json()).serviceId;
    const packageResponse=await postAdmin(`/api/admin/creative/services/${serviceId}/packages`,{
      name:'Configured standard',priceMinor:10000,currency:'PKR',deliveryDays:5,revisionCount:2,
      features:['Configured deliverable']
    });
    assert.equal(packageResponse.status,201);
    const packageId=(await packageResponse.json()).packageId;
    const addonResponse=await postAdmin(`/api/admin/creative/services/${serviceId}/addons`,{
      name:'Test add-on',priceMinor:1000,currency:'PKR',description:'Optional configured work'
    });
    assert.equal(addonResponse.status,201);
    const addonId=(await addonResponse.json()).addonId;
    const promotionResponse=await postAdmin('/api/admin/creative/promotions',{
      code:`P9${suffix}`.slice(0,40),serviceId,discountType:'PERCENT',discountValue:10,
      minimumAmountMinor:0,usageLimit:1,perCustomerLimit:1,isActive:true
    });
    assert.equal(promotionResponse.status,201);

    const catalogueResponse=await request('/api/creative/catalogue');
    assert.equal(catalogueResponse.status,200);
    const catalogue=await catalogueResponse.json();
    const publicService=catalogue.services.find(item=>item.id===serviceId);
    assert.ok(publicService);
    assert.equal(publicService.packages[0].id,packageId);
    assert.equal(publicService.addons[0].id,addonId);

    const submitOrder=async(customer,title,key)=>{
      const form=new FormData();
      form.set('serviceId',String(serviceId));form.set('packageId',String(packageId));
      form.set('addonIds',JSON.stringify([addonId]));form.set('promotionCode',`P9${suffix}`.slice(0,40));
      form.set('projectTitle',title);form.set('projectDescription','Test project request');
      form.set('customerRequirements','Test the approved scope');
      return request('/api/creative/orders',{method:'POST',headers:{
        'X-CSRF-Token':customer.csrf,'Idempotency-Key':key,Cookie:customer.cookie
      },body:form});
    };
    const orderResponse=await submitOrder(customerA,'Phase 9 test order',`order-${suffix}`);
    assert.equal(orderResponse.status,201);
    const order=await orderResponse.json();
    assert.equal(order.totalMinor,9900);
    const duplicate=await submitOrder(customerA,'Phase 9 test order',`order-${suffix}`);
    assert.equal(duplicate.status,200);
    assert.equal((await duplicate.json()).duplicate,true);
    const promotionOveruse=await submitOrder(customerB,'Phase 9 second customer order',`order-b-${suffix}`);
    assert.equal(promotionOveruse.status,409);
    const forbiddenOrder=await request(`/api/recipient/crm/orders/${order.orderId}`,{headers:{Cookie:customerB.cookie}});
    assert.equal(forbiddenOrder.status,404);

    const quoteResponse=await postAdmin('/api/admin/crm/quotations',{
      orderId:order.orderId,status:'PUBLISHED',
      items:[{description:'Approved creative package',quantity:1,unitPriceMinor:11000}],
      discountMinor:1000,taxMinor:500,terms:'Isolated approved quotation'
    });
    assert.equal(quoteResponse.status,201);
    const quotationId=(await quoteResponse.json()).quotationId;
    const decision=await request(`/api/recipient/crm/quotations/${quotationId}/decision`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerA.csrf,Cookie:customerA.cookie},
      body:JSON.stringify({decision:'APPROVED'})
    });
    assert.equal(decision.status,200);
    const invoiceResponse=await postAdmin('/api/admin/finance/invoices',{quotationId,status:'DRAFT'});
    assert.equal(invoiceResponse.status,201);
    const invoice=await invoiceResponse.json();
    assert.equal(invoice.totalMinor,10500);
    assert.equal(db.prepare('SELECT crm_quotation_id FROM finance_invoices WHERE id=?').get(invoice.invoiceId).crm_quotation_id,quotationId);
    assert.equal((await postAdmin('/api/admin/finance/invoices',{quotationId,status:'DRAFT'})).status,409);

    const converted=await postAdmin(`/api/admin/crm/quotations/${quotationId}/convert`,{});
    assert.equal(converted.status,201);
    const projectId=(await converted.json()).projectId;
    const managerRole=db.prepare("INSERT INTO roles (name,permissions) VALUES (?,?)")
      .run(`PHASE9_MANAGER_${suffix}`,JSON.stringify(['crm:manage']));
    const managerPassword=`Phase9-Manager-${suffix}!`;
    const managerEmail=`phase9-manager-${suffix}@example.test`;
    const unassigned=db.prepare('INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES (?,?,?,?,1)')
      .run('Unassigned Phase 9',managerEmail,await bcrypt.hash(managerPassword,8),managerRole.lastInsertRowid);
    const managerLogin=await request('/api/admin/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({email:managerEmail,password:managerPassword})});
    assert.equal(managerLogin.status,200);
    const managerCookie=(managerLogin.headers.get('set-cookie')||'').split(';')[0];
    const scopeCheck=await request(`/api/admin/creative/projects/${projectId}/workspace`,{headers:{Cookie:managerCookie}});
    assert.equal(scopeCheck.status,404);
    assert.equal(unassigned.lastInsertRowid>0,true);

    const checklist=await postAdmin('/api/admin/creative/services/global/qa-checklists',{
      name:`Required verification ${suffix}`,isRequired:true,sortOrder:10
    });
    assert.equal(checklist.status,201);
    const createdVersion=await postAdmin(`/api/admin/creative/projects/${projectId}/versions`,{title:'First draft'});
    assert.equal(createdVersion.status,201);
    const versionId=(await createdVersion.json()).versionId;
    const upload=new FormData();
    upload.set('assetType','PREVIEW');upload.set('title','Private test preview');
    upload.set('files',new Blob(['%PDF-1.4\nPhase 9 isolated preview'],{type:'application/pdf'}),'preview.pdf');
    const uploaded=await request(`/api/admin/creative/versions/${versionId}/assets`,{
      method:'POST',headers:{'X-CSRF-Token':admin.csrf,Cookie:admin.cookie},body:upload
    });
    assert.equal(uploaded.status,201);
    const assetId=(await uploaded.json()).assetIds[0];
    const assetRow=db.prepare('SELECT storage_key FROM service_project_assets WHERE id=?').get(assetId);
    assetPaths.push(path.join(path.resolve(__dirname,'..'),'data','service-assets',assetRow.storage_key));
    const finalUpload=new FormData();
    finalUpload.set('assetType','FINAL');finalUpload.set('title','Final private handoff');
    finalUpload.set('files',new Blob(['%PDF-1.4\nPhase 9 isolated final'],{type:'application/pdf'}),'final.pdf');
    const finalResponse=await request(`/api/admin/creative/versions/${versionId}/assets`,{
      method:'POST',headers:{'X-CSRF-Token':admin.csrf,Cookie:admin.cookie},body:finalUpload
    });
    assert.equal(finalResponse.status,201);
    const finalAssetId=(await finalResponse.json()).assetIds[0];
    const finalAssetRow=db.prepare('SELECT storage_key FROM service_project_assets WHERE id=?').get(finalAssetId);
    assetPaths.push(path.join(path.resolve(__dirname,'..'),'data','service-assets',finalAssetRow.storage_key));
    const blockedSubmit=await postAdmin(`/api/admin/creative/versions/${versionId}/submit`,{});
    assert.equal(blockedSubmit.status,409);
    const review=db.prepare('SELECT id FROM service_quality_reviews WHERE project_id=?').get(projectId);
    const pass=await postAdmin(`/api/admin/creative/qa-reviews/${review.id}`,{status:'PASS',notes:'Checked uploaded preview'},'PUT');
    assert.equal(pass.status,200);
    const submitted=await postAdmin(`/api/admin/creative/versions/${versionId}/submit`,{});
    assert.equal(submitted.status,200);
    const customerWorkspace=await request(`/api/recipient/creative/projects/${projectId}/workspace`,{headers:{Cookie:customerA.cookie}});
    assert.equal(customerWorkspace.status,200);
    const workspace=await customerWorkspace.json();
    assert.equal(workspace.versions.length,1);
    assert.equal(workspace.versions[0].assets[0].asset_type,'PREVIEW');
    assert.equal((await request(`/api/recipient/creative/projects/${projectId}/workspace`,{headers:{Cookie:customerB.cookie}})).status,404);
    const privateAsset=await request(`/api/recipient/creative/assets/${assetId}/file`,{headers:{Cookie:customerB.cookie}});
    assert.equal(privateAsset.status,404);
    assert.equal((await request(`/api/recipient/creative/assets/${finalAssetId}/file`,{headers:{Cookie:customerA.cookie}})).status,404);
    const internalUpdate=await postAdmin(`/api/admin/creative/projects/${projectId}/updates`,{visibility:'INTERNAL',message:'private internal note'});
    assert.equal(internalUpdate.status,201);
    const customerWorkspaceAfterNote=await (await request(`/api/recipient/creative/projects/${projectId}/workspace`,{headers:{Cookie:customerA.cookie}})).json();
    assert.equal(customerWorkspaceAfterNote.updates.some(update=>update.message==='private internal note'),false);

    const revisionDecision=await request(`/api/recipient/creative/versions/${versionId}/decision`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerA.csrf,Cookie:customerA.cookie},
      body:JSON.stringify({decision:'REVISION_REQUESTED',feedback:'Please adjust the layout and spacing.'})
    });
    assert.equal(revisionDecision.status,200);
    assert.equal(db.prepare('SELECT status FROM service_revision_requests WHERE project_id=?').get(projectId).status,'REQUESTED');
    const secondVersionResponse=await postAdmin(`/api/admin/creative/projects/${projectId}/versions`,{title:'Revised draft'});
    assert.equal(secondVersionResponse.status,201);
    const secondVersionId=(await secondVersionResponse.json()).versionId;
    assert.equal(db.prepare('SELECT status FROM service_quality_reviews WHERE project_id=?').get(projectId).status,'PENDING');
    const revisedUpload=new FormData();
    revisedUpload.set('assetType','PREVIEW');revisedUpload.set('title','Revised customer preview');
    revisedUpload.set('files',new Blob(['%PDF-1.4\nRevised isolated preview'],{type:'application/pdf'}),'revised-preview.pdf');
    const revisedUploadResponse=await request(`/api/admin/creative/versions/${secondVersionId}/assets`,{
      method:'POST',headers:{'X-CSRF-Token':admin.csrf,Cookie:admin.cookie},body:revisedUpload
    });
    assert.equal(revisedUploadResponse.status,201);
    const revisedPreviewId=(await revisedUploadResponse.json()).assetIds[0];
    const revisedPreviewRow=db.prepare('SELECT storage_key FROM service_project_assets WHERE id=?').get(revisedPreviewId);
    assetPaths.push(path.join(path.resolve(__dirname,'..'),'data','service-assets',revisedPreviewRow.storage_key));
    const finalReupload=new FormData();
    finalReupload.set('assetType','FINAL');finalReupload.set('title','Revised final handoff');
    finalReupload.set('files',new Blob(['%PDF-1.4\nRevised isolated final'],{type:'application/pdf'}),'revised-final.pdf');
    const finalReuploadResponse=await request(`/api/admin/creative/versions/${secondVersionId}/assets`,{
      method:'POST',headers:{'X-CSRF-Token':admin.csrf,Cookie:admin.cookie},body:finalReupload
    });
    assert.equal(finalReuploadResponse.status,201);
    const finalAsset2Id=(await finalReuploadResponse.json()).assetIds[0];
    const finalAsset2Row=db.prepare('SELECT storage_key FROM service_project_assets WHERE id=?').get(finalAsset2Id);
    assetPaths.push(path.join(path.resolve(__dirname,'..'),'data','service-assets',finalAsset2Row.storage_key));
    assert.equal((await postAdmin(`/api/admin/creative/versions/${secondVersionId}/submit`,{})).status,409);
    assert.equal((await postAdmin(`/api/admin/creative/qa-reviews/${review.id}`,{status:'PASS',notes:'Revised delivery QA passed'},'PUT')).status,200);
    assert.equal((await postAdmin(`/api/admin/creative/versions/${secondVersionId}/submit`,{})).status,200);
    const customerDecision=await request(`/api/recipient/creative/versions/${secondVersionId}/decision`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerA.csrf,Cookie:customerA.cookie},
      body:JSON.stringify({decision:'APPROVED'})
    });
    assert.equal(customerDecision.status,200);
    assert.equal(db.prepare('SELECT status FROM crm_projects WHERE id=?').get(projectId).status,'COMPLETED');
    assert.equal(db.prepare('SELECT status FROM crm_orders WHERE id=?').get(order.orderId).status,'COMPLETED');
    assert.equal(db.prepare('SELECT status FROM service_delivery_records WHERE project_id=?').get(projectId).status,'ACCEPTED');
    assert.equal(db.prepare('SELECT status FROM service_revision_requests WHERE project_id=?').get(projectId).status,'RESOLVED');
    assert.equal((await request(`/api/recipient/creative/assets/${finalAssetId}/file`,{headers:{Cookie:customerA.cookie}})).status,404);
    assert.equal((await request(`/api/recipient/creative/assets/${finalAsset2Id}/file`,{headers:{Cookie:customerA.cookie}})).status,200);
    const reviewSubmit=await request(`/api/recipient/creative/orders/${order.orderId}/reviews`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':customerA.csrf,Cookie:customerA.cookie},
      body:JSON.stringify({rating:5,comment:'Approved isolated test review',publishConsent:true})
    });
    assert.equal(reviewSubmit.status,201);
    const reviewId=(await reviewSubmit.json()).reviewId;
    const moderate=await postAdmin(`/api/admin/creative/reviews/${reviewId}/moderate`,{status:'PUBLISHED'});
    assert.equal(moderate.status,200);
    const publicReview=await request('/api/creative/portfolio');
    assert.equal(publicReview.status,200);
    assert.ok((await publicReview.json()).projects.some(item=>item.comment==='Approved isolated test review'));
    const pages=await Promise.all(['/services','/service-order','/portfolio'].map(url=>request(url)));
    assert.deepEqual(pages.map(response=>response.status),[200,200,200]);
  }finally{
    for(const filePath of assetPaths)fs.rmSync(filePath,{force:true});
    await new Promise(resolve=>server.close(resolve));
    db.close();
    fs.rmSync(temporaryDirectory,{recursive:true,force:true});
  }
});
