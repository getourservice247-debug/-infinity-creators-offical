exports.handler = async () => {
  try {
    const app = require('../../src/app');
    const backgroundJobs = app.backgroundJobs;
    if (!backgroundJobs) return { statusCode: 503, body: JSON.stringify({ error: 'Background jobs are not configured' }) };
    const breached = await backgroundJobs.runSlaSweep();
    if (typeof backgroundJobs.processAnalyticsSchedules === 'function') {
      await backgroundJobs.processAnalyticsSchedules();
    }
    return { statusCode: 200, body: JSON.stringify({ ok: true, breachedCount: breached.length }) };
  } catch (error) {
    console.error('Netlify scheduled jobs failed:', error);
    return { statusCode: 500, body: JSON.stringify({ error: 'Scheduled jobs failed' }) };
  }
};

exports.config = {
  schedule: "@hourly"
};
