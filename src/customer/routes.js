const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const multer = require('multer');
const PDFDocument = require('pdfkit');

const fileTypes = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.zip': 'application/zip'
};
const storedFileExtensions = [
  ...Object.keys(fileTypes), '.txt', '.csv', '.xlsx', '.webp', '.svg'
];

function registerCustomerRoutes(app, {
  db,
  requireSession,
  requireCsrf,
  uploadStorage,
  validFileSignature,
  safeDownloadFilename,
  audit,
  databaseMode
}) {
  const postgresMode = databaseMode === 'postgresql'
    || Boolean(db && typeof db.query === 'function' && typeof db.transaction === 'function');

  async function sqliteGet(sql, values = []) {
    if (postgresMode) throw new Error('PostgreSQL mode cannot use SQLite db.prepare');
    return db.prepare(sql).get(...values);
  }

  async function sqliteAll(sql, values = []) {
    if (postgresMode) throw new Error('PostgreSQL mode cannot use SQLite db.prepare');
    return db.prepare(sql).all(...values);
  }

  async function sqliteRun(sql, values = []) {
    if (postgresMode) throw new Error('PostgreSQL mode cannot use SQLite db.prepare');
    return db.prepare(sql).run(...values);
  }

  async function postgresQuery(sql, values = []) {
    if (!postgresMode) throw new Error('PostgreSQL query used outside PostgreSQL mode');
    const result = await db.query(sql, values);
    return result && Array.isArray(result.rows) ? result.rows : [];
  }

  async function postgresGet(sql, values = []) {
    const rows = await postgresQuery(sql, values);
    return rows[0] || null;
  }

  async function postgresRun(sql, values = []) {
    const result = await db.query(sql, values);
    return result || { rows: [] };
  }

  const documentUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    fileFilter(req, file, callback) {
      const extension = path.extname(file.originalname).toLowerCase();
      if (fileTypes[extension] !== file.mimetype) {
        const error = new Error('Upload must be a supported document with a matching MIME type');
        error.status = 400;
        return callback(error);
      }
      callback(null, true);
    }
  });

  app.get('/api/recipient/wallet', requireSession('recipient'), async (req, res) => {
    const recipientId = req.session.userId;
    let payments;
    let refunds;
    let outstanding;
    let count;
    if (postgresMode) {
      [payments, refunds, outstanding, count] = await Promise.all([
        postgresGet(`
          SELECT COALESCE(SUM(amount_minor),0) AS total
          FROM finance_payments
          WHERE recipient_id=$1 AND test_mode=0
            AND status IN ('SUCCESSFUL','PARTIALLY_REFUNDED','REFUNDED')
        `, [recipientId]),
        postgresGet(`
          SELECT COALESCE(SUM(r.amount_minor),0) AS total
          FROM finance_refunds r
          JOIN finance_payments p ON p.id=r.payment_id
          WHERE p.recipient_id=$1 AND p.test_mode=0 AND r.status='COMPLETED'
        `, [recipientId]),
        postgresGet(`
          SELECT COALESCE(SUM(outstanding_minor),0) AS total
          FROM finance_invoices
          WHERE recipient_id=$1 AND status NOT IN ('DRAFT','CANCELLED','VOID','PAID')
        `, [recipientId]),
        postgresGet(`
          SELECT COUNT(*) AS count FROM finance_invoices
          WHERE recipient_id=$1 AND status NOT IN ('DRAFT','CANCELLED','VOID')
        `, [recipientId])
      ]);
    } else {
      payments = await sqliteGet(`
        SELECT COALESCE(SUM(amount_minor),0) AS total
        FROM finance_payments
        WHERE recipient_id=? AND test_mode=0
          AND status IN ('SUCCESSFUL','PARTIALLY_REFUNDED','REFUNDED')`, [recipientId]);
      refunds = await sqliteGet(`
        SELECT COALESCE(SUM(r.amount_minor),0) AS total
        FROM finance_refunds r
        JOIN finance_payments p ON p.id=r.payment_id
        WHERE p.recipient_id=? AND p.test_mode=0 AND r.status='COMPLETED'
      `, [recipientId]);
      outstanding = await sqliteGet(`
        SELECT COALESCE(SUM(outstanding_minor),0) AS total
        FROM finance_invoices
        WHERE recipient_id=? AND status NOT IN ('DRAFT','CANCELLED','VOID','PAID')
      `, [recipientId]);
      count = await sqliteGet(`
        SELECT COUNT(*) AS count FROM finance_invoices
        WHERE recipient_id=? AND status NOT IN ('DRAFT','CANCELLED','VOID')
      `, [recipientId]);
    }
    const paidMinor = Number(payments?.total || 0);
    const refundedMinor = Number(refunds?.total || 0);
    const outstandingMinor = Number(outstanding?.total || 0);
    const invoiceCount = Number(count?.count || 0);
    res.json({
      currency: 'PKR',
      paidMinor,
      refundedMinor,
      netPaidMinor: Math.max(0, paidMinor - refundedMinor),
      outstandingMinor,
      invoiceCount
    });
  });

  app.get('/api/recipient/wallet/transactions', requireSession('recipient'), async (req, res) => {
    const recipientId = req.session.userId;
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 100));
    let transactions;
    if (postgresMode) {
      transactions = await postgresQuery(`
        SELECT * FROM (
          SELECT 'PAYMENT' AS type,p.id,p.transaction_id AS reference,p.amount_minor,
            p.currency,p.status,p.created_at,p.confirmed_at AS effective_at,
            p.invoice_id,i.invoice_number
          FROM finance_payments p
          LEFT JOIN finance_invoices i ON i.id=p.invoice_id
          WHERE p.recipient_id=$1
          UNION ALL
          SELECT 'REFUND' AS type,r.id,r.refund_number AS reference,r.amount_minor,
            p.currency,r.status,r.created_at,r.created_at AS effective_at,
            p.invoice_id,i.invoice_number
          FROM finance_refunds r
          JOIN finance_payments p ON p.id=r.payment_id
          LEFT JOIN finance_invoices i ON i.id=p.invoice_id
          WHERE p.recipient_id=$2
        ) AS wallet_transactions
        ORDER BY created_at DESC,id DESC LIMIT $3
      `, [recipientId, recipientId, limit]);
    } else {
      transactions = await sqliteAll(`
        SELECT * FROM (
          SELECT 'PAYMENT' AS type,p.id,p.transaction_id AS reference,p.amount_minor,
            p.currency,p.status,p.created_at,p.confirmed_at AS effective_at,
            p.invoice_id,i.invoice_number
          FROM finance_payments p
          LEFT JOIN finance_invoices i ON i.id=p.invoice_id
          WHERE p.recipient_id=?
          UNION ALL
          SELECT 'REFUND' AS type,r.id,r.refund_number AS reference,r.amount_minor,
            p.currency,r.status,r.created_at,r.created_at AS effective_at,
            p.invoice_id,i.invoice_number
          FROM finance_refunds r
          JOIN finance_payments p ON p.id=r.payment_id
          LEFT JOIN finance_invoices i ON i.id=p.invoice_id
          WHERE p.recipient_id=?
        ) ORDER BY created_at DESC,id DESC LIMIT ?
      `, [recipientId, recipientId, limit]);
    }
    res.json({ transactions });
  });

  app.get('/api/recipient/wallet/refunds', requireSession('recipient'), async (req, res) => {
    const sql = `
      SELECT r.id,r.refund_number,r.payment_id,r.amount_minor,r.reason,r.status,
        r.provider_reference,r.created_at,p.transaction_id,p.currency
      FROM finance_refunds r
      JOIN finance_payments p ON p.id=r.payment_id
      WHERE p.recipient_id=${postgresMode ? '$1' : '?'} ORDER BY r.created_at DESC LIMIT 200
    `;
    const refunds = postgresMode
      ? await postgresQuery(sql, [req.session.userId])
      : await sqliteAll(sql, [req.session.userId]);
    res.json({ refunds });
  });

  app.get('/api/recipient/wallet/receipts/:paymentId', requireSession('recipient'), async (req, res) => {
    const sqliteSql = `
      SELECT p.id,p.transaction_id,p.amount_minor,p.currency,p.payment_method,p.status,
        p.confirmed_at,p.created_at,i.invoice_number,r.full_name,r.email
      FROM finance_payments p
      JOIN recipients r ON r.id=p.recipient_id
      LEFT JOIN finance_invoices i ON i.id=p.invoice_id
      WHERE p.id=? AND p.recipient_id=?
    `;
    const postgresSql = `
      SELECT p.id,p.transaction_id,p.amount_minor,p.currency,p.payment_method,p.status,
        p.confirmed_at,p.created_at,i.invoice_number,r.full_name,r.email
      FROM finance_payments p
      JOIN recipients r ON r.id=p.recipient_id
      LEFT JOIN finance_invoices i ON i.id=p.invoice_id
      WHERE p.id=$1::integer AND p.recipient_id=$2
    `;
    const payment = postgresMode
      ? await postgresGet(postgresSql, [req.params.paymentId, req.session.userId])
      : await sqliteGet(sqliteSql, [req.params.paymentId, req.session.userId]);
    if (!payment || !['SUCCESSFUL', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(payment.status)) {
      return res.status(404).json({ error: 'Payment receipt not found' });
    }

    res.set({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    res.type('application/pdf');
    res.attachment(`receipt-${safeDownloadFilename(payment.transaction_id, 'payment')}.pdf`);
    const pdf = new PDFDocument({ margin: 48 });
    pdf.pipe(res);
    pdf.fontSize(20).text('INFINITY CREATORS', { align: 'center' });
    pdf.moveDown().fontSize(15).text('Payment receipt');
    pdf.moveDown().fontSize(11)
      .text(`Receipt reference: ${payment.transaction_id}`)
      .text(`Customer: ${payment.full_name}`)
      .text(`Email: ${payment.email}`)
      .text(`Invoice: ${payment.invoice_number || 'Account payment'}`)
      .text(`Payment method: ${payment.payment_method}`)
      .text(`Status: ${payment.status}`)
      .text(`Date: ${payment.confirmed_at || payment.created_at}`)
      .text(`Amount: ${payment.currency} ${(payment.amount_minor / 100).toFixed(2)}`);
    pdf.end();
    if (audit) await audit(null, 'wallet.receipt.download', 'PAYMENT', payment.id, req);
  });

  app.get('/api/recipient/vault/categories', requireSession('recipient'), async (req, res) => {
    const sqliteSql = `
      SELECT id,name,document_prefix
      FROM document_categories WHERE is_active=1 ORDER BY sort_order,name
    `;
    const postgresSql = `
      SELECT id,name,document_prefix
      FROM document_categories WHERE is_active=1 ORDER BY sort_order,name
    `;
    const categories = postgresMode
      ? await postgresQuery(postgresSql)
      : await sqliteAll(sqliteSql);
    res.json({ categories });
  });

  app.get('/api/recipient/vault/documents', requireSession('recipient'), async (req, res) => {
    const recipientId = req.session.userId;
    const query = String(req.query.q || '').trim().slice(0, 100);
    const pattern = `%${query.replace(/[\\%_]/g, '\\$&')}%`;
    const categoryId = req.query.categoryId ? Number(req.query.categoryId) : null;
    if (categoryId !== null && (!Number.isSafeInteger(categoryId) || categoryId <= 0)) {
      return res.status(400).json({ error: 'Invalid document category' });
    }
    let category;
    if (categoryId !== null) {
      category = postgresMode
        ? await postgresGet('SELECT id FROM document_categories WHERE id=$1 AND is_active=1', [categoryId])
        : await sqliteGet('SELECT id FROM document_categories WHERE id=? AND is_active=1', [categoryId]);
    }
    if (categoryId !== null && !category) {
      return res.status(400).json({ error: 'Invalid document category' });
    }
    let credentials;
    let uploads;
    if (postgresMode) {
      [credentials, uploads] = await Promise.all([
        postgresQuery(`
          SELECT d.id,d.title,d.document_number,d.issue_date,d.status,c.id AS category_id,
            c.name AS category_name,d.created_at,'CREDENTIAL' AS document_type
          FROM documents d JOIN document_categories c ON c.id=d.category_id
          LEFT JOIN document_visibility v ON v.document_id=d.id
          WHERE d.recipient_id=$1 AND d.status IN ('APPROVED','ISSUED','VERIFIED')
            AND v.show_pdf=1
            AND ($2::integer IS NULL OR c.id=$2)
            AND ($3::text='' OR d.title LIKE $4 ESCAPE '\\' OR d.document_number LIKE $5 ESCAPE '\\')
          ORDER BY d.created_at DESC LIMIT 200
        `, [recipientId, categoryId, query, pattern, pattern]),
        postgresQuery(`
          SELECT d.id,d.original_filename AS title,d.mime_type,d.byte_size,d.created_at,
            d.category_id,COALESCE(c.name,sc.name,'Uncategorized') AS category_name,
            d.order_id,o.order_number,'UPLOAD' AS document_type
          FROM crm_customer_documents d
          LEFT JOIN document_categories c ON c.id=d.category_id
          LEFT JOIN crm_orders o ON o.id=d.order_id AND o.recipient_id=d.recipient_id
          LEFT JOIN crm_service_categories sc ON sc.id=o.category_id
          WHERE d.recipient_id=$1 AND ($2::integer IS NULL OR d.category_id=$2)
            AND ($3::text='' OR d.original_filename LIKE $4 ESCAPE '\\' OR COALESCE(o.order_number,'') LIKE $5 ESCAPE '\\')
          ORDER BY d.created_at DESC LIMIT 200
        `, [recipientId, categoryId, query, pattern, pattern])
      ]);
    } else {
      [credentials, uploads] = await Promise.all([
        sqliteAll(`
          SELECT d.id,d.title,d.document_number,d.issue_date,d.status,c.id AS category_id,
            c.name AS category_name,d.created_at,'CREDENTIAL' AS document_type
          FROM documents d JOIN document_categories c ON c.id=d.category_id
          LEFT JOIN document_visibility v ON v.document_id=d.id
          WHERE d.recipient_id=? AND d.status IN ('APPROVED','ISSUED','VERIFIED')
            AND v.show_pdf=1
            AND (? IS NULL OR c.id=?)
            AND (?='' OR d.title LIKE ? ESCAPE '\\' OR d.document_number LIKE ? ESCAPE '\\')
          ORDER BY d.created_at DESC LIMIT 200
        `, [recipientId, categoryId, categoryId, query, pattern, pattern]),
        sqliteAll(`
          SELECT d.id,d.original_filename AS title,d.mime_type,d.byte_size,d.created_at,
            d.category_id,COALESCE(c.name,sc.name,'Uncategorized') AS category_name,
            d.order_id,o.order_number,'UPLOAD' AS document_type
          FROM crm_customer_documents d
          LEFT JOIN document_categories c ON c.id=d.category_id
          LEFT JOIN crm_orders o ON o.id=d.order_id AND o.recipient_id=d.recipient_id
          LEFT JOIN crm_service_categories sc ON sc.id=o.category_id
          WHERE d.recipient_id=? AND (? IS NULL OR d.category_id=?)
            AND (?='' OR d.original_filename LIKE ? ESCAPE '\\' OR COALESCE(o.order_number,'') LIKE ? ESCAPE '\\')
          ORDER BY d.created_at DESC LIMIT 200
        `, [recipientId, categoryId, categoryId, query, pattern, pattern])
      ]);
    }
    res.json({
      documents: [
        ...credentials.map(document => ({
          ...document,
          downloadUrl: `/api/recipient/documents/${document.id}/file`
        })),
        ...uploads.map(document => ({
          ...document,
          downloadUrl: `/api/recipient/vault/files/${document.id}`
        }))
      ].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 200)
    });
  });

  app.post('/api/recipient/vault/documents', requireSession('recipient'), requireCsrf,
    documentUpload.single('file'), async (req, res) => {
      const file = req.file;
      if (!file) return res.status(400).json({ error: 'Choose a document to upload' });
      const extension = path.extname(file.originalname).toLowerCase();
      if (!fileTypes[extension] || file.mimetype !== fileTypes[extension] ||
        file.size <= 0 || !validFileSignature(extension, file.buffer)) {
        return res.status(400).json({ error: 'Upload is invalid or its file signature does not match' });
      }
      const categoryId = Number(req.body.categoryId);
      if (!Number.isSafeInteger(categoryId) || categoryId <= 0) {
        return res.status(400).json({ error: 'Choose an active document category' });
      }
      const category = postgresMode
        ? await postgresGet('SELECT id FROM document_categories WHERE id=$1::integer AND is_active=1', [categoryId])
        : await sqliteGet('SELECT id FROM document_categories WHERE id=? AND is_active=1', [categoryId]);
      if (!category) return res.status(400).json({ error: 'Choose an active document category' });
      const orderId = req.body.orderId ? Number(req.body.orderId) : null;
      let order;
      if (req.body.orderId) {
        order = postgresMode
          ? await postgresGet('SELECT id FROM crm_orders WHERE id=$1::integer AND recipient_id=$2', [orderId, req.session.userId])
          : await sqliteGet('SELECT id FROM crm_orders WHERE id=? AND recipient_id=?', [orderId, req.session.userId]);
      }
      if (req.body.orderId && (!Number.isSafeInteger(orderId) || !order)) {
        return res.status(404).json({ error: 'Customer order not found' });
      }

      const stored = uploadStorage.writePrivateFile('crm-uploads', file.buffer, extension);
      try {
        let documentId;
        if (postgresMode) {
          const result = await postgresRun(`
            INSERT INTO crm_customer_documents
              (recipient_id,order_id,category_id,original_filename,storage_key,mime_type,byte_size,
               sha256_hash,uploaded_by_type,uploaded_by_id)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'CUSTOMER',$9)
            RETURNING id
          `, [req.session.userId, orderId, category.id,
            safeDownloadFilename(file.originalname, 'document'), stored.storageKey,
            file.mimetype, file.size, crypto.createHash('sha256').update(file.buffer).digest('hex'),
            req.session.userId]);
          documentId = Number(result.rows?.[0]?.id);
        } else {
          const result = await sqliteRun(`
            INSERT INTO crm_customer_documents
              (recipient_id,order_id,category_id,original_filename,storage_key,mime_type,byte_size,
               sha256_hash,uploaded_by_type,uploaded_by_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'CUSTOMER', ?)
          `, [req.session.userId, orderId, category.id,
            safeDownloadFilename(file.originalname, 'document'), stored.storageKey,
            file.mimetype, file.size, crypto.createHash('sha256').update(file.buffer).digest('hex'),
            req.session.userId]);
          documentId = Number(result.lastInsertRowid);
        }
        res.status(201).json({ ok: true, documentId });
      } catch (error) {
        fs.rmSync(stored.filePath, { force: true });
        throw error;
      }
    });

  app.get('/api/recipient/vault/files/:id', requireSession('recipient'), async (req, res) => {
    const document = postgresMode
      ? await postgresGet(`
      SELECT id,storage_key,original_filename FROM crm_customer_documents
      WHERE id=$1::integer AND recipient_id=$2
    `, [req.params.id, req.session.userId])
      : await sqliteGet(`
      SELECT id,storage_key,original_filename FROM crm_customer_documents
      WHERE id=? AND recipient_id=?
    `, [req.params.id, req.session.userId]);
    if (!document) return res.status(404).json({ error: 'Document not found' });
    const filePath = uploadStorage.existingStoredPath('crm-uploads', document.storage_key,
      storedFileExtensions);
    if (!filePath) return res.status(404).json({ error: 'Document file not found' });
    res.download(filePath, safeDownloadFilename(document.original_filename, 'document'), {
      headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
    });
    if (audit) await audit(null, 'vault.document.download', 'CUSTOMER_DOCUMENT', document.id, req);
  });
}

module.exports = { registerCustomerRoutes };
