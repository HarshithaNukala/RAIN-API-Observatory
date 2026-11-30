// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderApp } from '@/test-support/render-app';

async function openLesson(signedIn = false) {
  const view = renderApp('/learn/javascript-hoisting', undefined, { signedIn });
  await screen.findByRole('heading', { level: 1, name: 'JavaScript hoisting' });
  return view;
}

const resultsFor = (title: string) =>
  within(screen.getByRole('list', { name: `${title} results` })).getAllByRole('listitem');

describe('JavaScript hoisting lesson page', () => {
  it('is reachable without signing in, through the real route table', async () => {
    await openLesson(false);
    expect(screen.getAllByRole('heading', { level: 3 }).length).toBeGreaterThan(0);
  });

  it('shows results actually produced by running the demos', async () => {
    await openLesson();

    const declaration = resultsFor('Function declarations');
    expect(declaration[0]).toHaveTextContent('"250 ms"');

    const varSteps = resultsFor('var: declared at entry, assigned later');
    expect(varSteps[0]).toHaveTextContent('undefined');
    expect(varSteps[1]).toHaveTextContent('"HEALTHY"');

    const tdz = resultsFor('let and const: the Temporal Dead Zone');
    expect(tdz[0]).toHaveTextContent('ReferenceError');
    expect(tdz[0]).toHaveAttribute('data-outcome', 'error');
    expect(tdz[2]).toHaveTextContent('2000');

    const expressions = resultsFor('Function expressions and arrow functions');
    expect(expressions[0]).toHaveTextContent('ReferenceError');
    expect(expressions[3]).toHaveTextContent('TypeError');
    expect(expressions[4]).toHaveTextContent('"[DOWN]"');
  });

  it('re-runs the demos on request', async () => {
    const { user } = await openLesson();
    expect(screen.getByText('Runs: 1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /run the demos again/i }));
    expect(screen.getByText('Runs: 2')).toBeInTheDocument();
    expect(resultsFor('Function declarations')[0]).toHaveTextContent('"250 ms"');
  });

  it('does not add a link to the RAIN app navigation', async () => {
    renderApp('/app');
    await screen.findByRole('navigation', { name: /main/i });
    expect(screen.queryByRole('link', { name: /hoisting/i })).not.toBeInTheDocument();
  });
});
