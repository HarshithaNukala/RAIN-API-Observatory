import { RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { Brand } from '@/components/brand';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { runAllHoistingDemos, type HoistingDemo, type Outcome } from './hoisting-demos';

function OutcomeText({ outcome }: { outcome: Outcome }) {
  if (outcome.kind === 'value') {
    return <code className="font-mono text-sm text-status-healthy-fg">{outcome.value}</code>;
  }
  return (
    <code className="font-mono text-sm text-status-down-fg">
      {outcome.errorName}: {outcome.message}
    </code>
  );
}

function DemoCard({ demo, index }: { demo: HoistingDemo; index: number }) {
  return (
    <Card aria-labelledby={`${demo.id}-title`}>
      <CardHeader>
        <CardTitle id={`${demo.id}-title`}>
          {String.fromCharCode(65 + index)}. {demo.title}
        </CardTitle>
        <CardDescription>{demo.explanation}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 lg:grid-cols-2">
        <pre className="overflow-x-auto rounded-xl bg-muted p-4 font-mono text-xs leading-relaxed">
          {demo.source}
        </pre>
        <div>
          <h3 className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Observed in this browser
          </h3>
          <ol className="grid gap-2" aria-label={`${demo.title} results`}>
            {demo.steps.map((step) => (
              <li
                key={step.label}
                data-outcome={step.outcome.kind}
                className={cn(
                  'rounded-lg border px-3 py-2',
                  step.outcome.kind === 'error' ? 'border-status-down/40' : 'border-border',
                )}
              >
                <p className="text-sm">{step.label}</p>
                <OutcomeText outcome={step.outcome} />
              </li>
            ))}
          </ol>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Kalvium concept #11 (frontend): a standalone lesson that runs the hoisting demos in the
 * visitor's own browser and shows the real results. It is not linked from the RAIN app
 * navigation and is loaded lazily, so it adds nothing to the dashboard bundle.
 */
export function HoistingLessonPage() {
  // Lazy initial state: the demos run once on mount, then again on request.
  const [demos, setDemos] = useState(runAllHoistingDemos);
  const [runs, setRuns] = useState(1);

  return (
    <main className="mx-auto grid w-full max-w-5xl gap-6 px-4 py-10">
      <Brand />
      <header className="grid gap-2">
        <p className="text-xs font-semibold tracking-wide text-primary uppercase">
          Kalvium concept · JavaScript fundamentals
        </p>
        <h1 className="text-2xl font-bold">JavaScript hoisting</h1>
        <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
          Hoisting does not move code to the top of the file. Before a scope runs, the engine
          creates a binding for each declaration in it. Function declarations start out holding
          their function, <code>var</code> starts out as <code>undefined</code>, and{' '}
          <code>let</code>/<code>const</code> stay uninitialised (the Temporal Dead Zone) until
          their line executes. Every result below comes from running that code just now.
        </p>
        <div className="flex items-center gap-3">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setDemos(runAllHoistingDemos());
              setRuns((n) => n + 1);
            }}
          >
            <RotateCcw aria-hidden />
            Run the demos again
          </Button>
          <span className="text-xs text-muted-foreground" aria-live="polite">
            Runs: {runs}
          </span>
        </div>
      </header>
      {demos.map((demo, i) => (
        <DemoCard key={demo.id} demo={demo} index={i} />
      ))}
    </main>
  );
}
