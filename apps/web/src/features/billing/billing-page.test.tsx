// @vitest-environment jsdom
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createFakeMonitorApi } from '@/test-support/fake-monitor-api';
import { renderApp } from '@/test-support/render-app';

describe('billing & sandbox payment UI', () => {
  it('upgrades a FREE workspace to PRO (100 monitors) through server-verified sandbox checkout', async () => {
    const fake = createFakeMonitorApi();
    const { user } = renderApp('/app/billing', fake);

    expect(await screen.findByText('25 monitors')).toBeInTheDocument();
    expect(screen.getByText(/Sandbox test mode active/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Upgrade to Pro \(Sandbox\)/i }));
    expect(await screen.findByText('Sandbox Checkout Confirmation')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Complete test payment/i }));

    await waitFor(() => {
      expect(screen.getByText('100 monitors')).toBeInTheDocument();
      expect(screen.getByText('PRO workspace entitlement active')).toBeInTheDocument();
    });
    expect(screen.getByText('Succeeded')).toBeInTheDocument();
  });

  it('keeps FREE quota when simulated sandbox payment fails', async () => {
    const fake = createFakeMonitorApi();
    const { user } = renderApp('/app/billing', fake);

    await screen.findByText('25 monitors');
    await user.click(screen.getByRole('button', { name: /Upgrade to Pro \(Sandbox\)/i }));
    await user.click(await screen.findByRole('button', { name: /Simulate failure/i }));

    await waitFor(() => {
      expect(screen.getByText('Failed')).toBeInTheDocument();
    });
    expect(screen.getByText('25 monitors')).toBeInTheDocument();
  });
});
