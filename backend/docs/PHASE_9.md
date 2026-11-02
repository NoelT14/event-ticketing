# Faza 9 — Testet dhe Testcontainers

Dokumenti i punës për Fazën 9: plani i fazës, vendimet që presin miratimin, dhe slice 1 i plotë
(kodi dhe arsyetimi). Slice-t 2 deri 6 shkruhen këtu një nga një, pasi të mbyllet i mëparshmi.

Spec-u kërkon "një strategji serioze testimi": unit tests për shërbimet, logjikën e domenit dhe
autorizimin; teste integrimi me Testcontainers kundër Postgres-it dhe Redis-it të vërtetë; e2e me
Supertest, me teste negative sigurie. Dhe një paralajmërim: coverage-i nuk provon korrektësi.

Amendamenti i 2026-08-29 e ktheu këtë fazë në një kalim forcimi, jo në pikënisje, sepse testet
janë shkruar në çdo fazë. Pra pyetja nuk është "si fillojmë të testojmë", por "ku janë vrimat, dhe
çfarë na kushton mënyra si testojmë sot".

## 1. Ku jemi

| Kërkesa e spec-ut | Gjendja | Ku |
| --- | --- | --- |
| Unit: shërbimet e aplikacionit | Pothuajse asnjë | Shërbimet janë kryesisht SQL brenda transaksioneve; i mbulojnë e2e |
| Unit: domeni, rregullat, autorizimi | Pjesërisht | `RolesGuard`, `withRetry`, `PasswordService`, `AccessTokenService`: 48 teste në 7 fajlla |
| Testcontainers | **Mungon** | Çdo suite përdor infrastrukturën e zhvillimit nga `compose.yaml` |
| Transaksione dhe locking të vërtetë | Po | `concurrency-baseline`, `concurrency-strategies`, `deadlock` |
| Constraint-et e bazës | Pjesërisht | Vetëm disa, p.sh. `role = 'WIZARD'` në `auth-login` |
| Migrimet | **Asnjë test** | up/down/up bëhet me dorë në mbyllje të çdo faze |
| Redis dhe radha | Po | `cache`, `rate-limit`, `reservation-expiry` |
| 1 biletë, 100 kërkesa njëkohësisht | **Mungon** | Garat ekzistuese janë 20 transaksione në nivel shërbimi, jo 100 kërkesa HTTP |
| E2E: tetë rrjedhat e listuara | Po, të gjitha | 24 suite, 308 teste |
| Teste negative sigurie | Shumë, me vrima | Token i ndryshuar, `alg: none`, `role: 'ADMIN'` në regjistrim, 404 për IDOR, `X-Forwarded-For` i falsifikuar |
| Drift guard (entitetet kundrejt skemës) | **Mungon** | Premtuar në CLAUDE.md që në Fazën 0, kurrë i ndërtuar |

## 2. Problemi kryesor: e2e jetojnë në shtëpinë e zhvillimit

`createTestApp()` e nis aplikacionin kundër Postgres-it, Redis-it, Kafka-s dhe Mailpit-it të
`compose.yaml`. Çdo pasojë më poshtë është regjistruar tashmë në CLAUDE.md si "e hapur me
vetëdije":

- Çdo `test:e2e` fshin të dhënat demo të bazës së zhvillimit (`TRUNCATE ... CASCADE`).
- E2E dhe `.env` ndajnë `admin@example.com`, kështu që pas një ekzekutimi fjalëkalimi i `.env`
  nuk punon më.
- `start:dev` dhe `test:e2e` nuk punojnë dot bashkë: worker-i i serverit të zhvillimit merr punët
  e testeve nga i njëjti Redis.
- Testet në shfletues nuk punojnë dot bashkë me `test:e2e`.
- Testet lexojnë vlerat e `.env`-it tënd personal. Ndrysho `RATE_LIMIT_MAX` për zhvillim dhe një
  test mund të bjerë pa asnjë ndryshim në kod.
- Nëse baza nuk arrihet, Vitest i raporton testet si *skipped*, jo si dështime.

