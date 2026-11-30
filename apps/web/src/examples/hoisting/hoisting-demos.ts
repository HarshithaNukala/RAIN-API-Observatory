/**
 * Kalvium concept #11 — JavaScript Hoisting (frontend).
 *
 * Executable demonstrations, not descriptions: every demo below runs real code and records what
 * the JavaScript engine actually did (a value, or the error it threw). The lesson page renders
 * these results live in the browser, and `hoisting-demos.test.ts` asserts them.
 *
 * What "hoisting" really means: JavaScript does NOT move source text to the top of the file.
 * Before a scope's code runs, the engine creates a binding for every declaration in that scope.
 * What differs is how each kind of binding is INITIALISED at that moment:
 *
 * | Declaration            | Binding created at scope entry | Initialised to               |
 * | ---------------------- | ------------------------------ | ---------------------------- |
 * | `function f() {}`      | yes                            | the function object itself   |
 * | `var x`                | yes (function scope)           | `undefined`                  |
 * | `let x` / `const x`    | yes (block scope)              | nothing: in the TDZ until    |
 * |                        |                                | the declaration line runs    |
 *
 * The Temporal Dead Zone (TDZ) is the time between entering the scope and executing the
 * `let`/`const` line. Reading the binding during that time throws a `ReferenceError`.
 *
 * Implementation notes:
 * - Early reads go through small closures (`() => value`). Reading a `let`/`const` binding
 *   directly before its line is a compile error in TypeScript, and the closure shows the point
 *   precisely: whether the read works depends on WHEN it runs, not where it is written.
 * - Every value comes from a parameter, so a production minifier can't fold a literal into the
 *   closure and hide the behaviour this module exists to show.
 * - This module is isolated: no RAIN feature imports it.
 */

/** What actually happened when a step ran. */
export type Outcome =
  { kind: 'value'; value: string } | { kind: 'error'; errorName: string; message: string };

export interface DemoStep {
  /** What the step does, in plain words. */
  label: string;
  outcome: Outcome;
}

export interface HoistingDemo {
  id: 'function-declaration' | 'var' | 'let-const-tdz' | 'function-expressions';
  title: string;
  /** Simplified source shown on the lesson page; it mirrors the code in the demo function. */
  source: string;
  steps: DemoStep[];
  explanation: string;
}

/** Runs `read` and records its result or the error it threw, so a demo never crashes. */
export function observe(read: () => unknown): Outcome {
  try {
    return { kind: 'value', value: describeValue(read()) };
  } catch (err) {
    if (err instanceof Error) return { kind: 'error', errorName: err.name, message: err.message };
    return { kind: 'error', errorName: 'Unknown', message: String(err) };
  }
}

function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'function') return `[function ${value.name || 'anonymous'}]`;
  return String(value);
}

/* ------------------------------------------------------------------------------------------ */
/* A. Function declarations                                                                    */
/* ------------------------------------------------------------------------------------------ */

/**
 * `formatLatencyLabel` is called on the first line, before its declaration further down. That
 * works because a function declaration's binding is created AND initialised with the function
 * object when the enclosing scope is entered.
 */
export function runFunctionDeclarationDemo(latencyMs: number): HoistingDemo {
  // Called before the declaration below: already initialised, so this succeeds.
  const calledEarly = observe(() => formatLatencyLabel(latencyMs));
  const typeBeforeDeclaration = observe(() => typeof formatLatencyLabel);

  function formatLatencyLabel(ms: number): string {
    return `${ms} ms`;
  }

  return {
    id: 'function-declaration',
    title: 'Function declarations',
    source: [
      `formatLatencyLabel(${latencyMs}); // called before the declaration`,
      '',
      'function formatLatencyLabel(ms) {',
      '  return `${ms} ms`;',
      '}',
    ].join('\n'),
    steps: [
      { label: 'Call formatLatencyLabel() above its declaration', outcome: calledEarly },
      { label: 'typeof formatLatencyLabel at that point', outcome: typeBeforeDeclaration },
    ],
    explanation:
      'When the scope is entered, a function declaration is bound to the complete function ' +
      'object, so it can be called from anywhere in that scope, even above where it is written.',
  };
}

