# Testet në shfletues me Playwright

Kodi i çdo fajli, siç është në burim (2026-10-24). Nisja: `npx playwright install chromium` një herë, pastaj `npm run test:browser` nga `frontend/`, me `docker compose up -d` (Postgres, Redis, Kafka, Mailpit).

## 1. `frontend/package.json`, varësitë e zhvillimit të shtuara

```json
"@playwright/test": "^1.64.0",
```

## 2. `frontend/package.json`, skriptet e shtuara

```json
"test:browser": "playwright test",
```

## 3. `frontend/playwright.config.ts`

```ts
import { defineConfig, devices } from '@playwright/test';
import { API_PORT, BROWSER_ADMIN_EMAIL, BROWSER_ADMIN_PASSWORD, WEB_PORT } from './e2e/support/env.ts';

export default defineConfig({
  testDir: './e2e',
  // One at a time: every test drives the same backend and database.
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://localhost:${String(WEB_PORT)}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      // seed:admin first, so the tests have an admin even right after test:e2e emptied users.
      command: 'npm run build && npm run seed:admin && node dist/main.js',
      cwd: '../backend',
      url: `http://127.0.0.1:${String(API_PORT)}/api/v1/health`,
      // Many sign-ins from one address in a minute: the dev limit would answer 429.
      env: {
        PORT: String(API_PORT),
        RATE_LIMIT_MAX: '10000',
        RATE_LIMIT_AUTH_MAX: '10000',
        ADMIN_EMAIL: BROWSER_ADMIN_EMAIL,
        ADMIN_PASSWORD: BROWSER_ADMIN_PASSWORD,
        // Reset emails must link to this frontend, not the dev one.
        FRONTEND_URL: `http://localhost:${String(WEB_PORT)}`,
      },
      reuseExistingServer: false,
      timeout: 240_000,
    },
    {
      command: `npm run dev -- --port ${String(WEB_PORT)} --strictPort`,
      url: `http://localhost:${String(WEB_PORT)}`,
      env: { API_TARGET: `http://localhost:${String(API_PORT)}` },
      reuseExistingServer: false,
    },
  ],
});
```

## 4. `frontend/vite.config.ts`

```ts
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // Every API call in this app uses a relative path, and the dev server
      // forwards it to the backend. The browser therefore sees a single origin
      // in development, exactly as Nginx will provide in production (Phase 11).
      //
      // This is why the API configures no CORS: there is no cross-origin
      // request to permit. CORS only ever relaxes the browser's same-origin
      // policy, so adding it here would loosen security for no benefit.
      '/api': {
        // The browser tests point this at a backend of their own.
        target: process.env.API_TARGET ?? 'http://localhost:3000',
      },
    },
  },
});
```

## 5. `frontend/tsconfig.node.json`

```json
{
  "compilerOptions": {
    "tsBuildInfoFile": "./node_modules/.tmp/tsconfig.node.tsbuildinfo",
    "target": "es2023",
    "lib": ["ES2023"],
    "types": ["node"],
    "skipLibCheck": true,
    "strict": true,

    /* Bundler mode */
    "module": "nodenext",
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true,
    "moduleDetection": "force",
    "noEmit": true,

    /* Linting */
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "erasableSyntaxOnly": true,
    "noFallthroughCasesInSwitch": true
  },
  "include": ["vite.config.ts", "playwright.config.ts", "e2e"]
}
```

## 6. `.gitignore`

```gitignore
# Dependencies
node_modules/

# Build output
dist/
build/

# Secrets. .env.example is committed, .env never is.
.env
.env.local
.env.*.local

# Logs
*.log
npm-debug.log*
yarn-error.log*
logs/

# Test output
coverage/
.nyc_output/
test-results/
playwright-report/

# Caches
.vite/
*.tsbuildinfo