Të gjitha kanë një shkak: testet nuk e kanë infrastrukturën e tyre. Slice 1 ua jep.

## 3. Slice-t

| # | Slice | Çfarë sjell | Gjendja |
| --- | --- | --- | --- |
| 1 | Infrastrukturë e hedhshme për e2e | Testcontainers, migrime programatike, env hermetik | draft (më poshtë) |
| 2 | Migrimet, constraint-et, drift guard | up/down/up në bazë të freskët; çdo `CHECK`, unique dhe FK i provuar me shërbimin anash | planifikuar |
| 3 | Unit tests me DI si pikë zëvendësimi | Fakes, stubs dhe mocks aty ku logjika është e vërtetë | planifikuar |
| 4 | Garat në kufirin HTTP | 1 biletë dhe 100 kërkesa; pagesa e dyfishtë; kredite për vetëm një | planifikuar |
| 5 | Teste negative sigurie | Auditim "kemi / mungon", pastaj mbushja | planifikuar |
| 6 | Coverage si hartë | Coverage i unit + e2e, lexohen vrimat, pa prag | planifikuar |

Pse ky rend: slice 1 është themeli i çdo slice-i tjetër që prek bazën. Pa të, slice 2 (që i
rrëzon dhe i ringre migrimet) do ta bënte këtë mbi bazën e zhvillimit.

**Slice 2.** Një suite që krijon bazën e vet brenda container-it (`CREATE DATABASE`), ngre të 14
migrimet, i rrëzon të gjitha dhe i ngre përsëri. Pastaj drift guard-i: kolonat që TypeORM pret,
kundrejt `information_schema.columns` (emri, tipi, nullability). Mënyra e saktë vendoset pasi të
shohim çfarë raporton `createSchemaBuilder().log()` i TypeORM-it. Ai di vetëm për entitetet, jo për
`CHECK`-et dhe indekset e pjesshme të Knex-it, kështu që mund të raportojë diferenca të rreme.
Matim, pastaj vendosim. Dhe për çdo `CHECK`, unique dhe FK: një test që shkruan direkt me SQL dhe
pret SQLSTATE-n e duhur. Ato janë linja e fundit e mbrojtjes, ndaj duhet provuar se mbajnë edhe
kur shërbimi anashkalohet.

**Slice 3.** Spec-u thotë dy gjëra që tërheqin në drejtime të kundërta: "testo shërbimet e
aplikacionit" dhe "mos i bëj mock infrastrukturës pa nevojë". Shumica e shërbimeve tona janë një
transaksion me SQL; një mock i `EntityManager`-it do të provonte vetëm se kodi thërret metodat që
thërret. Ndaj unit tests shkojnë aty ku ka logjikë që jeton jashtë bazës. Kandidatët, për t'u
konfirmuar kur shkruhet slice-i:

- `KafkaEventConsumer`: çdo mesazh mbaron me commit ose me dead letter, kurrë me throw.
- `OutboxRelay`: klasifikimi i gabimeve, mesazh i keq kundrejt broker-it të rënë.
- `AuthService.login`: llogaria e panjohur kalon prapë nga verifikimi me hash dummy, mbrojtja nga
  enumerimi.
- `AllExceptionsFilter`: hartëzimi i gabimeve `http-errors` dhe 500 pa detaje.
- `event-envelope.ts`: validimi dhe upcast-i i `PaymentCompleted` v1.
- `env.validation.ts`: dështimi i shpejtë në boot.

Secili me `Test.createTestingModule` dhe fakes, dhe secili i parë duke dështuar kundër kodit të
prishur.

**Slice 4.** Shembulli i spec-ut fjalë për fjalë: 1 biletë, 100 `POST /reservations` njëkohësisht,
saktësisht një 201 dhe 99 409, `quantity_available = 0`, një rresht rezervimi, një
`ReservationCreated` në outbox. Plus dy gara parash që sot nuk testohen në HTTP: i njëjti rezervim
i paguar N herë njëkohësisht (një pagesë, kreditet zbriten një herë), dhe dy rezervime të paguara
njëkohësisht me kredite për vetëm njërin (njëri kalon, bilanci kurrë negativ). Nëse ndonjëri bie,
kemi gjetur një bug, dhe rregullimi bëhet brenda slice-it.

