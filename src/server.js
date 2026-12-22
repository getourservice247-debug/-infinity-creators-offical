require('./config/env');
const { validateProductionConfiguration } = require('./config/env');
const { assertPostgresRouteIntegration } = require('./db/postgres/integration-status');

function startServer() {
  validateProductionConfiguration();
  if (process.env.NODE_ENV === 'production') assertPostgresRouteIntegration();

  const app = require('./app');
  const db = app.database;
  const { runSlaSweep } = require('./support/sla');
  const port = Number(process.env.PORT || 3000);

  return app.listen(port, () => {
    console.log(`Infinity Creators portal listening on http://localhost:${port}`);
    if (process.env.NODE_ENV !== 'production') {
      const processSlaEvents = async () => {
        try {
          const breached = await runSlaSweep(db);
          if (breached.length) console.log(`Customer support SLA processor recorded ${breached.length} breach event(s).`);
        } catch (error) {
          console.error('Customer support SLA processor failed:', error);
        }
      };
      processSlaEvents();
      const slaTimer = setInterval(processSlaEvents, 60_000);
      slaTimer.unref();
    }
  });
}

if (require.main === module) startServer();

module.exports = { startServer };
