const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');

function registerReferralLoyaltyRoutes(app, { db, requireSession, requireCsrf, requirePermission, unifiedIdentity, audit }) {
  const timestamp = () => new Date().toISOString();
  const postgresMode = Boolean(db && typeof db.query === 'function' && typeof db.transaction === 'function');
  const transactionContext = new AsyncLocalStorage();
  let sqliteQueue = Promise.resolve();
  const queueSqlite = operation => {
    const result = sqliteQueue.then(operation);
    sqliteQueue = result.catch(() => {});
    return result;
  };
  const sqliteSql = sql => sql.replace(/\$(\d+)/g, '?$1');
  const one = async (sql, values = [], connection = null) => {
    if (postgresMode) {
      const result = await (connection || db).query(sql, values);
      return result.rows?.[0] || null;
    }
    const operation = () => db.prepare(sqliteSql(sql)).get(...values);
    return transactionContext.getStore() === db ? operation() : queueSqlite(operation);
  };
  const many = async (sql, values = [], connection = null) => {
    if (postgresMode) {
      const result = await (connection || db).query(sql, values);
      return result.rows || [];
    }
    const operation = () => db.prepare(sqliteSql(sql)).all(...values);
    return transactionContext.getStore() === db ? operation() : queueSqlite(operation);
  };
  const execute = async (sql, values = [], connection = null) => {
    if (postgresMode) return (connection || db).query(sql, values);
    const operation = () => db.prepare(sqliteSql(sql)).run(...values);
    return transactionContext.getStore() === db ? operation() : queueSqlite(operation);
  };
  const rolledBack = response => ({ rollback: true, response });
  const withTransaction = async operation => {
    if (postgresMode) {
      try {
        return await db.transaction(async connection => {
          const result = await operation(connection);
          if (result?.rollback) {
            const error = new Error('Route transaction rolled back');
            error.routeRollback = result;
            throw error;
          }
          return result;
        });
      } catch (error) {
        if (error.routeRollback) return error.routeRollback.response;
        throw error;
      }
    }
    return queueSqlite(async () => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = await transactionContext.run(db, () => operation(db));
        if (result?.rollback) {
          db.exec('ROLLBACK');
          return result.response;
        }
        db.exec('COMMIT');
        return result;
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch {}
        throw error;
      }
    });
  };
  const isUniqueViolation = error => error?.code === '23505' || error?.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE';
  const identityFor = req => unifiedIdentity(req);
  const parseList = value => {
    try {
      if (Array.isArray(value)) return value;
      const parsed = JSON.parse(value || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };
  const withBenefits = level => ({
    ...level,
    benefits_json: typeof level.benefits_json === 'string'
      ? level.benefits_json
      : JSON.stringify(level.benefits_json ?? []),
    benefits: parseList(level.benefits_json)
  });
  const timestampValue = value => value instanceof Date ? value.toISOString() : value;
  const ensureAccount = (identityId, connection = null) => execute(`
    INSERT INTO loyalty_accounts (identity_id) VALUES ($1)
    ON CONFLICT (identity_id) DO NOTHING
  `, [identityId], connection);
  const isPositiveInteger = value => Number.isSafeInteger(Number(value)) && Number(value) > 0;
  const promotionEligibility = async ({ code, serviceId, packageId, addonIds, recipientId }) => {
    const service = await one(`
      SELECT id,name,currency,pricing_type FROM crm_services
      WHERE id=$1 AND is_active=1 AND is_public=1
    `, [serviceId]);
    if (!service) return { error: 'Service is unavailable' };
    const packageRow = packageId ? await one(`
      SELECT id,service_id,price_minor,currency FROM service_packages
      WHERE id=$1 AND service_id=$2 AND is_active=1 AND is_public=1
    `, [packageId, service.id]) : null;
    if (packageId && !packageRow) return { error: 'Package is unavailable' };
    const addons = await Promise.all(addonIds.map(id => one(`
      SELECT id,price_minor,currency FROM service_addons
      WHERE id=$1 AND service_id=$2 AND is_active=1 AND is_public=1
    `, [id, service.id])));
    if (addons.some(addon => !addon)) return { error: 'One or more add-ons are unavailable' };
    const currency = packageRow?.currency || service.currency;
    if (addons.some(addon => addon.currency !== currency)) return { error: 'Add-on currency does not match the selected service package' };
    const subtotal = (packageRow ? Number(packageRow.price_minor) : 0) +
      addons.reduce((sum, addon) => sum + Number(addon.price_minor), 0);
    if (!Number.isSafeInteger(subtotal) || subtotal <= 0) return { error: 'A coupon requires a priced package or add-on' };
    const promotion = await one("SELECT * FROM service_promotions WHERE code=$1 AND status='ACTIVE'", [code]);
    const currentTime = timestamp();
    if (!promotion || (promotion.service_id && Number(promotion.service_id) !== Number(service.id)) ||
        (promotion.starts_at && timestampValue(promotion.starts_at) > currentTime) ||
        (promotion.ends_at && timestampValue(promotion.ends_at) < currentTime) ||
        subtotal < Number(promotion.minimum_amount_minor)) return { error: 'Coupon is invalid or unavailable for this order' };
    const uses = Number((await one('SELECT COUNT(*) AS count FROM service_promotion_uses WHERE promotion_id=$1', [promotion.id])).count);
    const customerUses = Number((await one('SELECT COUNT(*) AS count FROM service_promotion_uses WHERE promotion_id=$1 AND recipient_id=$2',
      [promotion.id, recipientId])).count);
    if ((promotion.usage_limit && uses >= promotion.usage_limit) || customerUses >= promotion.per_customer_limit) {
      return { error: 'Coupon usage limit has been reached' };
    }
    let discount;
    if (promotion.discount_type === 'PERCENT' && Number.isSafeInteger(promotion.discount_value) &&
        promotion.discount_value >= 1 && promotion.discount_value <= 100) {
      discount = Number((BigInt(subtotal) * BigInt(promotion.discount_value)) / 100n);
    } else if (promotion.discount_type === 'FIXED' && Number.isSafeInteger(promotion.discount_value) &&
        promotion.discount_value > 0) {
      discount = Math.min(subtotal, promotion.discount_value);
    } else {
      return { error: 'Coupon configuration is invalid' };
    }
    return { promotion, service, subtotal, discount, currency };
  };

  app.get('/api/recipient/referrals', requireSession('recipient'), async (req, res) => {
    const identity = await identityFor(req);
    if (!identity) return res.status(404).json({ error: 'Unified account not found' });
    let referral = await one('SELECT code FROM referral_codes WHERE identity_id=$1', [identity.id]);
    if (!referral) {
      for (let attempt = 0; attempt < 4 && !referral; attempt += 1) {
        const code = crypto.randomBytes(6).toString('hex').toUpperCase();
        try {
          referral = await one(`
            INSERT INTO referral_codes (identity_id,code) VALUES ($1,$2)
            ON CONFLICT (identity_id) DO NOTHING
            RETURNING code
          `, [identity.id, code]);
          if (!referral) referral = await one('SELECT code FROM referral_codes WHERE identity_id=$1', [identity.id]);
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          referral = await one('SELECT code FROM referral_codes WHERE identity_id=$1', [identity.id]);
        }
      }
    }
    const referrals = await many(`
      SELECT a.id,a.status,a.created_at,a.rewarded_at,i.full_name AS referred_name,
        (SELECT points FROM referral_rewards r WHERE r.association_id=a.id) AS reward_points
      FROM referral_associations a
      JOIN unified_user_identities i ON i.id=a.referred_identity_id
      WHERE a.referrer_identity_id=$1 ORDER BY a.created_at DESC
    `, [identity.id]);
    res.json({ code: referral?.code || null, referrals });
  });

  app.post('/api/recipient/referrals/apply', requireSession('recipient'), requireCsrf, async (req, res) => {
    const identity = await identityFor(req);
    if (!identity) return res.status(404).json({ error: 'Unified account not found' });
    const code = String(req.body.code || '').trim().toUpperCase();
    if (!/^[A-F0-9]{12}$/.test(code)) return res.status(400).json({ error: 'Referral code is invalid' });
    const referrer = await one(`
      SELECT i.id FROM referral_codes c JOIN unified_user_identities i ON i.id=c.identity_id
      WHERE c.code=$1 AND i.account_status='ACTIVE'
    `, [code]);
    if (!referrer) return res.status(404).json({ error: 'Referral code was not found' });
    if (Number(referrer.id) === Number(identity.id)) return res.status(400).json({ error: 'You cannot refer yourself' });
    if (await one('SELECT id FROM referral_associations WHERE referred_identity_id=$1', [identity.id])) {
      return res.status(409).json({ error: 'This account has already used a referral code' });
    }
    try {
      const association = await one(`
        INSERT INTO referral_associations (referrer_identity_id,referred_identity_id) VALUES ($1,$2)
        ON CONFLICT (referred_identity_id) DO NOTHING
        RETURNING id
      `, [referrer.id, identity.id]);
      if (!association) return res.status(409).json({ error: 'This account has already used a referral code' });
      res.status(201).json({ ok: true, status: 'PENDING' });
    } catch (error) {
      if (isUniqueViolation(error)) return res.status(409).json({ error: 'This account has already used a referral code' });
      throw error;
    }
  });

  app.get('/api/admin/referrals', requireSession('admin'), requirePermission('crm:manage'), async (req, res) => {
    const referrals = await many(`
      SELECT a.id,a.status,a.created_at,a.rewarded_at,
        r.full_name AS referrer_name,r.normalized_email AS referrer_email,
        i.full_name AS referred_name,i.normalized_email AS referred_email,
        (SELECT COUNT(*) FROM crm_orders o WHERE o.recipient_id=i.recipient_id
          AND o.status IN ('COMPLETED','DELIVERED','CLOSED')) AS qualifying_orders,
        rr.points AS reward_points
      FROM referral_associations a
      JOIN unified_user_identities r ON r.id=a.referrer_identity_id
      JOIN unified_user_identities i ON i.id=a.referred_identity_id
      LEFT JOIN referral_rewards rr ON rr.association_id=a.id
      ORDER BY a.created_at DESC
    `);
    res.json({ referrals: referrals.map(referral => ({
      ...referral,
      qualifying_orders: Number(referral.qualifying_orders)
    })) });
  });

  app.post('/api/admin/referrals/:id/reward', requireSession('admin'), requirePermission('crm:manage'), requireCsrf, async (req, res) => {
    const associationId = Number(req.params.id);
    const points = Number(req.body.points);
    const reason = String(req.body.reason || '').trim();
    if (!Number.isSafeInteger(associationId) || !isPositiveInteger(points) || points > 100000 ||
        !reason || reason.length > 300) return res.status(400).json({ error: 'Reward amount and reason are required' });
    const adminIdentity = await identityFor(req);
    try {
      const response = await withTransaction(async connection => {
      const association = await one(`
        SELECT a.*,i.recipient_id FROM referral_associations a
        JOIN unified_user_identities i ON i.id=a.referred_identity_id WHERE a.id=$1
        ${postgresMode ? 'FOR UPDATE OF a' : ''}
      `, [associationId], connection);
      if (!association) {
        return rolledBack(res.status(404).json({ error: 'Referral not found' }));
      }
      if (!association.recipient_id || !await one(`
        SELECT 1 FROM crm_orders WHERE recipient_id=$1 AND status IN ('COMPLETED','DELIVERED','CLOSED') LIMIT 1
      `, [association.recipient_id], connection)) {
        return rolledBack(res.status(409).json({ error: 'The referred member must complete a service order before a reward is issued' }));
      }
      if (association.status === 'REWARDED' || await one('SELECT id FROM referral_rewards WHERE association_id=$1', [association.id], connection)) {
        return rolledBack(res.status(409).json({ error: 'A reward has already been issued for this referral' }));
      }
      await ensureAccount(association.referrer_identity_id, connection);
      const transaction = await one(`
        INSERT INTO loyalty_transactions (identity_id,actor_identity_id,point_delta,reason,source_type,source_id)
        VALUES ($1, $2, $3, $4, 'REFERRAL', $5)
        RETURNING id
      `, [association.referrer_identity_id, adminIdentity?.id || null, points, reason, association.id], connection);
      await execute(`
        UPDATE loyalty_accounts SET balance=balance+$1,updated_at=$2 WHERE identity_id=$3
      `, [points, timestamp(), association.referrer_identity_id], connection);
      await execute(`
        INSERT INTO referral_rewards (association_id,loyalty_transaction_id,points,awarded_by_identity_id)
        VALUES ($1, $2, $3, $4)
      `, [association.id, Number(transaction.id), points, adminIdentity?.id || null], connection);
      await execute("UPDATE referral_associations SET status='REWARDED',rewarded_at=$1 WHERE id=$2", [timestamp(), association.id], connection);
      await audit(req.session.userId, 'referral.reward', 'REFERRAL', association.id, req, { points, reason });
      return res.status(201).json({ ok: true, points });
      });
      if (response) return response;
    } catch (error) {
      if (isUniqueViolation(error)) return res.status(409).json({ error: 'A reward has already been issued for this referral' });
      throw error;
    }
  });

  app.get('/api/memberships/levels', async (req, res) => {
    const levels = (await many(`
      SELECT id,name,description,minimum_points,benefits_json,sort_order
      FROM membership_levels WHERE is_active=1 ORDER BY sort_order,minimum_points,id
    `)).map(withBenefits);
    res.json({ levels });
  });

  app.get('/api/recipient/membership', requireSession('recipient'), async (req, res) => {
    const identity = await identityFor(req);
    if (!identity) return res.status(404).json({ error: 'Unified account not found' });
    await ensureAccount(identity.id);
    const current = await one(`
      SELECT e.id,e.status,e.enrolled_at,l.id AS level_id,l.name,l.description,l.minimum_points,l.benefits_json,
        a.balance AS points_balance
      FROM membership_enrollments e JOIN membership_levels l ON l.id=e.level_id
      JOIN loyalty_accounts a ON a.identity_id=e.identity_id
      WHERE e.identity_id=$1 AND e.status='ACTIVE'
    `, [identity.id]);
    res.json({ membership: current ? { ...withBenefits(current), points_balance: Number(current.points_balance) } : null,
      pointsBalance: Number((await one('SELECT balance FROM loyalty_accounts WHERE identity_id=$1', [identity.id])).balance) });
  });

  app.post('/api/recipient/membership/enroll', requireSession('recipient'), requireCsrf, async (req, res) => {
    const identity = await identityFor(req);
    const levelId = Number(req.body.levelId);
    if (!identity || !Number.isSafeInteger(levelId)) return res.status(400).json({ error: 'Membership level is invalid' });
    await ensureAccount(identity.id);
    try {
      const response = await withTransaction(async connection => {
      const level = await one('SELECT * FROM membership_levels WHERE id=$1 AND is_active=1', [levelId], connection);
      if (!level) {
        return rolledBack(res.status(404).json({ error: 'Membership level not found' }));
      }
      const points = Number((await one(`SELECT balance FROM loyalty_accounts WHERE identity_id=$1
        ${postgresMode ? 'FOR UPDATE' : ''}`, [identity.id], connection)).balance);
      if (points < level.minimum_points) {
        return rolledBack(res.status(403).json({ error: 'This membership level requires more loyalty points' }));
      }
      const existing = await one("SELECT id,level_id FROM membership_enrollments WHERE identity_id=$1 AND status='ACTIVE'", [identity.id], connection);
      if (existing && Number(existing.level_id) === levelId) {
        return rolledBack(res.status(409).json({ error: 'You are already enrolled in this membership level' }));
      }
      if (existing) await execute("UPDATE membership_enrollments SET status='CANCELLED',updated_at=$1 WHERE id=$2",
        [timestamp(), existing.id], connection);
      await execute(`
        INSERT INTO membership_enrollments (identity_id,level_id,status,enrolled_at,updated_at)
        VALUES ($1, $2, 'ACTIVE', $3, $4)
        ON CONFLICT (identity_id) DO UPDATE SET level_id=excluded.level_id,status='ACTIVE',enrolled_at=excluded.enrolled_at,updated_at=excluded.updated_at
      `, [identity.id, levelId, timestamp(), timestamp()], connection);
      return res.status(201).json({ ok: true, level: level.name });
      });
      if (response) return response;
    } catch (error) {
      throw error;
    }
  });

  app.get('/api/loyalty/rewards', async (req, res) => {
    res.json({ rewards: await many(`
      SELECT id,name,description,points_cost FROM loyalty_rewards WHERE is_active=1 ORDER BY points_cost,id
    `) });
  });

  app.get('/api/recipient/loyalty', requireSession('recipient'), async (req, res) => {
    const identity = await identityFor(req);
    if (!identity) return res.status(404).json({ error: 'Unified account not found' });
    await ensureAccount(identity.id);
    res.json({
      balance: Number((await one('SELECT balance FROM loyalty_accounts WHERE identity_id=$1', [identity.id])).balance),
      transactions: await many(`
        SELECT id,point_delta,reason,source_type,created_at FROM loyalty_transactions
        WHERE identity_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100
      `, [identity.id]),
      redemptions: await many(`
        SELECT x.id,x.points_spent,x.status,x.created_at,r.name AS reward_name
        FROM loyalty_redemptions x JOIN loyalty_rewards r ON r.id=x.reward_id
        WHERE x.identity_id=$1 ORDER BY x.created_at DESC LIMIT 100
      `, [identity.id])
    });
  });

  app.post('/api/recipient/loyalty/redeem', requireSession('recipient'), requireCsrf, async (req, res) => {
    const identity = await identityFor(req);
    const rewardId = Number(req.body.rewardId);
    if (!identity || !Number.isSafeInteger(rewardId)) return res.status(400).json({ error: 'Reward is invalid' });
    try {
      const response = await withTransaction(async connection => {
      const reward = await one('SELECT * FROM loyalty_rewards WHERE id=$1 AND is_active=1', [rewardId], connection);
      if (!reward) {
        return rolledBack(res.status(404).json({ error: 'Reward not found' }));
      }
      await ensureAccount(identity.id, connection);
      const account = await one(`SELECT balance FROM loyalty_accounts WHERE identity_id=$1
        ${postgresMode ? 'FOR UPDATE' : ''}`, [identity.id], connection);
      if (account.balance < reward.points_cost) {
        return rolledBack(res.status(409).json({ error: 'Not enough loyalty points to redeem this reward' }));
      }
      const transaction = await one(`
        INSERT INTO loyalty_transactions (identity_id,point_delta,reason,source_type)
        VALUES ($1, $2, $3, 'REDEMPTION')
        RETURNING id
      `, [identity.id, -reward.points_cost, `Redeemed: ${reward.name}`], connection);
      const redemption = await one(`
        INSERT INTO loyalty_redemptions (identity_id,reward_id,points_spent,loyalty_transaction_id)
        VALUES ($1, $2, $3, $4)
        RETURNING id
      `, [identity.id, reward.id, reward.points_cost, Number(transaction.id)], connection);
      await execute('UPDATE loyalty_accounts SET balance=balance-$1,updated_at=$2 WHERE identity_id=$3',
        [reward.points_cost, timestamp(), identity.id], connection);
      return res.status(201).json({ ok: true, redemptionId: Number(redemption.id), reward: reward.name });
      });
      if (response) return response;
    } catch (error) {
      throw error;
    }
  });

  app.get('/api/admin/loyalty/accounts', requireSession('admin'), requirePermission('crm:manage'), async (req, res) => {
    res.json({ accounts: await many(`
      SELECT a.identity_id,i.full_name,i.normalized_email,a.balance,a.updated_at
      FROM loyalty_accounts a JOIN unified_user_identities i ON i.id=a.identity_id ORDER BY i.full_name
    `) });
  });

  app.post('/api/admin/loyalty/adjustments', requireSession('admin'), requirePermission('crm:manage'), requireCsrf, async (req, res) => {
    const identityId = Number(req.body.identityId);
    const pointDelta = Number(req.body.pointDelta);
    const reason = String(req.body.reason || '').trim();
    if (!Number.isSafeInteger(identityId) || !Number.isSafeInteger(pointDelta) || pointDelta === 0 ||
        Math.abs(pointDelta) > 100000 || reason.length < 5 || reason.length > 300) {
      return res.status(400).json({ error: 'A valid account, point adjustment, and reason are required' });
    }
    if (!await one("SELECT id FROM unified_user_identities WHERE id=$1 AND account_status='ACTIVE'", [identityId])) {
      return res.status(404).json({ error: 'Unified account not found' });
    }
    const adminIdentity = await identityFor(req);
    try {
      const response = await withTransaction(async connection => {
      await ensureAccount(identityId, connection);
      const current = await one(`SELECT balance FROM loyalty_accounts WHERE identity_id=$1
        ${postgresMode ? 'FOR UPDATE' : ''}`, [identityId], connection);
      const currentBalance = Number(current.balance);
      if (currentBalance + pointDelta < 0) {
        return rolledBack(res.status(409).json({ error: 'Adjustment cannot make the points balance negative' }));
      }
      await execute(`
        INSERT INTO loyalty_transactions (identity_id,actor_identity_id,point_delta,reason,source_type)
        VALUES ($1, $2, $3, $4, 'ADJUSTMENT')
      `, [identityId, adminIdentity?.id || null, pointDelta, reason], connection);
      await execute('UPDATE loyalty_accounts SET balance=balance+$1,updated_at=$2 WHERE identity_id=$3',
        [pointDelta, timestamp(), identityId], connection);
      await audit(req.session.userId, 'loyalty.adjustment', 'LOYALTY_ACCOUNT', identityId, req, { pointDelta, reason });
      return res.status(201).json({ ok: true, balance: currentBalance + pointDelta });
      });
      if (response) return response;
    } catch (error) {
      throw error;
    }
  });

  app.get('/api/admin/memberships/levels', requireSession('admin'), requirePermission('crm:manage'), async (req, res) => {
    const levels = (await many('SELECT * FROM membership_levels ORDER BY sort_order,minimum_points,id'))
      .map(withBenefits);
    res.json({ levels });
  });

  app.post('/api/admin/memberships/levels', requireSession('admin'), requirePermission('crm:manage'), requireCsrf, async (req, res) => {
    const name = String(req.body.name || '').trim();
    const description = String(req.body.description || '').trim();
    const minimumPoints = Number(req.body.minimumPoints);
    const benefits = req.body.benefits;
    if (!name || name.length > 80 || description.length > 500 || !Number.isSafeInteger(minimumPoints) || minimumPoints < 0 ||
        !Array.isArray(benefits) || benefits.length > 20 || benefits.some(value => typeof value !== 'string' || value.length > 150)) {
      return res.status(400).json({ error: 'Membership level configuration is invalid' });
    }
    try {
      const result = await one(`
        INSERT INTO membership_levels (name,description,minimum_points,benefits_json,sort_order,is_active)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id
      `, [name, description, minimumPoints, JSON.stringify(benefits), Number(req.body.sortOrder || 0),
        req.body.isActive === false ? 0 : 1]);
      await audit(req.session.userId, 'membership.level.create', 'MEMBERSHIP_LEVEL', Number(result.id), req, { name });
      res.status(201).json({ ok: true, levelId: Number(result.id) });
    } catch (error) {
      if (isUniqueViolation(error)) return res.status(409).json({ error: 'Membership level already exists' });
      throw error;
    }
  });

  app.get('/api/admin/promotions', requireSession('admin'), requirePermission('crm:manage'), async (req, res) => {
    res.json({ promotions: await many(`
      SELECT p.*,s.name AS service_name FROM service_promotions p
      LEFT JOIN crm_services s ON s.id=p.service_id ORDER BY p.created_at DESC
    `) });
  });

  app.post('/api/admin/promotions', requireSession('admin'), requirePermission('crm:manage'), requireCsrf, async (req, res) => {
    const code = String(req.body.code || '').trim().toUpperCase();
    const serviceId = req.body.serviceId ? Number(req.body.serviceId) : null;
    const discountType = String(req.body.discountType || '').toUpperCase();
    const discountValue = Number(req.body.discountValue);
    const usageLimit = req.body.usageLimit === '' || req.body.usageLimit === undefined ? null : Number(req.body.usageLimit);
    const perCustomerLimit = Number(req.body.perCustomerLimit ?? 1);
    const minimumAmount = Number(req.body.minimumAmountMinor ?? 0);
    const startsAt = req.body.startsAt ? String(req.body.startsAt) : null;
    const endsAt = req.body.endsAt ? String(req.body.endsAt) : null;
    if (!/^[A-Z0-9_-]{3,40}$/.test(code) ||
        (serviceId !== null && (!Number.isSafeInteger(serviceId) || !await one('SELECT id FROM crm_services WHERE id=$1', [serviceId]))) ||
        !['PERCENT','FIXED'].includes(discountType) || !Number.isSafeInteger(discountValue) ||
        (discountType === 'PERCENT' ? discountValue < 1 || discountValue > 100 : discountValue < 1) ||
        !Number.isSafeInteger(minimumAmount) || minimumAmount < 0 ||
        (usageLimit !== null && (!Number.isSafeInteger(usageLimit) || usageLimit < 1)) ||
        !Number.isSafeInteger(perCustomerLimit) || perCustomerLimit < 1 || perCustomerLimit > 100 ||
        (startsAt && !Number.isFinite(Date.parse(startsAt))) || (endsAt && !Number.isFinite(Date.parse(endsAt))) ||
        (startsAt && endsAt && startsAt > endsAt)) return res.status(400).json({ error: 'Promotion configuration is invalid' });
    try {
      const result = await one(`
        INSERT INTO service_promotions
          (code,service_id,discount_type,discount_value,minimum_amount_minor,usage_limit,per_customer_limit,starts_at,ends_at,status)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING id
      `, [code, serviceId, discountType, discountValue, minimumAmount, usageLimit, perCustomerLimit,
        startsAt, endsAt, req.body.isActive === false ? 'DRAFT' : 'ACTIVE']);
      await audit(req.session.userId, 'promotion.create', 'SERVICE_PROMOTION', Number(result.id), req, { code });
      res.status(201).json({ ok: true, promotionId: Number(result.id) });
    } catch (error) {
      if (isUniqueViolation(error)) return res.status(409).json({ error: 'Promotion code already exists' });
      throw error;
    }
  });

  app.put('/api/admin/promotions/:id', requireSession('admin'), requirePermission('crm:manage'), requireCsrf, async (req, res) => {
    const promotion = await one('SELECT * FROM service_promotions WHERE id=$1', [req.params.id]);
    if (!promotion) return res.status(404).json({ error: 'Promotion not found' });
    const code = String(req.body.code ?? promotion.code).trim().toUpperCase();
    const type = String(req.body.discountType ?? promotion.discount_type).toUpperCase();
    const value = Number(req.body.discountValue ?? promotion.discount_value);
    const limit = req.body.usageLimit === '' || req.body.usageLimit === null ? null : Number(req.body.usageLimit ?? promotion.usage_limit);
    const perCustomerLimit = Number(req.body.perCustomerLimit ?? promotion.per_customer_limit);
    const minimum = Number(req.body.minimumAmountMinor ?? promotion.minimum_amount_minor);
    const startsAt = timestampValue(req.body.startsAt ?? promotion.starts_at);
    const endsAt = timestampValue(req.body.endsAt ?? promotion.ends_at);
    const status = req.body.isActive === false ? 'DRAFT' : 'ACTIVE';
    const hasUses = Boolean(await one('SELECT 1 FROM service_promotion_uses WHERE promotion_id=$1 LIMIT 1', [promotion.id]));
    if (!/^[A-Z0-9_-]{3,40}$/.test(code) || !['PERCENT','FIXED'].includes(type) ||
        !Number.isSafeInteger(value) || (type === 'PERCENT' ? value < 1 || value > 100 : value < 1) ||
        !Number.isSafeInteger(minimum) || minimum < 0 ||
        (limit !== null && (!Number.isSafeInteger(limit) || limit < 1)) ||
        !Number.isSafeInteger(perCustomerLimit) || perCustomerLimit < 1 || perCustomerLimit > 100 ||
        (startsAt && !Number.isFinite(Date.parse(startsAt))) || (endsAt && !Number.isFinite(Date.parse(endsAt))) ||
        (startsAt && endsAt && startsAt > endsAt)) return res.status(400).json({ error: 'Promotion configuration is invalid' });
    if (hasUses && (code !== promotion.code || type !== promotion.discount_type || value !== promotion.discount_value ||
        minimum !== promotion.minimum_amount_minor || limit !== promotion.usage_limit ||
        perCustomerLimit !== promotion.per_customer_limit || startsAt !== promotion.starts_at || endsAt !== promotion.ends_at)) {
      return res.status(409).json({ error: 'A used promotion cannot have its value or scope changed; disable it and create a replacement' });
    }
    try {
      await execute(`
        UPDATE service_promotions SET code=$1,discount_type=$2,discount_value=$3,minimum_amount_minor=$4,
          usage_limit=$5,per_customer_limit=$6,starts_at=$7,ends_at=$8,status=$9 WHERE id=$10
      `, [code, type, value, minimum, limit, perCustomerLimit, startsAt, endsAt, status, promotion.id]);
      await audit(req.session.userId, 'promotion.update', 'SERVICE_PROMOTION', promotion.id, req, { code, status });
      res.json({ ok: true, promotionId: promotion.id });
    } catch (error) {
      if (isUniqueViolation(error)) return res.status(409).json({ error: 'Promotion code already exists' });
      throw error;
    }
  });

  app.post('/api/promotions/validate', requireSession('recipient'), requireCsrf, async (req, res) => {
    const code = String(req.body.code || '').trim().toUpperCase();
    const serviceId = Number(req.body.serviceId);
    const packageId = req.body.packageId ? Number(req.body.packageId) : null;
    const addonIds = req.body.addonIds === undefined ? [] : req.body.addonIds;
    if (!/^[A-Z0-9_-]{3,40}$/.test(code) || !Number.isSafeInteger(serviceId) ||
        (packageId !== null && !Number.isSafeInteger(packageId)) ||
        !Array.isArray(addonIds) || addonIds.length > 20 ||
        addonIds.some(id => !Number.isSafeInteger(Number(id)) || Number(id) <= 0) ||
        new Set(addonIds.map(Number)).size !== addonIds.length) return res.status(400).json({ error: 'Coupon request is invalid' });
    const result = await promotionEligibility({
      code, serviceId, packageId, addonIds: addonIds.map(Number), recipientId: req.session.userId
    });
    if (result.error) return res.status(400).json({ error: result.error });
    res.json({
      valid: true,
      code: result.promotion.code,
      subtotalMinor: result.subtotal,
      discountMinor: result.discount,
      totalMinor: result.subtotal - result.discount,
      currency: result.currency
    });
  });

  app.get('/api/offers', async (req, res) => {
    res.json({
      promotions: await many(`
        SELECT code,discount_type,discount_value,minimum_amount_minor,starts_at,ends_at
        FROM service_promotions WHERE status='ACTIVE'
          AND (starts_at IS NULL OR starts_at<=$1) AND (ends_at IS NULL OR ends_at>=$2)
        ORDER BY created_at DESC
      `, [timestamp(), timestamp()]),
      membershipLevels: (await many(`
        SELECT id,name,description,minimum_points,benefits_json FROM membership_levels
        WHERE is_active=1 ORDER BY sort_order,minimum_points,id
      `)).map(withBenefits),
      rewards: await many('SELECT id,name,description,points_cost FROM loyalty_rewards WHERE is_active=1 ORDER BY points_cost,id')
    });
  });
}

module.exports = { registerReferralLoyaltyRoutes };