**Slice 5.** Fillon me një tabelë: çdo sulm nga security track (stage 1 deri 3) që prek një
endpoint ekzistues, dhe testi që e mbulon, ose "mungon". Kandidatët që një kërkim i shpejtë nuk i
gjeti: access token i skaduar; token i nënshkruar me sekret tjetër; `userId` në trupin e
`POST /reservations` (rezervim në emër të tjetrit); `__proto__` në JSON (prototype pollution);
refresh cookie i ripërdorur pas logout. Konfirmohen me auditim, jo me grep.

**Slice 6.** `@vitest/coverage-v8` është tashmë i instaluar. Coverage mbi unit + e2e bashkë,
lexohen degët që asnjë test nuk i prek, dhe për secilën vendoset: test, apo "nuk ia vlen" me
arsye. Pa prag minimal: një prag e kthen numrin në objektiv, dhe spec-u thotë qartë se nuk është.

## 4. Vendimet për slice 1

Asnjë nga këto nuk është e pakthyeshme. Rekomandimi im është i pari në secilën; ndrysho cilindo
gjatë rishikimit.

**V1. Container-ët nisen një herë për ekzekutim, jo një herë për suite.**
Në `globalSetup` të Vitest-it. Kafka do disa sekonda të ngrihet, dhe 24 suite do ta paguanin 24
herë. Çmimi: suite-t ndajnë një bazë brenda një ekzekutimi, ndaj `TRUNCATE`-t në `beforeAll` dhe
namespace-i i Kafka-s për çdo app mbeten. Por ndajnë diçka të hedhshme, jo bazën tënde.

**V2. Kafka me të njëjtin image si në zhvillim (`apache/kafka:4.3.2`), jo moduli
`@testcontainers/kafka`.**
Moduli e lexon tag-un e image-it si version të Confluent Platform (`>=7.0.0` për KRaft), kështu që
kupton vetëm `confluentinc/cp-kafka`. `4.3.2` do të trajtohej si version shumë i vjetër për KRaft
(verifikuar në `kafka-container.js` të 12.2.1). Mund të kalonim te `cp-kafka` vetëm për testet,
por atëherë testet dhe zhvillimi do të ekzekutonin broker të ndryshëm. Zgjidhja: `GenericContainer`
me konfigurimin e `compose.yaml`. E vetmja vështirësi: Kafka duhet ta dijë që përpara portin në host
që u reklamon klientëve (`KAFKA_ADVERTISED_LISTENERS`), ndaj zgjedhim një port të lirë para nisjes
dhe e lidhim atë.

**V3. Vetëm paketa `testcontainers`, me `GenericContainer` për të katër.**
Modulet `@testcontainers/postgresql` dhe `@testcontainers/redis` japin një strategji pritjeje dhe
një URI lidhjeje. Ne kemi tashmë health check-et e `compose.yaml`; i ripërdorim me
`Wait.forHealthCheck()`. Një varësi në vend të tri, dhe të njëjtat kontrolle shëndeti si në
zhvillim.

**V4. Env hermetik për testet, i pavarur nga `.env`-i yt.**
`@nestjs/config` i bashkon vlerat si `{ ...vleratEFajllit, ...process.env }`, pra një variabël e
vendosur në `process.env` fiton mbi `.env`-in (verifikuar në
`node_modules/@nestjs/config/dist/config.module.js`; `override` nuk është vendosur). Një setup file
vendos çdo variabël që app-i validon, para se suite-i të importojë `AppModule`. Vlerat që nuk janë
adresa merren nga `.env.example`. `JWT_SECRET` dhe fjalëkalimi i Postgres-it gjenerohen rastësisht
për çdo ekzekutim: asnjë sekret në git, as sekret testi.
Alternativa: të lexojmë `.env`-in dhe të mbishkruajmë vetëm adresat. Më pak kod, por testet mbeten
të varura nga vlerat e tua personale, që është një nga problemet e seksionit 2.

