const express = require('express');

function createPrototypeApp() {
  const app = express();
  app.disable('x-powered-by');
  app.get('/__migration__/health', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      status: 'synthetic-prototype',
      database: 'not-connected',
      privateStorage: 'not-connected',
      liveData: false
    });
  });
  return app;
}

function createNetlifyServerApp() {
  const { validateProductionConfiguration } = require('../../src/config/env');
  validateProductionConfiguration();
  return require('../../src/app');
}

const app = process.env.NODE_ENV === 'production'
  ? createNetlifyServerApp()
  : createPrototypeApp();

if (require.main === module) {
  if (process.env.NODE_ENV !== 'production') {
    const port = Number(process.env.PORT || 3100);
    app.listen(port, () => {
      console.log(`Synthetic Netlify Server compatibility prototype listening locally on port ${port}`);
    });
  } else {
    app.listen(Number(process.env.PORT || 3000));
  }
}

module.exports = app;
module.exports.createPrototypeApp = createPrototypeApp;
module.exports.createNetlifyServerApp = createNetlifyServerApp;
module.exports.default = app;
module.exports.config = {
  path: '/*',
  excludedPath: ['/.netlify/*']
};
