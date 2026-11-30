import { describe, expect, it } from 'vitest';
import {
  observe,
  runAllHoistingDemos,
  runFunctionDeclarationDemo,
  runFunctionExpressionDemo,
  runTemporalDeadZoneDemo,
  runVarDemo,
  type HoistingDemo,
  type Outcome,
} from './hoisting-demos';

const outcomes = (demo: HoistingDemo): Outcome[] => demo.steps.map((s) => s.outcome);
const value = (v: string): Outcome => ({ kind: 'value', value: v });
const error = (errorName: string) => ({ kind: 'error', errorName, message: expect.any(String) });

describe('observe', () => {
  it('records a returned value', () => {
    expect(observe(() => 42)).toEqual(value('42'));
    expect(observe(() => undefined)).toEqual(value('undefined'));
    expect(observe(() => 'x')).toEqual(value('"x"'));
  });

  it('records a thrown error instead of throwing', () => {
    expect(
      observe(() => {
        throw new RangeError('boom');
      }),
    ).toEqual({ kind: 'error', errorName: 'RangeError', message: 'boom' });
  });
});

describe('A. function declaration hoisting', () => {
  it('is callable before its textual declaration', () => {
    expect(outcomes(runFunctionDeclarationDemo(250))).toEqual([
      value('"250 ms"'),
      value('"function"'),
    ]);
  });

  it('uses the argument, not a constant baked into the demo', () => {
    expect(outcomes(runFunctionDeclarationDemo(42))[0]).toEqual(value('"42 ms"'));
  });
});

describe('B. var hoisting', () => {
  const [before, after, outsideBlock] = outcomes(runVarDemo('HEALTHY'));

  it('is undefined (not an error) before the assignment runs', () => {
    expect(before).toEqual(value('undefined'));
  });

  it('holds the assigned value once the declaration line has run', () => {
    expect(after).toEqual(value('"HEALTHY"'));
  });

  it('ignores block scope: a var declared in a block is visible after it', () => {
    expect(outsideBlock).toEqual(value('"healthy-region"'));
  });
});

describe('C. let/const temporal dead zone', () => {
  const [constEarly, letEarly, constLater, letLater, shadowed, outer] = outcomes(
    runTemporalDeadZoneDemo(2000, 3),
  );

  it('throws a ReferenceError when a const is read before initialisation', () => {
    expect(constEarly).toEqual(error('ReferenceError'));
  });

  it('throws a ReferenceError when a let is read before initialisation', () => {
    expect(letEarly).toEqual(error('ReferenceError'));
  });

  it('reads normally after the declaration line has run', () => {
    expect(constLater).toEqual(value('2000'));
    expect(letLater).toEqual(value('3'));
  });

  it('proves the binding is hoisted: an inner const shadows the outer one even in its TDZ', () => {
    // If let/const were not hoisted at all, this read would return 'outer'.
    expect(shadowed).toEqual(error('ReferenceError'));
    expect(outer).toEqual(value('"outer"'));
  });

  it('differs from var, which gives undefined instead of an error', () => {
    expect(outcomes(runVarDemo('DOWN'))[0]).toEqual(value('undefined'));
    expect(constEarly).not.toEqual(value('undefined'));
  });
});

describe('D. function expressions and arrow functions', () => {
  const [
    arrowEarly,
    letExprEarly,
    varValueEarly,
    varCallEarly,
    arrowLater,
    letExprLater,
    varLater,
  ] = outcomes(runFunctionExpressionDemo('DOWN'));

  it('a const arrow function is not callable before initialisation (ReferenceError)', () => {
    expect(arrowEarly).toEqual(error('ReferenceError'));
  });

  it('a let function expression is not callable before initialisation (ReferenceError)', () => {
    expect(letExprEarly).toEqual(error('ReferenceError'));
  });

  it('a var function expression is undefined early, so calling it is a TypeError', () => {
    expect(varValueEarly).toEqual(value('undefined'));
    expect(varCallEarly).toEqual(error('TypeError'));
  });

  it('all of them work once their line has run', () => {
    expect(arrowLater).toEqual(value('"[DOWN]"'));
    expect(letExprLater).toEqual(value('"Monitor is DOWN"'));
    expect(varLater).toEqual(value('"down"'));
  });
});

describe('runAllHoistingDemos', () => {
  it('runs the four demos in order, each with an explanation and source', () => {
    const demos = runAllHoistingDemos();
    expect(demos.map((d) => d.id)).toEqual([
      'function-declaration',
      'var',
      'let-const-tdz',
      'function-expressions',
    ]);
    for (const demo of demos) {
      expect(demo.steps.length).toBeGreaterThan(0);
      expect(demo.explanation.length).toBeGreaterThan(40);
      expect(demo.source.length).toBeGreaterThan(0);
    }
  });

  it('never teaches that code is moved to the top of the file', () => {
    const text = runAllHoistingDemos()
      .map((d) => d.explanation)
      .join(' ');
    expect(text).not.toMatch(/moved? to the top/i);
  });
});