**V5. Portet: kërkon një vendim nga ti, jashtë repo-s.**
`compose.yaml` publikon çdo port vetëm në `127.0.0.1`, sepse përndryshe baza arrihet nga i gjithë
rrjeti lokal. Testcontainers publikon me `HostPort: "0"` dhe pa `HostIp` (verifikuar në
`generic-container.js`), që do të thotë **në të gjitha ndërfaqet**, dhe nuk ofron opsion publik për
ta ndryshuar.

- **Rekomandimi:** në Docker Desktop, Settings, Docker Engine, shto `"ip": "127.0.0.1"`. Kjo e bën
  `127.0.0.1` adresën e paracaktuar për çdo port të publikuar pa adresë. `compose.yaml` nuk preket,
  sepse e jep adresën vetë. Duhet verifikuar me `docker ps` gjatë një ekzekutimi.
- Pa të: Postgres-i ka fjalëkalim rastësor për çdo ekzekutim (V4), por Redis-i, Kafka dhe Mailpit
  nuk kanë autentikim dhe janë të arritshëm nga rrjeti për aq kohë sa zgjat ekzekutimi.
- E refuzuar: një nënklasë e `GenericContainer` që shkruan `HostIp` në fushat `protected` të
  librarisë. Do të lidhej me detaje të brendshme që mund të ndryshojnë në çdo version.

---

# Slice 1 — Infrastrukturë e hedhshme për testet e2e

## Rrjedha

```
npm run test:e2e
  globalSetup, një herë:
    nis Postgres 17, Redis 8, Kafka 4.3.2 dhe Mailpit, paralelisht
    knex.migrate.latest() kundër Postgres-it të ri
    provide('testEnv', { cilësimet, adresat, sekretet })
  për çdo suite:
    setupFiles: Object.assign(process.env, inject('testEnv'))
    suite-i importon AppModule, @nestjs/config lexon process.env
  teardown:
    ndalon container-ët (Ryuk i heq edhe nëse procesi vdes)
```

## 1. `backend/package.json`, varësia e shtuar te `devDependencies`

```json
"testcontainers": "^12.2.1",
```

12.2.1 doli më 2026-10-13. `npm audit` kontrollohet pas instalimit, jo vetëm mosha (mësimi i
nodemailer-it 10.1.0).

## 2. `backend/test/global-setup.ts` (i ri)

