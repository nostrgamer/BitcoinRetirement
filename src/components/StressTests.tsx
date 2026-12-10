import React from 'react';
import { PricePathId } from '../models/PricePath';
import { DEFAULT_ODDS } from '../hooks/useRetirementPlan';
import { oddsAreValid, OutcomeId, OUTCOMES, planConfidence, RETIREMENT_YEARS, RetirementPlan, testConfidence } from '../simulation/retirementPlan';

export const STRESS_TESTS: Record<PricePathId, { name: string; detail: string }> = {
  fasterGrowth: {
    name: 'Faster growth',
    detail: 'Bitcoin recovers quickly (half the gap every 8 months), then grows faster than the Power Law and pulls above it (an exponent of 6.2 instead of 5.69).'
  },
  normalRecovery: {
    name: 'Normal recovery',
    detail: 'Bitcoin recovers all the way to fair value (half the gap every 13 months) and stays there.'
  },
  slowRecovery: {
    name: 'Half-speed recovery',
    detail: 'The recovery takes twice as long and settles at 0.84× fair value, the historical median.'
  },
  repeatCrash: {
    name: 'A record crash every four years',
    detail: 'Bitcoin recovers to fair value, then falls back to the record low every fourth year.'
  },
  slowerGrowth: {
    name: 'Slower growth',
    detail: 'The same half-speed recovery, but Bitcoin grows more slowly than the Power Law from here on (an exponent of 4.65 instead of 5.69).'
  },
  neverRecovers: {
    name: 'No recovery',
    detail: 'Bitcoin keeps growing with the Power Law but stays at the record low (0.27× fair value) for good.'
  },
  lostYears: {
    name: 'Lost years',
    detail: 'Bitcoin falls further behind fair value for four years, down to −3σ (0.13×), about as far as it can without breaking the Power Law. Then it recovers at half speed to 0.84×.'
  }
};

/** At most one decimal, rounded down so 99.96 never reads as 100. */
const percent = (value: number): string => String(Math.floor(value * 10 + 1e-6) / 10);

interface StressTestsProps {
  plan: RetirementPlan;
  onSelect: (path: PricePathId) => void;
  odds: Record<OutcomeId, string>;
  onOddsChange: (odds: Record<OutcomeId, string>) => void;
}

const StressTests: React.FC<StressTestsProps> = ({ plan, onSelect, odds, onOddsChange }) => {
  const numericOdds = {} as Record<OutcomeId, number>;
  OUTCOMES.forEach(id => { numericOdds[id] = odds[id].trim() === '' ? NaN : Number(odds[id]); });
  const valid = oddsAreValid(numericOdds);
  const total = OUTCOMES.reduce((sum, id) => sum + (Number.isFinite(numericOdds[id]) ? numericOdds[id] : 0), 0);

  const oddsInput = (id: OutcomeId, name: string) => (
    <label className="stress-test-odds">
      Odds
      <input
        type="number"
        inputMode="decimal"
        min="0"
        max="100"
        step="1"
        aria-label={`Odds of ${name}, percent`}
        value={odds[id]}
        onChange={e => onOddsChange({ ...odds, [id]: e.target.value })}
      />
      %
    </label>
  );

  return (
    <section className="stress-tests" data-testid="stress-tests">
      <h3>Stress Tests</h3>
      <p>
        Pick a test to use for the verdict, chart and table. Whatever Bitcoin's price is today, each one starts your retirement
        at its lowest point against the Power Law since 2012 (0.27× fair value, December 2026). If you retire later, faster growth starts higher and slower growth starts lower.{' '}
        <a href="/stress-tests.html">Why these tests and odds?</a>
      </p>
      <fieldset>
        <legend>Stress test</legend>
        {plan.scenarios.map(scenario => {
          const { path, result, bitcoinNeeded } = scenario;
          const selected = path === plan.path;
          return (
            <div key={path} className={`stress-test${selected ? ' stress-test--selected' : ''}`} data-testid={`test-${path}`}>
              <label className="stress-test-choice">
                <input type="radio" name="stressTest" value={path} checked={selected} onChange={() => onSelect(path)} />
                <span className="stress-test-text">
                  <strong>{STRESS_TESTS[path].name}</strong>
                  <span>{STRESS_TESTS[path].detail}</span>
                  <span className="stress-test-figures">
                    <span className={result.passes ? 'scenario-result--pass' : 'scenario-result--fail'}>
                      {result.passes
                        ? `✅ Funds all ${RETIREMENT_YEARS} years`
                        : `⚠️ Lasts ${result.fullyFundedYears} of ${RETIREMENT_YEARS} years`}
                    </span>
                    {bitcoinNeeded !== null && <> · needs {(Math.ceil(bitcoinNeeded * 100) / 100).toFixed(2)} BTC (assuming $0 cash)</>}
                  </span>
                </span>
              </label>
              <div className="stress-test-side">
                {valid && (
                  <span className="stress-test-confidence">
                    <strong>{percent(testConfidence(scenario, plan.scenarios, numericOdds))}%</strong> confidence
                  </span>
                )}
                {oddsInput(path, STRESS_TESTS[path].name)}
              </div>
            </div>
          );
        })}
      </fieldset>
      <div className="stress-test stress-test--broken" data-testid="test-broken">
        <span className="stress-test-text">
          <strong>Bitcoin breaks</strong>
          <span>
            The Power Law fails. One sign would be Bitcoin spending a full year below the −3σ line (about one-eighth of fair value).
          </span>
          <span className="stress-test-figures">Not tested: no amount of Bitcoin covers this for certain.</span>
        </span>
        <div className="stress-test-side">{oddsInput('broken', 'Bitcoin breaks')}</div>
      </div>
      <div className="stress-test-summary" aria-live="polite" data-testid="odds-summary">
        {valid ? (
          <p>Confidence your plan lasts {RETIREMENT_YEARS} years: <strong>{percent(planConfidence(plan.scenarios, numericOdds))}%</strong>. That adds up the odds of the tests it passes, counting your cash.</p>
        ) : (
          <p className="scenario-result--fail">
            Odds must be zero or more and add up to 100%. They now add up to {Math.round(total * 100) / 100}%.
          </p>
        )}
        <p className="stress-test-note">The confidence beside each test assumes $0 cash: it's the odds of that test plus every test that needs less Bitcoin. The odds draw on Bitcoin's price history, the Power Law and long slumps in other markets. You can set your own.</p>
        <button type="button" className="stress-test-reset" onClick={() => onOddsChange(DEFAULT_ODDS)}>Reset odds</button>
      </div>
    </section>
  );
};

export default StressTests;
