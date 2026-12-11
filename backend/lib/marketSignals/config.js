// Праговете и кредитите — от config/market_signals.yaml. Чете се при всяко
// изчисление, за да важи промяната във файла без промяна в кода.
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const CONFIG_PATH = path.join(__dirname, '..', '..', 'config', 'market_signals.yaml');

const num = (v, name) => {
  const n = Number(v);
  if (v === null || v === undefined || v === '' || !Number.isFinite(n)) throw new Error(`market_signals.yaml: „${name}" трябва да е число`);
  return n;
};
const optNum = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

function normalize(raw) {
  const c = raw || {};
  return {
    euribor_6m: { amber: num(c.euribor_6m?.amber, 'euribor_6m.amber'), red: num(c.euribor_6m?.red, 'euribor_6m.red') },
    housing_loans: { amber: num(c.housing_loans?.amber, 'housing_loans.amber'), red: num(c.housing_loans?.red, 'housing_loans.red') },
    unemployment: {
      red_level: num(c.unemployment?.red_level, 'unemployment.red_level'),
      red_yoy_change: num(c.unemployment?.red_yoy_change, 'unemployment.red_yoy_change'),
      amber_yoy_change: num(c.unemployment?.amber_yoy_change, 'unemployment.amber_yoy_change'),
    },
    rule: { pause_if_red_count_gte: num(c.rule?.pause_if_red_count_gte ?? 2, 'rule.pause_if_red_count_gte') },
    spread: {
      amber: num(c.spread?.amber ?? 2.0, 'spread.amber'),
      red: num(c.spread?.red ?? 0.0, 'spread.red'),
      // 'market' = средната лихва по нови жилищни кредити (ECB MIR); или число (%)
      financing: c.spread?.financing === undefined || c.spread?.financing === 'market' ? 'market' : num(c.spread.financing, 'spread.financing'),
    },
    portfolio: Object.fromEntries([
      ['occupancy_amber', 90], ['occupancy_red', 80],
      ['dscr_amber', 1.5], ['dscr_red', 1.2],
      ['relet_rent_amber', 0], ['relet_rent_red', -5],
      ['vacancy_days_amber', 30], ['vacancy_days_red', 60],
      ['overdue_amber', 10], ['overdue_red', 25],
    ].map(([k, d]) => [k, num(c.portfolio?.[k] ?? d, `portfolio.${k}`)])),
    loans: (Array.isArray(c.loans) ? c.loans : []).map(l => ({
      name: String(l.name || 'Кредит'),
      principal_eur: optNum(l.principal_eur),
      current_rate: optNum(l.current_rate),
      index: l.index || null,
      margin: optNum(l.margin),
      floor: optNum(l.floor),
      cap: optNum(l.cap),
      reset_dates: Array.isArray(l.reset_dates) ? l.reset_dates.map(String) : [],
      term_years: optNum(l.term_years),
    })),
  };
}

function loadConfig(file = CONFIG_PATH) {
  return normalize(yaml.load(fs.readFileSync(file, 'utf8')));
}

module.exports = { loadConfig, normalize, CONFIG_PATH };