```ts
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import knex from 'knex';
import {
  GenericContainer,
  type StartedTestContainer,
  Wait,
} from 'testcontainers';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    testEnv: Record<string, string>;
  }
}

// Same images as compose.yaml; bump them together.
const POSTGRES_IMAGE = 'postgres:17';
const REDIS_IMAGE = 'redis:8-alpine';
const KAFKA_IMAGE = 'apache/kafka:4.3.2';
const MAILPIT_IMAGE = 'axllent/mailpit:v1.31.4';

const HOST = '127.0.0.1';
const POSTGRES_USER = 'ticketing';
const POSTGRES_DB = 'ticketing_test';

// Every validated variable that is neither an address nor a secret, as in .env.example.
const SETTINGS: Record<string, string> = {
  NODE_ENV: 'test',
  PORT: '3000',
  DB_POOL_MAX: '10',
  DB_LOGGING: 'false',
  STARTING_CREDITS: '100',
  RESERVATION_TTL_MINUTES: '15',
  JWT_ACCESS_TTL_SECONDS: '900',
  REFRESH_TOKEN_TTL_DAYS: '7',
  CACHE_TTL_SECONDS: '30',
  CACHE_DETAIL_TTL_SECONDS: '10',
  CACHE_MISSING_TTL_SECONDS: '10',
  RATE_LIMIT_WINDOW_SECONDS: '60',
  RATE_LIMIT_MAX: '120',
  RATE_LIMIT_AUTH_MAX: '10',
  MAIL_FROM: 'no-reply@event-ticketing.local',
  FRONTEND_URL: 'http://localhost:5173',
  PASSWORD_RESET_TTL_MINUTES: '30',
};

// Milliseconds.
const HEALTH = { interval: 1000, timeout: 3000, retries: 60 };

// Kafka must advertise its host port, so the port is chosen before it starts.
function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();

    server.once('error', reject);
    server.listen(0, HOST, () => {
      const address = server.address();

      server.close(() => {
        if (address === null || typeof address === 'string') {
          reject(new Error('No TCP port was assigned'));
        } else {
          resolvePort(address.port);
        }
      });
    });
  });
}

function startPostgres(password: string): Promise<StartedTestContainer> {
  return new GenericContainer(POSTGRES_IMAGE)
    .withEnvironment({
      POSTGRES_USER,
      POSTGRES_PASSWORD: password,
      POSTGRES_DB,
    })
    .withExposedPorts(5432)
    // Over TCP: the image's init server listens on the socket only, then restarts.
    .withHealthCheck({
      test: [
        'CMD-SHELL',
        `pg_isready -h 127.0.0.1 -U ${POSTGRES_USER} -d ${POSTGRES_DB}`,
      ],
      ...HEALTH,
    })
    .withWaitStrategy(Wait.forHealthCheck())
    .start();
}

function startRedis(): Promise<StartedTestContainer> {
  return new GenericContainer(REDIS_IMAGE)
    .withCommand([
      'redis-server',
      '--maxmemory',
      '256mb',
      '--maxmemory-policy',
      'noeviction',
    ])
    .withExposedPorts(6379)
    .withHealthCheck({ test: ['CMD', 'redis-cli', 'ping'], ...HEALTH })
    .withWaitStrategy(Wait.forHealthCheck())
    .start();
}

function startKafka(hostPort: number): Promise<StartedTestContainer> {
  return new GenericContainer(KAFKA_IMAGE)
    .withEnvironment({
      KAFKA_NODE_ID: '1',
      KAFKA_PROCESS_ROLES: 'broker,controller',
      KAFKA_LISTENERS: 'PLAINTEXT://:9092,CONTROLLER://:9093',
      KAFKA_ADVERTISED_LISTENERS: `PLAINTEXT://${HOST}:${hostPort}`,
      KAFKA_CONTROLLER_LISTENER_NAMES: 'CONTROLLER',
      KAFKA_LISTENER_SECURITY_PROTOCOL_MAP:
        'CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT',
      KAFKA_CONTROLLER_QUORUM_VOTERS: '1@localhost:9093',
      KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: '1',
      KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR: '1',
      KAFKA_TRANSACTION_STATE_LOG_MIN_ISR: '1',
      KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS: '0',
      KAFKA_AUTO_CREATE_TOPICS_ENABLE: 'false',
    })
    .withExposedPorts({ container: 9092, host: hostPort })
    // Not compose's health check: it follows the advertised address, which only the host can reach.
    .withWaitStrategy(Wait.forLogMessage(/Kafka Server started/))
    .start();
}

function startMailpit(): Promise<StartedTestContainer> {
  return new GenericContainer(MAILPIT_IMAGE)
    .withExposedPorts(1025, 8025)
    .withHealthCheck({ test: ['CMD', '/mailpit', 'readyz'], ...HEALTH })
    .withWaitStrategy(Wait.forHealthCheck())
    .start();
}

async function migrate(port: number, password: string): Promise<void> {
  const db = knex({
    client: 'pg',
    connection: {
      host: HOST,
      port,
      user: POSTGRES_USER,
      password,
      database: POSTGRES_DB,
    },
    migrations: {
      directory: resolve('db/migrations'),
      loadExtensions: ['.cjs'],
    },
  });

  try {
    await db.migrate.latest();
  } finally {
    await db.destroy();
  }
}

