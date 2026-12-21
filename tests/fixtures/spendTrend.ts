// Realistic spend_trend payload: 13 weeks where Platform falls from ~$690 to ~$285 a week and
// Pipelines from ~$240 to ~$30, with near-zero weekends and today (2026-12-21) still running.
const START = Date.UTC(2026, 8, 22);
const DAYS = 91;
const WEEKDAY_SHARE = 0.19;
const WEEKEND_SHARE = 0.025;

const lerp = (from: number, to: number, at: number) => from + (to - from) * at;
const cents = (value: number) => Math.round(value * 100) / 100;

function repo(
  name: string,
  total: [number, number],
  branch: [number, number],
  prs: [number, number]
) {
  const days = Array.from({ length: DAYS }, (_, index) => {
    const at = index / (DAYS - 1);
    const date = new Date(START + index * 86_400_000);
    const weekend = date.getUTCDay() === 0 || date.getUTCDay() === 6;
    const share = (weekend ? WEEKEND_SHARE : WEEKDAY_SHARE) * (index === DAYS - 1 ? 0.3 : 1);
    const dayTotal = cents(lerp(...total, at) * share);
    const blacksmith = cents(dayTotal * 0.86);
    return {
      date: date.toISOString().slice(0, 10),
      total: cents(blacksmith + cents(dayTotal - blacksmith)),
      blacksmith,
      github_hosted: cents(dayTotal - blacksmith),
      product_branch: cents(lerp(...branch, at) * share),
      product_prs: Math.round(lerp(...prs, at) * share),
      maintenance_prs: weekend ? 0 : 2,
    };
  });
  return { name, days };
}

export function spendTrendFixture() {
  return {
    generated_at: '2026-12-21T11:30:00Z',
    price_basis: 'list',
    start: '2026-09-22',
    end: '2026-12-21',
    partial_date: '2026-12-21',
    repos: [
      repo('ai-brain-platform', [690, 285], [290, 75], [191, 67]),
      repo('ai-brain-pipelines', [240, 30], [100, 12], [74, 36]),
    ],
  };
}
