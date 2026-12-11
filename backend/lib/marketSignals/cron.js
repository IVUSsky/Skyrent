// График (софийско време), само за org 1 (Sky Capital):
//   • всеки понеделник 07:30     — EURIBOR (ECB)
//   • на 20-о число 07:40        — нови жилищни кредити (БНБ през ECB)
//   • 15-о число на март, юни, септември, декември 07:50 — безработица (Евростат)
//   • 10 януари и 10 юли 08:00   — напомняне „EURIBOR преди преизчисляването"
// След всяко сваляне: сравнение и известие САМО при смяна на цвета.
const cron = require('node-cron');
const { refresh, checkAndNotify, sendResetReminder } = require('./index');

const TZ = { timezone: 'Europe/Sofia' };

function startMarketSignalsCron(db) {
  const run = (only) => async () => {
    try {
      const st = await refresh(db, { only });
      const bad = only.filter(k => st[k] && !st[k].ok).map(k => `${k}: ${st[k].error}`);
      if (bad.length) console.error('[marketSignals] сваляне:', bad.join('; '));
      const { reasons } = await checkAndNotify(db);
      console.log(`[marketSignals] ${only.join(',')} обновено; известия: ${reasons.length}`);
    } catch (e) { console.error('[marketSignals]', e.message); }
  };
  cron.schedule('30 7 * * 1', run(['euribor']), TZ);
  cron.schedule('40 7 20 * *', run(['housing_loans', 'prices_rents']), TZ);
  cron.schedule('50 7 15 3,6,9,12 *', run(['unemployment']), TZ);
  cron.schedule('0 8 10 1,7 *', () => sendResetReminder(db).catch(e => console.error('[marketSignals] напомняне:', e.message)), TZ);
  console.log('[marketSignals] cron: EURIBOR Mon 07:30, кредити + цени/наеми 20-о 07:40, безработица 15.03/06/09/12 07:50, напомняне 10.01/10.07 08:00 (Europe/Sofia)');
}

module.exports = { startMarketSignalsCron };
