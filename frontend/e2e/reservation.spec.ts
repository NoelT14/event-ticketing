import { expect, type Page, test } from '@playwright/test';
import { PASSWORD, publishedEvent, register } from './support/api.ts';

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.user-email')).toHaveText(email);
}

function creditsIn(text: string): number {
  return Number(text.replace(/\D/g, ''));
}

test('holds tickets, then pays for them from the credit balance', async ({ page }) => {
  const { eventId } = await publishedEvent('Browser Hold Night');
  const buyer = await register('buyer');

  await signIn(page, buyer.email);
  await page.goto(`/events/${eventId}`);

  const tier = page.locator('li.tier', { hasText: 'General' });

  await tier.getByRole('button', { name: 'One more' }).click();
  await expect(tier.getByLabel('Quantity')).toHaveValue('2');
  await tier.getByRole('button', { name: 'Reserve' }).click();
  await expect(tier.getByText('Holding 2 × General.')).toBeVisible();

  await page.goto('/reservations');

  const balance = page.locator('.stat-value').first();
  const before = creditsIn(await balance.innerText());
  const row = page.locator('li.reservation', { hasText: 'General' });

  await expect(row.getByText('Held')).toBeVisible();
  await row.getByRole('button', { name: 'Confirm and pay' }).click();

  await expect(row.getByText('Paid')).toBeVisible();
  await expect(balance).toHaveText(`${(before - 50).toLocaleString('en-US')} credits`);
});

// The tier's count is cached for up to 10 s, so the returned tickets are checked by the API suites.
test('cancels a hold', async ({ page }) => {
  const { eventId } = await publishedEvent('Browser Cancel Night');
  const buyer = await register('buyer');

  await signIn(page, buyer.email);
  await page.goto(`/events/${eventId}`);

  const tier = page.locator('li.tier', { hasText: 'General' });

  await tier.getByRole('button', { name: 'Reserve' }).click();
  await expect(tier.getByText('Holding 1 × General.')).toBeVisible();

  await page.goto('/reservations');

  const row = page.locator('li.reservation', { hasText: 'General' });

  await expect(row.getByText('Held')).toBeVisible();
  await row.getByRole('button', { name: 'Cancel' }).click();
  await expect(row.getByText('Cancelled')).toBeVisible();
  await expect(row.getByRole('button', { name: 'Confirm and pay' })).toHaveCount(0);
});