export default async function setup({
  provide,
}: TestProject): Promise<() => Promise<void>> {
  const postgresPassword = randomBytes(16).toString('hex');
  const kafkaPort = await freePort();

  const [postgres, redis, kafka, mailpit] = await Promise.all([
    startPostgres(postgresPassword),
    startRedis(),
    startKafka(kafkaPort),
    startMailpit(),
  ]);

  const postgresPort = postgres.getMappedPort(5432);

  await migrate(postgresPort, postgresPassword);

  provide('testEnv', {
    ...SETTINGS,
    JWT_SECRET: randomBytes(48).toString('base64url'),
    POSTGRES_HOST: HOST,
    POSTGRES_PORT: String(postgresPort),
    POSTGRES_USER,
    POSTGRES_PASSWORD: postgresPassword,
    POSTGRES_DB,
    REDIS_HOST: HOST,
    REDIS_PORT: String(redis.getMappedPort(6379)),
    KAFKA_BROKERS: `${HOST}:${kafkaPort}`,
    SMTP_HOST: HOST,
    SMTP_PORT: String(mailpit.getMappedPort(1025)),
    MAILPIT_UI_PORT: String(mailpit.getMappedPort(8025)),
  });

  return async () => {
    await Promise.all(
      [postgres, redis, kafka, mailpit].map((container) => container.stop()),
    );
  };
}
```

Shënime:

- **`pg_isready -h 127.0.0.1`, jo `pg_isready` bosh.** Image-i i Postgres-it, në nisjen e parë,
  ngre një server të përkohshëm që dëgjon vetëm në socket-in Unix, ekzekuton init-in, e ndalon dhe
  ngre serverin e vërtetë. `pg_isready` pa `-h` lidhet me socket-in dhe thotë "gati" gjatë serverit
  të përkohshëm, pak para se ai të ndalet, dhe migrimet do të binin në atë dritare. Në TCP serveri
  i përkohshëm nuk dëgjon, ndaj kontrolli thotë "gati" vetëm për serverin e vërtetë. Në zhvillim kjo
  s'ka rëndësi, sepse askush nuk lidhet në sekondën e parë; këtu migrimet lidhen menjëherë.
- **Kafka pret një rresht log-u, jo health check-un e compose-it.** `kafka-broker-api-versions.sh`
  lidhet me `localhost:9092`, merr metadata dhe pastaj ndjek adresën e reklamuar
  `127.0.0.1:<porti i hostit>`, e cila brenda container-it nuk ekziston. Rreshti
  `Kafka Server started` duhet konfirmuar në implementim: Docker Desktop nuk ishte ndezur kur u
  shkrua ky draft.
- **Porti i lirë ka një dritare të vogël gare.** Mes mbylljes së server-it tonë dhe nisjes së
  Kafka-s, një proces tjetër mund ta zërë portin. Nëse ndodh, nisja dështon me zë, jo në heshtje.
- **Image-t janë të dyfishuara me `compose.yaml`.** Një përditësim në njërin vend duhet bërë edhe
  në tjetrin. Leximi i `compose.yaml` nga testet do të kërkonte një parser YAML, dhe
  `DockerComposeEnvironment` i Testcontainers nuk shkon me compose-in tonë: emrat fiks të
  container-ëve dhe portet fikse do të përplaseshin me stack-un e zhvillimit.
- **`Promise.all`:** nëse një container dështon, të tjerët i heq Ryuk kur procesi mbaron.
- Redis-i pa AOF dhe asnjë volume: gjithçka hidhet.
- `resolve('db/migrations')` është relativ ndaj direktorisë së punës, që është `backend/` për çdo
  skript npm, njësoj si `envFilePath: '../.env'` në `AppModule`.

## 3. `backend/test/setup-env.ts` (i ri)

```ts
import { inject } from 'vitest';

