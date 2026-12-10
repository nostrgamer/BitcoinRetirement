import fs from 'fs';
import path from 'path';
import { BitcoinPowerLaw } from '../models/PowerLaw';
import {
  DEFAULT_PATH,
  MEDIAN_RATIO,
  PRICE_PATHS,
  PricePathId,
  RECORD_LOW_RATIO,
  retirementStartDate,
  retirementValuationPrice,
  retirementYearStart,
  withdrawalBasisLabel,
  withdrawalRatio
} from '../models/PricePath';
import { DEFAULT_ODDS } from '../hooks/useRetirementPlan';
import { bitcoinNeededToPass, buildRetirementPlan, firstPassingYear, hasPlanAssets, oddsAreValid, OutcomeId, planConfidence, projectSavings, ScenarioResult, simulateRetirement, testConfidence } from './retirementPlan';

const fv = (date: Date) => BitcoinPowerLaw.calculateFairValue(date);

const jan = (year: number) => new Date(year, 0, 1);
const ratios = (path: PricePathId, years = 30, startYear = 2027) =>
  Array.from({ length: years }, (_, offset) => withdrawalRatio(jan(startYear + offset), offset, path));

describe('stress test price paths', () => {
  it('default is the half-speed recovery', () => {
    expect(DEFAULT_PATH).toBe('slowRecovery');
  });

  it.each(PRICE_PATHS)('%s opens at the record low', path => {
    expect(withdrawalRatio(jan(2026), 0, path)).toBeCloseTo(RECORD_LOW_RATIO, 10);
  });

  it('recoveries close half the log gap per half-life, up to their target', () => {
    expect(withdrawalRatio(jan(2027), 13 / 12, 'normalRecovery')).toBeCloseTo(Math.sqrt(RECORD_LOW_RATIO), 10);
    expect(withdrawalRatio(jan(2027), 26 / 12, 'slowRecovery')).toBeCloseTo(Math.sqrt(RECORD_LOW_RATIO * MEDIAN_RATIO), 10);
    expect(ratios('normalRecovery', 50)[49]).toBeCloseTo(1, 4);
    expect(ratios('slowRecovery', 50)[49]).toBeCloseTo(0.84, 4);
  });

  it('only faster growth goes above fair value, and it does within four years', () => {
    expect(Math.max(...ratios('fasterGrowth', 5))).toBeGreaterThan(1);
    PRICE_PATHS.filter(path => path !== 'fasterGrowth').forEach(path =>
      ratios(path).forEach(ratio => expect(ratio).toBeLessThanOrEqual(1)));
  });

  it('repeat crash cycles every fourth year; no recovery never moves', () => {
    expect(ratios('repeatCrash', 9)).toEqual([0.27, 0.5, 0.75, 1, 0.27, 0.5, 0.75, 1, 0.27]);
    expect(new Set(ratios('neverRecovers'))).toEqual(new Set([0.27]));
  });

  it('lost years slides to -3 sigma over four years, then recovers half the gap to 0.84 every 26 months', () => {
    const path = ratios('lostYears', 50);
    const low = 10 ** -0.9;
    expect(path[2]).toBeCloseTo(Math.sqrt(0.27 * low), 10);
    expect(path[4]).toBeCloseTo(low, 10);
    expect(Math.min(...path)).toBe(path[4]);
    expect(withdrawalRatio(jan(2027), 4 + 26 / 12, 'lostYears')).toBeCloseTo(Math.sqrt(low * MEDIAN_RATIO), 10);
    expect(path[49]).toBeCloseTo(0.84, 4);
  });

  it.each([['slowerGrowth', 4.65], ['fasterGrowth', 6.2]] as [PricePathId, number][])('%s: once recovered, price follows its own exponent', (path, exponent) => {
    const price = (year: number) => fv(jan(year)) * withdrawalRatio(jan(year), year - 2027, path);
    const days = (year: number) => BitcoinPowerLaw.getDaysSinceGenesis(jan(year));
    expect(price(2075) / price(2060) / Math.pow(days(2075) / days(2060), exponent)).toBeCloseTo(1, 3);
  });

  it('labels a year by its ratio', () => {
    expect(withdrawalBasisLabel(0.2749)).toBe('0.27× fair value');
  });
});

