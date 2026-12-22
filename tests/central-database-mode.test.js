const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApplicationDatabase } = require('../src/db/runtime');

test('production database mode requires DATABASE_URL and never creates SQLite fallback', () => {
  assert.throws(() => createApplicationDatabase({
    nodeEnv: 'production',
    databaseUrl: '',
    sqliteDatabase: { mode: 'sqlite' }
  }), /DATABASE_URL/);
});

test('production database mode creates PostgreSQL adapter', () => {
  const runtime = createApplicationDatabase({
    nodeEnv: 'production',
    databaseUrl: 'postgres://test:test@localhost:5432/infinity_test'
  });
  assert.equal(runtime.mode, 'postgresql');
  assert.equal(typeof runtime.adapter.query, 'function');
  assert.equal(typeof runtime.adapter.transaction, 'function');
});

test('development mode retains explicit SQLite fallback', () => {
  const sqlite = { mode: 'sqlite', prepare: () => ({}) };
  const runtime = createApplicationDatabase({
    nodeEnv: 'development',
    databaseUrl: '',
    sqliteDatabase: sqlite
  });
  assert.equal(runtime.mode, 'sqlite');
  assert.equal(runtime.adapter, sqlite);
});

test('central admin dashboard and analytics use async central repository helpers', () => {
  const appSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  assert.match(appSource, /app\.get\('\/api\/admin\/dashboard',[\s\S]*?await centralAll/);
  assert.match(appSource, /app\.get\('\/api\/admin\/dashboard',[\s\S]*?await financeDepartmentScopeAsync\(req\)/);
  assert.match(appSource, /app\.get\('\/api\/admin\/analytics\/overview',[\s\S]*?async \(req,res\)/);
  assert.match(appSource, /app\.get\('\/api\/admin\/analytics\/csv',[\s\S]*?async \(req,res\)/);
  assert.match(appSource, /app\.get\('\/api\/admin\/audit',[\s\S]*?await centralAll/);
  assert.match(appSource, /app\.get\('\/api\/admin\/recipients',[\s\S]*?await centralAll/);
});

test('shared audit callback uses PostgreSQL async writes and awaited module callers', () => {
  const sourceRoot = path.join(__dirname, '..', 'src');
  const appSource = fs.readFileSync(path.join(sourceRoot, 'app.js'), 'utf8');
  assert.match(appSource, /function audit\([\s\S]*?if\(postgresDatabaseMode\)return auditAsync\(/);
  assert.match(appSource, /function audit\([\s\S]*?db\.prepare\([\s\S]*?\)\.run\(/);
  for (const file of ['ai/routes.js', 'creative/routes.js', 'customer/routes.js']) {
    const source = fs.readFileSync(path.join(sourceRoot, file), 'utf8');
    const auditCalls = [...source.matchAll(/\baudit\s*\(/g)];
    assert.ok(auditCalls.length > 0, `Expected audit callback use in ${file}`);
    for (const call of auditCalls) {
      assert.match(source.slice(Math.max(0, call.index - 16), call.index), /await\s*$/, `Unawaited audit callback in ${file}`);
    }
  }
});

test('Finance routes and Organization reads avoid direct synchronous SQLite access', () => {
  const appSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  const declarations = [...appSource.matchAll(/\bapp\.(?:get|post|put|patch|delete)\s*\(\s*(['"])(\/api\/[^'"]+)\1/g)];
  const financeRoutes = declarations.filter(([, , route]) =>
    route.startsWith('/api/admin/finance') || route.startsWith('/api/recipient/finance')
  );
  assert.equal(financeRoutes.length, 57);

  const routeBody = declaration => {
    const index = declarations.indexOf(declaration);
    const end = declarations[index + 1]?.index ?? appSource.length;
    return appSource.slice(declaration.index, end);
  };
  for (const route of financeRoutes) {
    const body = routeBody(route);
    assert.match(body, /async\s*\(req,res\)/, route[2]);
    assert.doesNotMatch(body, /\bdb\.(?:prepare|exec)\s*\(/, route[2]);
  }

  const organizationRoutes = [
    '/api/admin/organization',
    '/api/admin/organization/departments',
    '/api/admin/organization/positions',
    '/api/admin/organization/staff',
    '/api/admin/organization/tasks',
    '/api/organization/approvals',
    '/api/admin/organization/approvals/:id/history',
    '/api/organization/documents',
    '/api/organization/meetings',
    '/api/admin/organization/leaves',
    '/api/admin/organization/announcements'
  ];
  for (const route of organizationRoutes) {
    const declaration = declarations.find(([, , declaredRoute]) => declaredRoute === route);
    assert.ok(declaration, `Missing route declaration: ${route}`);
    const body = routeBody(declaration);
    assert.match(body, /async\s*\(req,res\)/, route);
    assert.match(body, /\bcentral(?:One|All)\s*\(/, route);
    assert.doesNotMatch(body, /\bdb\.(?:prepare|exec)\s*\(/, route);
  }
});

test('Organization mutations and approval workflows avoid direct synchronous SQLite access', () => {
  const appSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  const declarations = [...appSource.matchAll(/\bapp\.(?:get|post|put|patch|delete)\s*\(\s*(['"])(\/api\/[^'"]+)\1/g)];
  const organizationRoutes = declarations.filter(([, , route]) =>
    route.startsWith('/api/admin/organization') ||
    route.startsWith('/api/organization')
  );
  for (const route of organizationRoutes) {
    const index = declarations.indexOf(route);
    const end = declarations[index + 1]?.index ?? appSource.length;
    const body = appSource.slice(route.index, end);
    assert.doesNotMatch(body, /\bdb\.(?:prepare|exec)\s*\(/, route[2]);
  }
});

test('migrated CRM listings, assignment, messaging, delivery, reporting, and identity consumers use async paths', () => {
  const appSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  const declarations = [...appSource.matchAll(/\bapp\.(?:get|post|put|patch|delete)\s*\(\s*(['"])(\/api\/[^'"]+)\1/g)];
  const migratedRoutes = [
    '/api/crm/catalogue',
    '/api/admin/crm/overview',
    '/api/admin/crm/customers',
    '/api/admin/crm/catalogue',
    '/api/admin/crm/orders',
    '/api/admin/crm/orders/:id/status',
    '/api/admin/crm/orders/:id/assign',
    '/api/admin/crm/orders/:id/project',
    '/api/recipient/crm/orders/:id/messages',
    '/api/admin/crm/orders/:id/messages',
    '/api/recipient/crm/orders',
    '/api/recipient/crm/orders/:id',
    '/api/recipient/crm/orders/:orderId/documents/:documentId',
    '/api/admin/crm/orders/:orderId/documents/:documentId',
    '/api/recipient/crm/orders/:orderId/cancel',
    '/api/admin/crm/messages',
    '/api/admin/audit',
    '/api/admin/crm/reports',
    '/api/admin/crm/reports.csv',
    '/api/admin/crm/quotations',
    '/api/admin/crm/quotations/:id',
    '/api/recipient/crm/quotations/:id',
    '/api/admin/crm/quotations/:id/history',
    '/api/admin/crm/quotations/:id/pdf',
    '/api/recipient/crm/quotations/:id/pdf',
    '/api/admin/crm/quotations/:id/publish',
    '/api/recipient/crm/quotations/:id/decision',
    '/api/admin/crm/projects/:id/status',
    '/api/admin/crm/projects/:id/deliveries',
    '/api/admin/crm/deliveries/:id/file',
    '/api/recipient/crm/projects/:id/deliveries',
    '/api/recipient/crm/deliveries/:id/file',
    '/api/recipient/crm/deliveries/:id/decision',
    '/api/admin/services/versions/:id/submit',
    '/api/recipient/services/versions/:id/decision'
  ];
  const routeBody = declaration => {
    const index = declarations.indexOf(declaration);
    const end = declarations[index + 1]?.index ?? appSource.length;
    return appSource.slice(declaration.index, end);
  };
  for (const route of migratedRoutes) {
    const declaration = declarations.find(([, , declaredRoute]) => declaredRoute === route);
    assert.ok(declaration, `Missing route declaration: ${route}`);
    const body = routeBody(declaration);
    assert.match(body, /async\s*\(req,res\)/, route);
    assert.match(body, /\bcentral(?:One|All|Run|InsertReturning|Transaction)\s*\(/, route);
    assert.doesNotMatch(body, /\bdb\.(?:prepare|exec)\s*\(/, route);
  }
  const createOrderRoute = declarations.find(([, , route], index, list) =>
    route === '/api/recipient/crm/orders' && list[index][0].includes('app.post')
  );
  assert.ok(createOrderRoute, 'Missing recipient CRM order creation route');
  assert.match(routeBody(createOrderRoute), /async\s*\(req,res\)/);
  assert.match(routeBody(createOrderRoute), /\bcentralTransaction\s*\(/);
  assert.doesNotMatch(routeBody(createOrderRoute), /\bdb\.(?:prepare|exec)\s*\(/);
  const deleteDocumentRoute = declarations.find(([, , route], index, list) =>
    route === '/api/recipient/crm/orders/:orderId/documents/:documentId' && list[index][0].includes('app.delete')
  );
  assert.ok(deleteDocumentRoute, 'Missing recipient CRM document deletion route');
  assert.match(routeBody(deleteDocumentRoute), /\bcentralTransaction\s*\(/);

  const findMethodRoute = (method, route) => declarations.find((declaration, index, list) =>
    declaration[2] === route && list[index][0].includes(`app.${method}`)
  );
  for (const [method, route] of [
    ['post','/api/admin/crm/quotations'],
    ['put','/api/admin/crm/quotations/:id'],
    ['post','/api/admin/crm/quotations/:id/convert'],
    ['post','/api/admin/crm/orders/:id/project'],
    ['post','/api/admin/crm/projects/:id/tasks'],
    ['put','/api/admin/crm/tasks/:id'],
    ['put','/api/admin/crm/projects/:id']
  ]) {
    const declaration=findMethodRoute(method,route);
    assert.ok(declaration,`Missing ${method.toUpperCase()} ${route}`);
    const body=routeBody(declaration);
    assert.match(body,/async\s*\(req,res\)/,`${method.toUpperCase()} ${route}`);
    assert.match(body,/\bcentralTransaction\s*\(/,`${method.toUpperCase()} ${route}`);
    assert.doesNotMatch(body,/\bdb\.(?:prepare|exec)\s*\(/,`${method.toUpperCase()} ${route}`);
  }
  for (const [method,route] of [
    ['post','/api/admin/crm/projects/:id/milestones'],
    ['put','/api/admin/crm/milestones/:id'],
    ['post','/api/admin/crm/orders/:id/notes'],
    ['get','/api/admin/crm/orders/:id/notes'],
    ['post','/api/admin/crm/tasks/:id/status']
  ]) {
    const declaration=findMethodRoute(method,route);
    assert.ok(declaration,`Missing ${method.toUpperCase()} ${route}`);
    const body=routeBody(declaration);
    assert.match(body,/async\s*\(req,res\)/,`${method.toUpperCase()} ${route}`);
    assert.match(body,/\bcentral(?:One|All|Run|InsertReturning|Transaction)\s*\(/,`${method.toUpperCase()} ${route}`);
    assert.doesNotMatch(body,/\bdb\.(?:prepare|exec)\s*\(/,`${method.toUpperCase()} ${route}`);
  }
  for (const [method,route] of [
    ['get','/api/admin/crm/quotations/:id'],
    ['get','/api/recipient/crm/quotations/:id'],
    ['get','/api/admin/crm/quotations/:id/history'],
    ['get','/api/admin/crm/quotations/:id/pdf'],
    ['get','/api/recipient/crm/quotations/:id/pdf']
  ]) {
    const declaration=findMethodRoute(method,route);
    assert.ok(declaration,`Missing ${method.toUpperCase()} ${route}`);
    const body=routeBody(declaration);
    assert.match(body,/async\s*\(req,res\)/,`${method.toUpperCase()} ${route}`);
    assert.match(body,/\bcentral(?:One|All)\s*\(/,`${method.toUpperCase()} ${route}`);
    assert.doesNotMatch(body,/\bdb\.(?:prepare|exec)\s*\(/,`${method.toUpperCase()} ${route}`);
  }
  for (const [method,route] of [
    ['post','/api/admin/crm/categories'],
    ['post','/api/admin/crm/services'],
    ['post','/api/admin/services/packages'],
    ['post','/api/admin/services/projects/:orderId/versions']
  ]) {
    const declaration=findMethodRoute(method,route);
    assert.ok(declaration,`Missing ${method.toUpperCase()} ${route}`);
    const body=routeBody(declaration);
    assert.match(body,/async\s*\(req,res\)/,`${method.toUpperCase()} ${route}`);
    assert.match(body,/\bcentralTransaction\s*\(/,`${method.toUpperCase()} ${route}`);
    assert.doesNotMatch(body,/\bdb\.(?:prepare|exec)\s*\(/,`${method.toUpperCase()} ${route}`);
  }
  const packageList=findMethodRoute('get','/api/services/packages');
  assert.ok(packageList,'Missing GET /api/services/packages');
  assert.match(routeBody(packageList),/async\s*\(req,res\)/);
  assert.match(routeBody(packageList),/\bcentralAll\s*\(/);
  assert.doesNotMatch(routeBody(packageList),/\bdb\.(?:prepare|exec)\s*\(/);
});

test('generic database helper fallbacks are PostgreSQL guarded', () => {
  const appSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  assert.equal((appSource.match(/connection\.prepare\s*\(/g) || []).length, 5);
  assert.match(appSource, /if \(postgresDatabaseMode\) return pgOne\(/);
  assert.match(appSource, /if \(postgresDatabaseMode\) return pgAll\(/);
  assert.match(appSource, /if \(postgresDatabaseMode\) \{\s*const result = await pgRun\(/);
  assert.doesNotMatch(appSource, /else\s*{\s*[^}]*connection\.prepare\s*\(/);
});

test('async unified identity callers await their repository lookup', () => {
  const sourceRoot = path.join(__dirname, '..', 'src');
  for (const file of ['ai/routes.js', 'creative/routes.js', 'customer/referral-loyalty-routes.js']) {
    const source = fs.readFileSync(path.join(sourceRoot, file), 'utf8');
    if (file === 'ai/routes.js') assert.doesNotMatch(source, /(?<!await )unifiedIdentity\(req\)/);
    if (file === 'creative/routes.js') assert.match(source, /const serviceIdentity = async req => \(await unifiedIdentity\(req\)\)/);
    if (file === 'customer/referral-loyalty-routes.js') assert.match(source, /const identity = await identityFor\(req\)/);
  }
});

test('CRM project workspace and customer project detail use async repository paths',()=>{
  const appSource=fs.readFileSync(path.join(__dirname,'..','src','app.js'),'utf8');
  const declarations=[...appSource.matchAll(/\bapp\.(?:get|post|put|patch|delete)\s*\(\s*(['"])(\/api\/[^'"]+)\1/g)];
  const routeBody=declaration=>{
    const index=declarations.indexOf(declaration);
    const end=declarations[index+1]?.index??appSource.length;
    return appSource.slice(declaration.index,end);
  };
  for(const [method,route] of [
    ['post','/api/workspace/projects/:id/subtasks'],
    ['post','/api/workspace/tasks/:taskId/subtasks'],
    ['patch','/api/workspace/subtasks/:id'],
    ['get','/api/recipient/experience/projects/:id']
  ]){
    const declaration=declarations.find((match,index,list)=>match[2]===route&&list[index][0].includes(`app.${method}`));
    assert.ok(declaration,`Missing ${method.toUpperCase()} ${route}`);
    const body=routeBody(declaration);
    assert.match(body,/async\s*\(req,\s*res(?:,\s*next)?\)/,`${method.toUpperCase()} ${route}`);
    assert.match(body,/\bcentral(?:One|All|InsertReturning|Transaction)\s*\(/,`${method.toUpperCase()} ${route}`);
    assert.doesNotMatch(body,/\bdb\.(?:prepare|exec)\s*\(/,`${method.toUpperCase()} ${route}`);
  }
});
