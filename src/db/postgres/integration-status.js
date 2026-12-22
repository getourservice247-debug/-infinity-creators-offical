const fs = require('node:fs');
const path = require('node:path');

const manifestPath = path.resolve(__dirname, '..', '..', '..', 'PHASE_5_POSTGRES_MIGRATION_MANIFEST.json');

function readIntegrationManifest() {
  if (!fs.existsSync(manifestPath)) {
    return {
      status: 'NOT_STARTED',
      migratedModules: [],
      remainingSqliteModules: [],
      actualPostgresServerVerified: false
    };
  }
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}

function assertPostgresRouteIntegration() {
  const manifest = readIntegrationManifest();
  if (manifest.status !== 'READY_FOR_POSTGRES_RUNTIME') {
    throw new Error('PostgreSQL application route integration is incomplete');
  }
  if (!manifest.actualPostgresServerVerified) {
    throw new Error('PostgreSQL server workflows require isolated real-PostgreSQL verification');
  }
  return manifest;
}

module.exports = { manifestPath, readIntegrationManifest, assertPostgresRouteIntegration };