# Editor and OS
.DS_Store
Thumbs.db
.idea/
.vscode/*
!.vscode/extensions.json
*.swp
```

## 7. `frontend/e2e/support/env.ts`

```ts
import { fileURLToPath } from 'node:url';

// Ports of their own, so the browser tests never collide with a running dev server.
export const API_PORT = 3100;
export const WEB_PORT = 5174;
export const API_URL = `http://127.0.0.1:${String(API_PORT)}/api/v1`;

// Seeded by the backend web server; not the .env admin, which the backend e2e suites reuse.
export const BROWSER_ADMIN_EMAIL = 'browser-admin@example.com';
export const BROWSER_ADMIN_PASSWORD = 'browser-admin-password';

process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)));

export function requiredEnv(name: string): string {
  const value = process.env[name];

  if (value === undefined || value === '') {
    throw new Error(`Missing ${name} in the root .env`);
  }

  return value;
}
```

## 8. `frontend/e2e/support/api.ts`

```ts
import { randomUUID } from 'node:crypto';
import { API_URL, BROWSER_ADMIN_EMAIL, BROWSER_ADMIN_PASSWORD } from './env.ts';

export const PASSWORD = 'browser-test-password';

export interface Account {
  id: string;
  email: string;
  token: string;
}

// Unique per run: the tests share the dev database and never truncate it.
export function uniqueEmail(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}@example.com`;
}

async function call<T>(method: 'GET' | 'POST', path: string, token: string | null, body?: unknown): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();

  if (!response.ok) {
    throw new Error(`${method} ${path} answered ${String(response.status)}: ${text}`);
  }

  return (text === '' ? undefined : JSON.parse(text)) as T;
}

async function login(email: string, password: string): Promise<string> {
  return (await call<{ accessToken: string }>('POST', '/auth/login', null, { email, password })).accessToken;
}

export async function register(prefix: string): Promise<Account> {
  const email = uniqueEmail(prefix);
  const { id } = await call<{ id: string }>('POST', '/auth/register', null, { email, password: PASSWORD });

  return { id, email, token: await login(email, PASSWORD) };
}

// Created by `npm run seed:admin`, which the backend web server runs before it starts.
export async function adminToken(): Promise<string> {
  return login(BROWSER_ADMIN_EMAIL, BROWSER_ADMIN_PASSWORD);
}

export interface PublishedEvent {
  organizer: Account;
  eventId: string;
  tierId: string;
}

// An organization, its organizer, and a published event with one 25-credit tier.
export async function publishedEvent(name: string): Promise<PublishedEvent> {
  const admin = await adminToken();
  // Organization names are unique, and earlier runs' organizations are still there.
  const organization = await call<{ id: string }>('POST', '/organizations', admin, {
    name: `${name} ${randomUUID().slice(0, 8)}`,
  });
  const organizer = await register('organizer');

  await call('POST', `/organizations/${organization.id}/organizers`, admin, { userId: organizer.id });

  const startsAt = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
  const endsAt = new Date(startsAt.getTime() + 3 * 60 * 60 * 1000);
  const event = await call<{ id: string }>('POST', `/organizations/${organization.id}/events`, organizer.token, {
    name,
    startsAt: startsAt.toISOString(),
    endsAt: endsAt.toISOString(),
  });
  const tier = await call<{ id: string }>('POST', `/events/${event.id}/ticket-types`, organizer.token, {
    name: 'General',
    priceCredits: 25,
    quantityTotal: 100,
  });

  await call('POST', `/events/${event.id}/publish`, organizer.token);

  return { organizer, eventId: event.id, tierId: tier.id };
}

export async function buyTickets(buyer: Account, tierId: string, quantity: number): Promise<void> {
  const reservation = await call<{ id: string }>('POST', '/reservations', buyer.token, { ticketTypeId: tierId, quantity });

  await call('POST', `/reservations/${reservation.id}/confirm`, buyer.token);
}

export async function requestPasswordReset(email: string): Promise<void> {
  await call('POST', '/auth/password-reset', null, { email });
}
```

## 9. `frontend/e2e/support/mailpit.ts`

```ts
import { requiredEnv } from './env.ts';

function api(path: string): string {
  return `http://127.0.0.1:${requiredEnv('MAILPIT_UI_PORT')}/api/v1${path}`;
}

// The plain-text body of the newest email to this address, once it has arrived.
export async function emailTextTo(address: string, timeoutMs = 10_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  const search = api(`/search?query=${encodeURIComponent(`to:"${address}"`)}`);

  while (Date.now() < deadline) {
    const found = (await (await fetch(search)).json()) as { messages: { ID: string }[] };
    const [newest] = found.messages;

    if (newest !== undefined) {
      const message = (await (await fetch(api(`/message/${newest.ID}`))).json()) as { Text: string };

      return message.Text;
    }

    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  throw new Error(`No email to ${address} within ${String(timeoutMs)} ms`);
}

export function resetLinkIn(text: string): string {
  const link = /(https?:\/\/\S+#token=[A-Za-z0-9_-]{43})/.exec(text)?.[1];

  if (link === undefined) {
    throw new Error(`No reset link in: ${text}`);
  }

  return link;
}
```

## 10. `frontend/e2e/auth.spec.ts`

```ts
import { expect, test } from '@playwright/test';
import { PASSWORD, uniqueEmail } from './support/api.ts';

test('registers, signs in and signs out', async ({ page }) => {
  const email = uniqueEmail('buyer');

  await page.goto('/register');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();

  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText('Account created. Sign in to continue.')).toBeVisible();
  await expect(page.getByLabel('Email')).toHaveValue(email);

  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.locator('.user-email')).toHaveText(email);

  await page.getByRole('button', { name: 'Sign out' }).click();

  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
  await expect(page.locator('.user-email')).toHaveCount(0);
});

test('refuses a wrong password with the one message for both causes', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(uniqueEmail('nobody'));
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.getByText('Invalid email or password')).toBeVisible();
});
```

## 11. `frontend/e2e/reservation.spec.ts`

```ts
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
```

## 12. `frontend/e2e/password-reset.spec.ts`

```ts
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
```

## 13. `frontend/e2e/sales.spec.ts`

```ts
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
```

## Shënime

- **Çfarë mbulojnë:** regjistrimi, hyrja dhe dalja; mbajtja e biletave, pagesa nga balanca dhe anulimi; reset-i i fjalëkalimit nga email-i i vërtetë në Mailpit; pamja e shitjeve pas një pagese që kalon nga Kafka. 10 teste në 4 fajle.
- **Serverët e tyre:** Playwright nis një backend në portin 3100 dhe Vite në 5174, kështu që nuk përplasen kurrë me serverët e zhvillimit. Proxy-t e Vite-s i jepet objektivi nga `API_TARGET`; pa të mbetet `localhost:3000`.
- **Backend-i i testeve:** `npm run build && npm run seed:admin && node dist/main.js`, me variabla mjedisi që kanë përparësi mbi `.env`: kufij shpejtësie të lartë (shumë hyrje nga e njëjta adresë brenda një minute), `FRONTEND_URL` i frontend-it të testeve, dhe një admin i vetin.
- **Admini i vet, jo ai i `.env`:** suitat e2e të backend-it regjistrojnë `admin@example.com` me fjalëkalimin e tyre. Kur `ADMIN_EMAIL` është po ajo adresë, pas një `test:e2e` `seed:admin` vetëm e promovon llogarinë ekzistuese dhe fjalëkalimi i `.env` nuk punon më. Testet e shfletuesit përdorin `browser-admin@example.com`.
- **Të dhënat:** testet përdorin databazën e zhvillimit dhe nuk e pastrojnë; çdo emër (email, organizatë) merr një prapashtesë të rastësishme. `test:e2e` i backend-it i fshin. Mos i ekzekuto të dyja njëkohësisht.
- **Cache-i i ngjarjes:** detajet e ngjarjes ruhen deri në 10 s (Faza 5), prandaj numri i biletave të mbetura në faqe nuk ndryshon menjëherë pas një rezervimi. Testi i anulimit kontrollon atë që sheh blerësi te rezervimi, jo numrin.
- **Provuar:** 10 nga 10, dy herë radhazi. Tri teste u panë duke dështuar kundër një prishjeje të frontend-it: token-i që mbetet në adresë, tab-i i hyrë që nuk del pas reset-it, totali i shitjeve që mbledh fushën e gabuar.
- **Playwright 1.64.0** (tri javë i vjetër) me Chromium-in e vet, i shkarkuar te cache-i i përdoruesit, jo në repo. `npm audit` i frontend-it raporton dy probleme të larta që ishin aty më parë: `vite` 8.2.x dhe `source-map-js`; asnjë nga Playwright.