// Before a suite imports AppModule, so @nestjs/config prefers these over ../.env.
Object.assign(process.env, inject('testEnv'));
```

`setupFiles` ekzekutohet në procesin e çdo suite-i para se suite-i të importohet. `AppModule`
e thërret `ConfigModule.forRoot()` kur importohet, ndaj rendi është i garantuar.

## 4. `backend/vitest.config.e2e.ts`

```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],

    // The end-to-end suite talks to one real database. Running files in
    // parallel would let them interfere with each other's state.
    fileParallelism: false,

    // Throwaway Postgres, Redis, Kafka and Mailpit, started once per run.
    globalSetup: ['./test/global-setup.ts'],
    setupFiles: ['./test/setup-env.ts'],
  },
});
```

## 5. `backend/test/kafka-global-setup.ts`: fshihet

Topic-et vdesin bashkë me broker-in. Namespace-i `test-<uuid>.` në `createTestApp` mbetet, sepse
brenda një ekzekutimi suite-t e ndajnë broker-in, dhe me `fromBeginning` një suite do të merrte
mesazhet e të tjerëve.

## 6. Komentet që bëhen të rreme

`backend/test/create-test-app.ts`, paragrafi i dytë i komentit të `createTestApp`:

```ts
/**
 * Boots the real application the way `main.ts` does, so end-to-end tests
 * exercise the actual global prefix, body limits, pipe and filter rather than a
 * differently-configured stand-in.
 *
 * Its infrastructure is the throwaway set started by `test/global-setup.ts`.
 */
```

`backend/test/auth-register.e2e-spec.ts`, paralajmërimi zëvendësohet me:

```ts
// Truncates users. The database is this run's throwaway container.
```

`backend/test/auth-login.e2e-spec.ts`, rreshti 6:

```ts
// Truncates the users table.
```

## 7. `README.md`, vetëm seksioni i testeve

Rreshti i tabelës së skripteve:

```md
| `npm run test:e2e` | End-to-end tests. **Needs Docker running**; starts its own Postgres, Redis, Kafka and Mailpit |
```

Paragrafi për `TRUNCATE` dhe për testet *skipped* zëvendësohet me:

```md
The e2e run starts throwaway containers through Testcontainers and never touches
the development database or reads `.env`. If Docker is not running, it fails in
global setup before any test runs.
```

README-ja ka mbetur në Fazën 2 (numërimet 39 dhe 59, "vetëm PostgreSQL në Docker"). Këtu preket
vetëm ajo që ky slice e bën të rreme; një rifreskim i plotë propozohet në mbyllje të fazës.

## 8. Verifikimi, pas miratimit

1. `npm install`, pastaj `npm audit` për zinxhirin e `testcontainers`.
2. `npm run typecheck`, `npm run lint`, `npm test`.
3. `docker compose stop`, pastaj `npm run test:e2e`: 308 jeshile pa infrastrukturën e zhvillimit.
4. `.env` i zhvendosur përkohësisht si `.env.bak`, suite-i përsëri jeshil: provon V4. Kthehet
   menjëherë pas.
5. Baza e zhvillimit e paprekur: numri i rreshtave në `users` të Postgres-it të compose-it, para
   dhe pas një ekzekutimi.
6. `start:dev` dhe `test:e2e` njëkohësisht: të dyja punojnë.
7. `docker ps` gjatë ekzekutimit: portet në `127.0.0.1`, nëse V5 aplikohet. `docker ps -a` pas:
   asnjë container i mbetur.
8. Koha e ekzekutimit, para dhe pas.
9. Prova e kundërt: me Docker të ndalur, ekzekutimi dështon në `globalSetup` me mesazh të qartë, jo
   me 308 *skipped*.

## 9. CLAUDE.md pas slice-it

- **Testing:** "Testcontainers (real PostgreSQL) introduced at the first test that needs the
  database" zëvendësohet me përshkrimin e `test/global-setup.ts`: një set container-ësh për
  ekzekutim, migrime me `knex.migrate.latest()`, env hermetik, asnjë prekje e infrastrukturës së
  zhvillimit.
- **Browser tests:** "Never run them together with `test:e2e`" hiqet, nëse pika 6 e verifikimit e
  provon.
- **After Phase 8, deliberately still open:** "demo data in the dev database is wiped by every
  `test:e2e` run" mbyllet.
- **Phase status:** blloku i Fazës 9 me slice 1 të kryer.