describe('reference fixtures ($100k in year one, rising 3% a year for 30 years, from 1 Jan 2027, BTC only)', () => {
  it.each([
    ['fasterGrowth', 4.70], ['normalRecovery', 5.37], ['slowRecovery', 6.57], ['repeatCrash', 6.82], ['slowerGrowth', 7.76], ['neverRecovers', 11.11], ['lostYears', 12.36]
  ] as [PricePathId, number][])('%s', (path, expected) => {
    const needed = bitcoinNeededToPass({ cash: 0, annualWithdrawal: 100000, startDate: jan(2027), path }) as number;
    expect(Math.abs(needed - expected)).toBeLessThan(0.02);
    const closedForm = ratios(path).reduce((sum, ratio, o) => sum + 100000 * 1.03 ** o / (fv(jan(2027 + o)) * ratio), 0);
    expect(needed).toBeCloseTo(closedForm, 4);
  });

  it('PRICE_PATHS is ordered mildest first', () => {
    const needs = PRICE_PATHS.map(path => bitcoinNeededToPass({ cash: 0, annualWithdrawal: 60000, startDate: jan(2027), path }) as number);
    expect(needs).toEqual([...needs].sort((a, b) => a - b));
  });
});

describe('simulateRetirement: fully funded year count', () => {
  const run = (bitcoin: number, cash: number, path: PricePathId = DEFAULT_PATH) =>
    simulateRetirement({ bitcoin, cash, annualWithdrawal: 60000, startDate: new Date(2027, 0, 1), path });

  it('BTC only: counts years until the first shortfall', () => {
    const result = run(1, 0);
    expect(result.passes).toBe(false);
    expect(result.fullyFundedYears).toBe(result.rows.length - 1);
    expect(result.rows[result.rows.length - 1].withdrawalShortfall).toBeGreaterThan(0);
  });

  it('cash only: lasts until the rising withdrawals use it up', () => {
    const result = run(0, 60000 + 61800 + 63654);
    expect(result.fullyFundedYears).toBe(3);
    expect(result.rows).toHaveLength(3); // depleted exactly at the end of year 3
  });

  it('cash running out mid-withdrawal is topped up from BTC', () => {
    const result = run(1, 90000);
    expect(result.rows[1].cashUsed).toBeCloseTo(30000, 6);
    expect(result.rows[1].bitcoinSold).toBeGreaterThan(0);
    expect(result.rows[1].withdrawalShortfall).toBe(0);
  });

  it('a first-year shortfall counts zero funded years', () => {
    const result = run(0.01, 0);
    expect(result.fullyFundedYears).toBe(0);
    expect(result.rows).toHaveLength(1);
  });

  it('enough assets pass all 30 years', () => {
    const result = run(4, 0);
    expect(result.passes).toBe(true);
    expect(result.fullyFundedYears).toBe(30);
    expect(result.rows).toHaveLength(30);
  });

  it.each([
    [0.5, 0], [1, 100000], [2, 0], [0, 500000], [2.5, 50000], [5, 0]
  ])('no recovery never outlasts half-speed recovery (%f BTC, $%i cash)', (bitcoin, cash) => {
    expect(run(bitcoin, cash, 'neverRecovers').fullyFundedYears).toBeLessThanOrEqual(run(bitcoin, cash).fullyFundedYears);
  });

  it('returns a failing result for a zero withdrawal', () => {
    expect(simulateRetirement({ bitcoin: 1, cash: 0, annualWithdrawal: 0, startDate: new Date(2027, 0, 1), path: DEFAULT_PATH }).passes).toBe(false);
  });
});

