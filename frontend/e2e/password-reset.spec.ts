import { expect, test } from '@playwright/test';
import { PASSWORD, register, requestPasswordReset, uniqueEmail } from './support/api.ts';
import { emailTextTo, resetLinkIn } from './support/mailpit.ts';

const NEW_PASSWORD = 'a-brand-new-browser-password';
const DEAD_LINK = 'This reset link is invalid, already used or expired. Ask for a new one.';

test('resets a forgotten password from the emailed link', async ({ page }) => {
  const account = await register('reset');

  await page.goto('/login');
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await page.getByLabel('Email').fill(account.email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByText('If an account uses that address, a reset link is on its way.')).toBeVisible();

  const link = resetLinkIn(await emailTextTo(account.email));

  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  // Read once, then dropped from the address bar.
  await expect(page).toHaveURL(/\/reset-password$/);

  await page.getByLabel('New password').fill('short');
  await page.getByRole('button', { name: 'Set new password' }).click();
  await expect(page.getByText('password must be longer than or equal to 12 characters')).toBeVisible();

  await page.getByLabel('New password').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Set new password' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText('Password changed. Sign in with the new one.')).toBeVisible();

  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Invalid email or password')).toBeVisible();

  await page.getByLabel('Password').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.user-email')).toHaveText(account.email);

  await page.goto(link);
  await page.getByLabel('New password').fill('yet-another-browser-password');
  await page.getByRole('button', { name: 'Set new password' }).click();
  await expect(page.getByText(DEAD_LINK)).toBeVisible();
});

test('answers an unknown address with the same sentence', async ({ page }) => {
  await page.goto('/forgot-password');
  await page.getByLabel('Email').fill(uniqueEmail('nobody'));
  await page.getByRole('button', { name: 'Send reset link' }).click();

  await expect(page.getByText('If an account uses that address, a reset link is on its way.')).toBeVisible();
});

test('signs out a tab that was signed in when the reset happened', async ({ page }) => {
  const account = await register('reset');

  await page.goto('/login');
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.user-email')).toHaveText(account.email);

  await requestPasswordReset(account.email);
  await page.goto(resetLinkIn(await emailTextTo(account.email)));
  await page.getByLabel('New password').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Set new password' }).click();

  await expect(page).toHaveURL(/\/login$/);
  await expect(page.locator('.user-email')).toHaveCount(0);

  await page.goto('/reservations');
  await expect(page).toHaveURL(/\/login$/);
});

test('shows a link without a token as dead', async ({ page }) => {
  await page.goto('/reset-password');

  await expect(page.getByText(DEAD_LINK)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Set new password' })).toBeDisabled();
});
