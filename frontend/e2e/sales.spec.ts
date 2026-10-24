import { expect, test } from '@playwright/test';
import { buyTickets, PASSWORD, publishedEvent, register } from './support/api.ts';

test('shows the organizer what has sold once the payment has come through Kafka', async ({ page }) => {
  const { organizer, eventId, tierId } = await publishedEvent('Browser Sales Night');
  const buyer = await register('buyer');

  await buyTickets(buyer, tierId, 2);

  await page.goto('/login');
  await page.getByLabel('Email').fill(organizer.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.user-email')).toHaveText(organizer.email);

  await page.goto(`/venue/events/${eventId}`);
  await expect(page.getByRole('heading', { name: 'Sales', exact: true })).toBeVisible();

  // The relay runs every second and the projector reads Kafka, so the count can trail the payment.
  await expect
    .poll(
      async () => {
        await page.getByRole('button', { name: 'Refresh' }).click();

        return page.getByTestId('tickets-sold').innerText();
      },
      { timeout: 20_000 },
    )
    .toBe('2');

  await expect(page.getByTestId('credits-earned')).toHaveText('50 credits');
});

test('keeps a buyer out of the venue screens', async ({ page }) => {
  const { eventId } = await publishedEvent('Browser Private Night');
  const buyer = await register('buyer');

  await page.goto('/login');
  await page.getByLabel('Email').fill(buyer.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.user-email')).toHaveText(buyer.email);

  await page.goto(`/venue/events/${eventId}`);

  await expect(page.getByRole('heading', { name: 'Sales', exact: true })).toHaveCount(0);
});