describe('savings projection date convention', () => {
  const now = new Date(2026, 9, 24); // 24 Oct 2026

  it('retirement starts on the first of next month, plus N years', () => {
    expect(retirementStartDate(now, 0)).toEqual(new Date(2026, 10, 1));
    expect(retirementStartDate(now, 10)).toEqual(new Date(2036, 10, 1));
    expect(retirementStartDate(new Date(2026, 11, 15), 0)).toEqual(new Date(2027, 0, 1)); // December rolls over
    expect(retirementYearStart(new Date(2026, 10, 1), 49)).toEqual(new Date(2075, 10, 1));
  });

  it('buys monthly from next month until the month before retirement: 12 purchases per year', () => {
    const start = retirementStartDate(now, 10);
    const months = projectSavings(1000, now, start);
    expect(months).toHaveLength(120);
    expect(months[0].date).toBe('2026-11-01');
    expect(months[months.length - 1].date).toBe('2036-10-01');
    expect(months.every(m => m.timestamp < start.getTime())).toBe(true);
  });

  it('prices every purchase at that month’s fair value', () => {
    const months = projectSavings(1000, now, retirementStartDate(now, 2));
    months.forEach(m => expect(m.price).toBeCloseTo(BitcoinPowerLaw.calculateFairValue(new Date(m.timestamp)), 6));
  });

  it('projected BTC equals the sum of the purchases', () => {
    const plan = buildRetirementPlan({
      bitcoinAmount: 0.5, cashAmount: 0, annualWithdrawal: 60000,
      yearsUntilRetirement: 10, monthlySavingsEnabled: true, monthlySavingsAmount: 1000
    }, now, 90000);
    const sum = plan.savings.reduce((total, m) => total + m.bitcoinPurchased, 0);
    expect(plan.projectedBitcoin).toBeCloseTo(sum, 12);
    expect(plan.bitcoinAtRetirement).toBeCloseTo(0.5 + sum, 12);
    expect(plan.retirementStart).toEqual(new Date(2036, 10, 1));
    expect(plan.result.rows[0].periodLabel).toBe('Nov 2036 – Oct 2037');
    expect(plan.accumulationRows).toHaveLength(10);
    expect(plan.accumulationRows[9].periodLabel).toBe('Nov 2035 – Oct 2036');
  });

  it('retiring now means no purchases', () => {
    expect(projectSavings(1000, now, retirementStartDate(now, 0))).toHaveLength(0);
  });
});

describe('valuation price contexts', () => {
  it('uses the live price when retiring now', () => {
    expect(retirementValuationPrice(new Date(2026, 10, 1), true, 83500)).toBe(83500);
  });

  it('uses fair value on the retirement start date otherwise', () => {
    expect(retirementValuationPrice(new Date(2036, 10, 1), false, 83500)).toBeCloseTo(fv(new Date(2036, 10, 1)), 6);
  });

  it('withdrawals use the selected test, not the live price', () => {
    const plan = buildRetirementPlan({
      bitcoinAmount: 3, cashAmount: 0, annualWithdrawal: 60000,
      yearsUntilRetirement: 0, monthlySavingsEnabled: false, monthlySavingsAmount: 0
    }, new Date(2026, 9, 24), 83500);
    expect(plan.result.rows[0].bitcoinPrice).toBeCloseTo(fv(new Date(2026, 10, 1)) * RECORD_LOW_RATIO, 6);
    expect(plan.valuationPrice).toBe(83500);
  });
});

describe('verdict does not depend on the market price at retirement', () => {
  const inputs = {
    bitcoinAmount: 2.95, cashAmount: 50000, annualWithdrawal: 60000,
    yearsUntilRetirement: 0, monthlySavingsEnabled: false, monthlySavingsAmount: 0
  };
  const now = new Date(2026, 9, 24);
  const fairToday = BitcoinPowerLaw.calculateFairValue(now);

  it.each([
    ['at the lower band', 0.5],
    ['at fair value', 1],
    ['at a cycle top (2x)', 2],
    ['in a 2013-style bubble (11x)', 11]
  ])('same withdrawals and verdict when the live price is %s', (_label, ratio) => {
    const baseline = buildRetirementPlan(inputs, now, fairToday * 0.5);
    const plan = buildRetirementPlan(inputs, now, fairToday * ratio);
    expect(plan.result).toEqual(baseline.result);
    expect(plan.scenarios).toEqual(baseline.scenarios);
  });
});

