// Produce a single Vercel WAF rule for review. Printing the payload never
// contacts Vercel, enables a rule or overwrites the project's other rules.
export function parameterRateLimit(action = 'log') {
  if (action !== 'log' && action !== 'deny') throw new Error('Expected log or deny');
  const filters = [
    ['/packages', 'q'], ['/packages', 'publisher'], ['/packages', 'command'], ['/pack', 'ids']
  ];
  return {
    name: 'WinGet Pulse parameter bursts',
    description: 'Limit repeated catalog filters and setup pack links on the production host.',
    active: true,
    conditionGroup: filters.map(([path, key]) => ({
      conditions: [
        { type: 'host', op: 'eq', value: 'winget.zktww.cn' },
        { type: 'method', op: 'eq', value: 'GET' },
        { type: 'path', op: 'eq', value: path },
        { type: 'query', op: 'ex', key }
      ]
    })),
    action: { mitigate: {
      action: 'rate_limit',
      rateLimit: { algo: 'fixed_window', keys: ['ip'], window: 60, limit: 60, action }
    } }
  };
}

if (import.meta.main) console.log(JSON.stringify(parameterRateLimit(process.argv[2])));