/* ------------------------------------------------------------------------------------------ */
/* B. var                                                                                      */
/* ------------------------------------------------------------------------------------------ */

/**
 * The `var monitorStatus` binding exists from the start of the function and holds `undefined`.
 * Only the ASSIGNMENT happens on the declaration line. `var` also ignores block scope.
 */
export function runVarDemo(status: string): HoistingDemo {
  const readStatus = () => monitorStatus;
  // The declaration was handled at function entry; the assignment hasn't run yet.
  const beforeAssignment = observe(readStatus);

  // Deliberate: demonstrating legacy `var` semantics. RAIN feature code uses let/const only.
  // eslint-disable-next-line no-var
  var monitorStatus = status;
  const afterAssignment = observe(readStatus);

  // `var` is function-scoped: declared inside a block, still visible after the block.
  const readRegion = () => region;
  {
    // eslint-disable-next-line no-var
    var region = `${status.toLowerCase()}-region`;
  }
  const outsideBlock = observe(readRegion);

  return {
    id: 'var',
    title: 'var: declared at entry, assigned later',
    source: [
      'console.log(monitorStatus); // undefined, not an error',
      `var monitorStatus = '${status}';`,
      `console.log(monitorStatus); // '${status}'`,
      '',
      `{ var region = '${status.toLowerCase()}-region'; }`,
      'console.log(region); // visible outside the block',
    ].join('\n'),
    steps: [
      { label: 'Read monitorStatus before the var line runs', outcome: beforeAssignment },
      { label: 'Read monitorStatus after the var line runs', outcome: afterAssignment },
      { label: 'Read a var declared inside a block, from outside it', outcome: outsideBlock },
    ],
    explanation:
      'The declaration is processed when the function starts, initialising the binding to ' +
      'undefined. The value is only assigned when execution reaches the line. Reading early ' +
      'therefore gives undefined instead of an error, which hides bugs.',
  };
}

/* ------------------------------------------------------------------------------------------ */
/* C. let and const: the Temporal Dead Zone                                                    */
/* ------------------------------------------------------------------------------------------ */

/**
 * `let` and `const` bindings are created at block entry too, but stay uninitialised (the TDZ)
 * until their declaration executes. The shadowing step proves the binding really exists early:
 * the read hits the inner, still-uninitialised binding instead of falling back to the outer one.
 */
export function runTemporalDeadZoneDemo(thresholdMs: number, retries: number): HoistingDemo {
  const readThreshold = () => latencyThresholdMs;
  const readRetries = () => retryCount;

  const constBeforeInit = observe(readThreshold);
  const letBeforeInit = observe(readRetries);

  const latencyThresholdMs = thresholdMs;
  // `let` is deliberately reassignable here, to contrast it with `const`.
  // eslint-disable-next-line prefer-const
  let retryCount = retries;

  const constAfterInit = observe(readThreshold);
  const letAfterInit = observe(readRetries);

  // Shadowing: the inner `environment` is hoisted to the top of its block, so the early read
  // finds that binding in the TDZ. It does NOT fall back to the outer variable.
  const environment = 'outer';
  let shadowedRead: Outcome;
  {
    const readEnvironment = () => environment;
    shadowedRead = observe(readEnvironment);
    const environment = `inner-${thresholdMs}`;
    void environment;
  }
  const outerStillVisible = observe(() => environment);

  return {
    id: 'let-const-tdz',
    title: 'let and const: the Temporal Dead Zone',
    source: [
      'console.log(latencyThresholdMs); // ReferenceError: in the TDZ',
      `const latencyThresholdMs = ${thresholdMs};`,
      `console.log(latencyThresholdMs); // ${thresholdMs}`,
      '',
      "const environment = 'outer';",
      '{',
      "  console.log(environment); // ReferenceError, not 'outer'",
      "  const environment = 'inner';",
      '}',
    ].join('\n'),
    steps: [
      { label: 'Read a const before its line runs', outcome: constBeforeInit },
      { label: 'Read a let before its line runs', outcome: letBeforeInit },
      { label: 'Read the const after initialisation', outcome: constAfterInit },
      { label: 'Read the let after initialisation', outcome: letAfterInit },
      {
        label: 'Inside a block, read a name before its inner const shadows the outer one',
        outcome: shadowedRead,
      },
      { label: 'Read the outer const after the block', outcome: outerStillVisible },
    ],
    explanation:
      'let and const are hoisted (the binding exists from the start of the block) but not ' +
      'initialised. Until the declaration runs, the binding is in the Temporal Dead Zone and ' +
      'any access throws a ReferenceError. Unlike var, this makes use-before-initialisation a ' +
      'loud error rather than a silent undefined.',
  };
}