describe('plan assets', () => {
  it('cash-only portfolios get a verdict', () => {
    const inputs = {
      bitcoinAmount: 0, cashAmount: 4000000, annualWithdrawal: 60000,
      yearsUntilRetirement: 0, monthlySavingsEnabled: false, monthlySavingsAmount: 0
    };
    expect(hasPlanAssets(inputs)).toBe(true);
    expect(buildRetirementPlan(inputs, new Date(2026, 9, 24), 83500).result.passes).toBe(true);
  });
});

describe('historical what-if', () => {
  it('returns the earliest passing year, and every earlier year fails', () => {
    const passes = (startYear: number) =>
      simulateRetirement({ bitcoin: 10, cash: 0, annualWithdrawal: 60000, startDate: new Date(startYear, 0, 1), path: DEFAULT_PATH }).passes;
    const year = firstPassingYear(10, 0, 60000, 2012, 2026);
    expect(year).not.toBeNull();
    for (let earlier = 2012; earlier < (year as number); earlier++) expect(passes(earlier)).toBe(false);
    expect(passes(year as number)).toBe(true);
  });

  it('returns null when no year passes', () => {
    expect(firstPassingYear(0.01, 0, 60000, 2012, 2026)).toBeNull();
  });
});

describe('bitcoinNeededToPass', () => {
  const startDate = jan(2027);

  it('cash alone can be enough, and a zero withdrawal has no answer', () => {
    expect(bitcoinNeededToPass({ cash: 5000000, annualWithdrawal: 60000, startDate, path: 'repeatCrash' })).toBe(0);
    expect(bitcoinNeededToPass({ cash: 0, annualWithdrawal: 0, startDate, path: 'repeatCrash' })).toBeNull();
  });

  it.each(PRICE_PATHS)('%s: holding the amount shown passes, and slightly less fails', path => {
    const needed = bitcoinNeededToPass({ cash: 100000, annualWithdrawal: 60000, startDate, path }) as number;
    const run = (bitcoin: number) => simulateRetirement({ bitcoin, cash: 100000, annualWithdrawal: 60000, startDate, path }).passes;
    expect(run(needed)).toBe(true);
    expect(run(needed * 0.99)).toBe(false);
  });
});

describe('choosing a test', () => {
  const inputs = {
    bitcoinAmount: 3.6, cashAmount: 0, annualWithdrawal: 60000,
    yearsUntilRetirement: 0, monthlySavingsEnabled: false, monthlySavingsAmount: 0
  };

  it.each(PRICE_PATHS)('%s drives the verdict but not the other results', path => {
    const now = new Date(2026, 11, 10);
    const plan = buildRetirementPlan(inputs, now, 50000, path);
    expect(plan.path).toBe(path);
    expect(plan.result).toEqual(plan.scenarios.find(s => s.path === path)?.result);
    expect(plan.scenarios).toEqual(buildRetirementPlan(inputs, now, 50000).scenarios);
  });

  it('the BTC needed assumes no cash, whatever the plan holds', () => {
    const needs = (cashAmount: number) =>
      buildRetirementPlan({ ...inputs, cashAmount }, new Date(2026, 11, 10), 50000).scenarios.map(s => s.bitcoinNeeded);
    expect(needs(200000)).toEqual(needs(0));
  });

  it('the historical what-if uses the chosen test', () => {
    const mild = firstPassingYear(1, 0, 60000, 2012, 2070, 'fasterGrowth') as number;
    expect(firstPassingYear(1, 0, 60000, 2012, 2070, 'neverRecovers')).toBeGreaterThan(mild);
  });
});

describe('spending', () => {
  it('starts at the amount entered and rises 3% a year', () => {
    const rows = simulateRetirement({ bitcoin: 20, cash: 0, annualWithdrawal: 100000, startDate: jan(2027), path: DEFAULT_PATH }).rows;
    expect(rows[0].annualWithdrawal).toBe(100000);
    expect(rows[1].annualWithdrawal).toBeCloseTo(103000, 6);
    expect(rows[29].annualWithdrawal).toBeCloseTo(100000 * 1.03 ** 29, 4);
  });
});

