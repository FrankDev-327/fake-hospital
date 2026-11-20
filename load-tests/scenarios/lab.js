import { group } from 'k6';
import { chance, get, ok, pick, post } from '../lib/api.js';
import { criticalResults } from '../lib/metrics.js';

/** Normal range per test (same values as the lab catalog); 2% of potassium is critical. */
const NORMAL = {
  '718-7': [120, 160],
  '6690-2': [4, 10],
  '777-3': [150, 400],
  '2951-2': [135, 145],
  '2823-3': [3.5, 5.1],
};

/**
 * The lab: take an ordered sample in (collect), enter results for a collected one. Two techs
 * may grab the same order: the loser gets 409, which is fine. Critical values go through the
 * whole escalation path (event -> documents -> alert -> email), checked on the dashboard.
 */
export function lab(data) {
  const tech = pick(data.labTechs);

  group('collect', () => {
    const list = get(tech, '/clinical/lab/worklist?status=ordered', 'lab_worklist');
    if (!ok(list, 'worklist', [200])) return;
    const items = list.json('items') || [];
    if (!items.length) return;
    ok(post(tech, `/clinical/lab/orders/${pick(items).id}/collect`, {}, 'lab_collect', { expected: [200, 201, 409] }), 'collect', [200, 201, 409]);
  });

  group('results', () => {
    const list = get(tech, '/clinical/lab/worklist?status=collected', 'lab_worklist');
    if (!ok(list, 'worklist', [200])) return;
    const items = list.json('items') || [];
    if (!items.length) return;
    const order = pick(items);
    const results = order.tests.map((testCode) => {
      if (testCode === '2823-3' && chance(0.02)) {
        criticalResults.add(1);
        return { testCode, value: 6.9 };
      }
      const [lo, hi] = NORMAL[testCode] || [1, 10];
      return { testCode, value: Number((lo + Math.random() * (hi - lo)).toFixed(1)) };
    });
    ok(post(tech, `/clinical/lab/orders/${order.id}/results`, { results }, 'lab_results', { expected: [200, 201, 409] }), 'results', [200, 201, 409]);
  });
}