/* ------------------------------------------------------------------------------------------ */
/* D. Function expressions and arrow functions                                                 */
/* ------------------------------------------------------------------------------------------ */

/**
 * Only the VARIABLE is hoisted, under that variable's own rules; the function value is assigned
 * when the line runs. A `const` arrow function is in the TDZ (ReferenceError); a `var` function
 * expression is `undefined`, so calling it is a TypeError.
 */
export function runFunctionExpressionDemo(status: string): HoistingDemo {
  const callArrowEarly = () => toStatusBadge(status);
  const callExpressionEarly = () => describeStatus(status);
  const callLegacyEarly = () => legacyFormatter(status);
  const readLegacyEarly = () => legacyFormatter;

  const arrowBeforeInit = observe(callArrowEarly);
  const expressionBeforeInit = observe(callExpressionEarly);
  const legacyValueBeforeInit = observe(readLegacyEarly);
  const legacyCallBeforeInit = observe(callLegacyEarly);

  const toStatusBadge = (value: string): string => `[${value}]`;
  // eslint-disable-next-line prefer-const
  let describeStatus = function (value: string): string {
    return `Monitor is ${value}`;
  };
  // eslint-disable-next-line no-var
  var legacyFormatter = function (value: string): string {
    return value.toLowerCase();
  };

  return {
    id: 'function-expressions',
    title: 'Function expressions and arrow functions',
    source: [
      `toStatusBadge('${status}'); // ReferenceError: const is in the TDZ`,
      `legacyFormatter('${status}'); // TypeError: var holds undefined`,
      '',
      'const toStatusBadge = (value) => `[${value}]`;',
      'let describeStatus = function (value) { /* … */ };',
      'var legacyFormatter = function (value) { /* … */ };',
      '',
      `toStatusBadge('${status}'); // '[${status}]'`,
    ].join('\n'),
    steps: [
      { label: 'Call a const arrow function before its line', outcome: arrowBeforeInit },
      { label: 'Call a let function expression before its line', outcome: expressionBeforeInit },
      { label: 'Read a var function expression before its line', outcome: legacyValueBeforeInit },
      { label: 'Call that var function expression early', outcome: legacyCallBeforeInit },
      { label: 'Call the arrow function after its line', outcome: observe(callArrowEarly) },
      {
        label: 'Call the let function expression after its line',
        outcome: observe(callExpressionEarly),
      },
      {
        label: 'Call the var function expression after its line',
        outcome: observe(callLegacyEarly),
      },
    ],
    explanation:
      'Assigning a function to a variable makes it a value, and values are only assigned when ' +
      'execution reaches that line. The variable itself follows its own rules: const/let ' +
      'throw a ReferenceError in the TDZ, and var holds undefined, so calling it throws ' +
      '"is not a function" (a TypeError). Only function declarations are callable early.',
  };
}

/** Every demo, run with RAIN-flavoured inputs. */
export function runAllHoistingDemos(): HoistingDemo[] {
  return [
    runFunctionDeclarationDemo(250),
    runVarDemo('HEALTHY'),
    runTemporalDeadZoneDemo(2000, 3),
    runFunctionExpressionDemo('DOWN'),
  ];
}