describe('README', () => {
  it('every BTC figure in the stress test table passes, and 0.01 less fails', () => {
    const readme = fs.readFileSync(path.join(__dirname, '..', '..', 'README.md'), 'utf8');
    const figures = Array.from(readme.matchAll(/^\|.*\| \d+% \| \d+% \| (\d+\.\d\d) \|$/gm)).map(m => Number(m[1]));
    expect(figures).toHaveLength(PRICE_PATHS.length);
    PRICE_PATHS.forEach((id, i) => {
      const passes = (bitcoin: number) => simulateRetirement({ bitcoin, cash: 0, annualWithdrawal: 100000, startDate: jan(2027), path: id }).passes;
      expect(passes(figures[i])).toBe(true);
      expect(passes(figures[i] - 0.01)).toBe(false);
    });
  });
});

describe('reasoning page', () => {
  it("shows the app's odds, confidence and BTC figures", () => {
    const page = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'stress-tests.html'), 'utf8');
    const readme = fs.readFileSync(path.join(__dirname, '..', '..', 'README.md'), 'utf8');
    const pageRows = Array.from(page.matchAll(/<td class="n">(\d+)%<\/td><td class="n">(\d+)%<\/td><td class="n">(\d+\.\d\d)<\/td>/g)).map(m => m.slice(1));
    const readmeRows = Array.from(readme.matchAll(/^\|.*\| (\d+)% \| (\d+)% \| (\d+\.\d\d) \|$/gm)).map(m => m.slice(1));
    expect(pageRows).toHaveLength(PRICE_PATHS.length);
    expect(pageRows).toEqual(readmeRows);
    expect(pageRows.map(r => r[0])).toEqual(PRICE_PATHS.map(id => DEFAULT_ODDS[id]));
  });
});

describe('odds and confidence', () => {
  const odds = Object.fromEntries(Object.entries(DEFAULT_ODDS).map(([k, v]) => [k, Number(v)])) as Record<OutcomeId, number>;
  const inputs = { bitcoinAmount: 0, cashAmount: 0, annualWithdrawal: 100000, yearsUntilRetirement: 0, monthlySavingsEnabled: false, monthlySavingsAmount: 0 };
  const planWith = (bitcoinAmount: number, yearsUntilRetirement = 0) =>
    buildRetirementPlan({ ...inputs, bitcoinAmount, yearsUntilRetirement }, new Date(2026, 11, 10), 50000).scenarios;

  it('the starting odds are valid, and a plan passing every test tops out at 95%', () => {
    expect(oddsAreValid(odds)).toBe(true);
    expect(planConfidence(planWith(100), odds)).toBe(95);
    expect(planConfidence(planWith(0.1), odds)).toBe(0);
  });

  it('each test adds its odds to those of every easier test', () => {
    const scenarios = planWith(1);
    expect(scenarios.map(s => testConfidence(s, scenarios, odds))).toEqual([8, 48, 73, 78, 90, 93, 95]);
  });

  it.each([0, 10, 30])('holding exactly what a test needs gives the confidence shown (retiring in %i years)', years => {
    const scenarios = planWith(1, years);
    scenarios.forEach(s => expect(planConfidence(planWith(s.bitcoinNeeded as number, years), odds)).toBe(testConfidence(s, scenarios, odds)));
  });

  it('counts cash in the plan figure but not in the test figure', () => {
    const { scenarios } = buildRetirementPlan({ ...inputs, bitcoinAmount: 0, cashAmount: 10000000 }, new Date(2026, 11, 10), 50000);
    expect(planConfidence(scenarios, odds)).toBe(95);
    expect(testConfidence(scenarios[0], scenarios, odds)).toBe(8);
  });

  it('refuses odds that are blank, negative or do not total 100', () => {
    expect(oddsAreValid({ ...odds, slowRecovery: NaN })).toBe(false);
    expect(oddsAreValid({ ...odds, broken: 6 })).toBe(false);
    expect(oddsAreValid({ ...odds, slowRecovery: -25, normalRecovery: 90 })).toBe(false);
  });
});
