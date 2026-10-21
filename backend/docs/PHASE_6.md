# Faza 6 — Punë në sfond

Dokumenti i punës për Fazën 6. Shkruar si leksion, si Fazat 4 dhe 5: slice 0
është kapitulli mësimor pa kod, slice-t 1–6 janë puna.

Faza 3 shkroi `expires_at` dhe indeksin `(status, expires_at)`, pastaj nuk
skadoi asgjë. Ai rresht është **premtim i pambajtur**: një rezervim `PENDING`
sot mban inventarin përgjithmonë. Kjo fazë e mban premtimin.

Spec-u e thotë kërkesën kryesore në një fjali: *"Supozo që punët mund të
ekzekutohen më shumë se një herë. Punët nuk duhet të krijojnë efekte biznesi të
dyfishta."*

## Slice-t

| # | Slice | Çfarë sjell | Gjendja |
| --- | --- | --- | --- |
| 0 | Leksioni | Koha, idempotenca, çfarë dështon | — |
| 1 | Puna e skadimit | Prodhuesi, worker-i, `expireIfDue` | e verifikuar |
| 2 | Kthimi i inventarit | Rendi i bllokimeve, transaksioni | e verifikuar, një test mungon |
| 3 | Rikuperimi | Skanimi mbi `(status, expires_at)` | e verifikuar, një bug i hapur |
| 4 | Dështimet | Retries, backoff, dead-letter | konfigurimi gati, **testet në rishikim** |
| 5 | Shkallëzimi | Konkurrenca, prioriteti, fikja e qetë | konfigurimi gati, **testet në rishikim** |
| 6 | Email-et | Vendim, jo detyrim | **pret vendimin tënd** |

**Gjendja (2026-10-21):** kodi i slice-ve 1 deri në 5 është në pemën e punës, i
pa-commit-uar. Suita e plotë e2e jeshile: 243 / 243 në 19 fajla, përfshirë 18
testet e `test/reservation-expiry.e2e-spec.ts`. Ekzekutimi i parë i saj gjeti
një bug që prishte çdo `POST /reservations`, tani i rregulluar. Gjetjet dhe kodi
i propozuar për çfarë mungon janë te **Rishikimi i 2026-10-21**, para
seksionit të verifikimit.

Fajlat: `src/reservation/reservation-queue.ts`,
`reservation-expiry.processor.ts`, `reservation-expiry.scheduler.ts`,
plus `expireIfDue` / `sweepExpired` / `scheduleExpiry` te
`reservation.service.ts`, radha te `reservation.module.ts`, dhe opsioni
`sweep` te `test/create-test-app.ts`.

---

# Slice 0 — Leksioni

Pa kod.

## 1. Pse një punë në sfond, dhe jo diçka më e thjeshtë

Problemi: një rezervim `PENDING` mban inventarin. Nëse blerësi mbyll shfletuesin
dhe nuk kthehet kurrë, ato bileta janë të ngrira përgjithmonë.

Tri mënyra për ta zgjidhur, dhe pse zgjidhet e treta.

**(a) Skado gjatë leximit.** Kur dikush shikon një tier, kontrollo rezervimet e
skaduara dhe pastroji atëherë. Pa infrastrukturë fare.

Dështon sepse inventari **nuk kthehet derisa dikush të shikojë**. Një koncert me
pak trafik i mban biletat e bllokuara pikërisht kur ka nevojë t'i shesë. Dhe
e kthen një rrugë leximi në rrugë shkrimi, që prish caching-un e Fazës 5.

**(b) Një `cron` që skanon çdo minutë.** E thjeshtë, e parashikueshme.

Punon, dhe në fakt **na duhet gjithsesi** — slice 3 e ndërton pikërisht atë. Por
si zgjidhje e vetme ka një kosto: çdo rezervim pret deri në një minutë shtesë
pas skadimit, dhe skanimi punon edhe kur nuk ka asgjë për të bërë.

**(c) Një punë e vonuar për çdo rezervim.** Planifikohet në çastin e krijimit,
zgjohet saktësisht kur duhet.

Kjo është ajo që ndërtojmë — **plus (b) si rrjetë sigurie**, sepse seksioni 4
shpjegon pse një punë e vonuar mund të mos mbërrijë kurrë.

## 2. Ora gënjen

Kur shkruan `delay: 15 * 60 * 1000`, instinkti thotë "do të ekzekutohet pas 15
minutash". Ajo është e vërtetë vetëm në ditët e mira.

Çfarë ndodh vërtet:

| Rasti | Kur ekzekutohet |
| --- | --- |
| Normal | +15 min |
| Worker-i ishte i fikur 3 orë | +3 orë e 15 min |
| Worker-i vdiq në mes | dy herë |
| Redis-i humbi punën | kurrë |
| Ora e serverit u ndryshua | kushedi |

Ndaj puna **nuk guxon të besojë** që "vonesa mbaroi" do të thotë "është koha".
Ajo duhet ta pyesë bazën e të dhënave, çdo herë.

Kjo është arsyeja pse `expires_at` u shkrua në rresht që në Fazën 3, dhe nuk
llogaritet nga TTL-ja në çastin e leximit: **afati është fakt për rezervimin**,
jo diçka që varet nga konfigurimi i çastit kur e lexon.

## 3. Idempotenca — dhe forma e saj më e fortë

Spec-u thotë: supozo që çdo punë ekzekutohet më shumë se një herë.

Pyetja e saktë **nuk është** "a mund të ekzekutohet dy herë" — mund. Pyetja
është: **çfarë do të ndodhte nëse ekzekutohej dy herë?**

Për skadimin, përgjigjja e gabuar do të ishte:

```ts
// GABIM
const reservation = await repo.findOneBy({ id });
reservation.status = ReservationStatus.Expired;
await repo.save(reservation);
await repo.increment(TicketType, { id: ... }, 'quantityAvailable', reservation.quantity);
```

Dy ekzekutime → inventari kthehet **dy herë**. Biletat shumëzohen. Dhe
`CHECK (quantity_available <= quantity_total)` mund ta kapë... ose jo, nëse mes
tyre u shit diçka tjetër.

Përgjigjja e saktë është **e njëjta formë si Faza 4**:

```sql
UPDATE reservations
   SET status = 'EXPIRED'
 WHERE id = :id
   AND status = 'PENDING'          -- ← kushti që e bën idempotente
   AND expires_at <= now()
```

`affected === 0` do të thotë "dikush tjetër arriti i pari" — mund të ishte një
worker tjetër, mund të ishte vetë përdoruesi duke konfirmuar. Inventari kthehet
**vetëm** nëse `affected === 1`.

> Faza 3 e shkroi rregullin pa e ditur se po përgatiste këtë: *"asnjë kalim nuk
> del nga një gjendje përfundimtare."* Ai rregull është ajo që e bën punën e
> sigurt, dhe `WHERE`-i është ajo që e zbaton.

Kjo quhet **idempotencë nga gjendja**, dhe është forma më e fortë: nuk varet nga
asnjë regjistër i ekzekutimeve, nga asnjë çelës dedup, nga asgjë që mund të
humbasë.

Krahasoje me alternativën: një tabelë `processed_jobs` ku shkruan id-në e çdo
pune të kryer. Ajo punon, por tani ke **një shkrim të dytë** që mund të
dështojë veçmas — dhe je kthyer te problemi që po zgjidhje.

## 4. Katër skenarët që spec-u kërkon shprehimisht

Spec-u i rendit, dhe secili mbulohet nga i njëjti `WHERE`:

| Skenari | Çfarë ndodh |
| --- | --- |
| Ekzekutohet më shumë se një herë | I dyti: `affected = 0`, pa efekt |
| Ekzekutohet vonë | `expires_at <= now()` është ende e vërtetë → skadon normalisht |
| Rezervimi u konfirmua tashmë | `status = 'PENDING'` nuk përputhet → pa efekt |
| Rezervimi u anulua tashmë | Njësoj |

**Një kusht i vetëm `WHERE` mbulon të katër.** Kjo është arsyeja pse ia vlen të
mendosh për idempotencën si pronë e query-së, jo si kod mbrojtës.

## 5. Ku vdes një punë para se të lindë

Prodhimi i punës **duhet të ndodhë pas commit-it**, jo brenda transaksionit:

```ts
const reservation = await this.dataSource.transaction(...);

await this.queue.add('expire-reservation', { reservationId: reservation.id }, ...);
```

Pse jo brenda? Sepse Redis-i **nuk bën rollback bashkë me Postgres-in**. Nëse
transaksioni dështon pas publikimit, mbetet një punë për një rezervim që nuk
ekziston.

Por duke e vënë jashtë hapet vrima tjetër: **nëse procesi vdes mes commit-it dhe
`queue.add`, puna nuk krijohet kurrë.** Rezervimi mban inventarin përjetësisht.

```
commit DB ──╳── queue.add        punë e humbur
queue.add ──╳── commit DB        punë fantazmë
```

**Nuk ka rend që e zgjidh këtë.** Ky është *dual write problem*, dhe fiksi i
vërtetë është **transactional outbox** — Faza 7.

Deri atëherë, zgjedhja është e ndërgjegjshme: **publiko pas commit-it**, sepse
një punë e humbur është më e lehtë të pajtohet se një punë fantazmë. Dhe
pajtimi është skanimi i slice-it 3, që gjen çdo rezervim `PENDING` me afat të
kaluar, pavarësisht nëse ndonjëherë pati punë për të.

## 6. Dështimet, riprovimet dhe backoff

Një punë mund të dështojë për arsye të përkohshme: baza u rinis, lidhja ra,
pool-i ishte plot.

**Exponential backoff** do të thotë: prit 1s, pastaj 2s, pastaj 4s. Jo me
interval fiks, sepse nëse njëqind punë dështojnë njëkohësisht (baza ra), të
gjitha do të riprovonin njëkohësisht dhe do ta rrëzonin prapë sapo të ngrihej.
Rritja eksponenciale i shpërndan.

**Riprovimi këtu është i sigurt falas**, falas sepse puna është idempotente. Kjo
është fitimi i seksionit 3: nuk duhet të pyesësh "a kishte efekt prova e parë" —
nuk ka rëndësi.

**Dead-letter** është ku shkojnë punët që dështuan të gjitha provat. Pyetja e
duhur nuk është "a duhet një DLQ" por **"çfarë bëj me atë që bie brenda"**. Për
skadimin, përgjigjja është e qetë: skanimi i slice-it 3 do ta marrë atë rezervim
në ciklin tjetër. DLQ-ja këtu është **për diagnozë, jo për rikuperim**.

## 7. Konkurrenca lexohet bashkë me pool-in

`concurrency: 50` duket si "50 punë paralelisht". Nuk është.

Çdo punë që prek bazën merr një lidhje nga pool-i, dhe `DB_POOL_MAX=10`. Me
konkurrencë 50, dyzet punë rrinë duke pritur një **lidhje**, jo duke punuar.

Dhe më keq: ato dyzet i hanë lidhjet që u duhen kërkesave HTTP. Një worker me
konkurrencë të lartë mund ta ngadalësojë API-n pa prekur asnjë rresht të
përbashkët.

Faza 4 e mësoi rregullin në kontekst tjetër; këtu vlen njësoj: **numrat e
konkurrencës dhe të pool-it lexohen bashkë ose asnjëri.**

## 8. Fikja e qetë

`Ctrl+C` ndërsa një punë është në fluturim:

- Pa `worker.close()`: procesi vdes në mes të transaksionit. Postgres bën
  rollback, ndaj të dhënat janë të sigurta — por bllokimi i punës te Redis rri
  derisa të skadojë, dhe puna rifillon pa nevojë.
- Me `worker.close()`: worker-i ndalon së marri punë të reja dhe pret atë që ka
  në dorë.

Nest-i ka `enableShutdownHooks()` që nga Faza 0, ndaj `onModuleDestroy` thirret
vërtet. Kjo pjesë është e lidhur; kjo fazë vetëm e përdor.

## 9. Pyetje kontrolli

1. Pse puna nuk guxon të besojë që "vonesa mbaroi" do të thotë "është koha"?
2. Cili rresht i vetëm e bën punën e skadimit idempotente?
3. Pse inventari kthehet vetëm nëse `affected === 1`?
4. Pse `queue.add` rri jashtë transaksionit, dhe çfarë vrime hap kjo?
5. Pse backoff eksponencial dhe jo interval fiks?
6. Pse `concurrency: 50` me `DB_POOL_MAX=10` është zgjedhje e keqe?

---

# Slice 1 — Puna e skadimit

**Çfarë mëson:** se guard-i i Fazës 4 është i njëjti mjet që prodhon idempotencë.

## 1. `expireIfDue` te `reservation.service.ts`

```ts
// Idempotent by state: a second run, a late run, and a run against an already
// confirmed or cancelled reservation all affect zero rows.
async expireIfDue(id: string): Promise<boolean> {
  return this.dataSource.transaction(async (manager) => {
    const { affected } = await manager
      .createQueryBuilder()
      .update(Reservation)
      .set({ status: ReservationStatus.Expired })
      .where('id = :id')
      .andWhere('status = :pending')
      .andWhere('expires_at <= now()')
      .setParameters({ id, pending: ReservationStatus.Pending })
      .execute();

    if (affected === 0) {
      return false;
    }

    const reservation = await manager.findOneByOrFail(Reservation, { id });

    await manager.increment(
      TicketType,
      { id: reservation.ticketTypeId },
      'quantityAvailable',
      reservation.quantity,
    );

    return true;
  });
}
```

**Rendi i bllokimeve:** `reservations` pastaj `ticket_types` — i njëjti si
`cancelForCaller`. Rregulli i Fazës 4 mbahet.

**`affected === 0` kthen `false`, nuk hedh gabim.** Nuk ka ndodhur asgjë e
keqe: dikush tjetër arriti i pari, dhe kjo është sjellje normale, jo dështim.
Një `throw` këtu do të shkaktonte riprovime të padobishme dhe do ta mbushte
DLQ-në me punë që bënë saktësisht atë që duhej.

## 2. Radha dhe prodhuesi

`src/reservation/reservation-queue.ts`:

```ts
export const RESERVATION_QUEUE = 'reservations';
export const EXPIRE_RESERVATION = 'expire-reservation';

export interface ExpireReservationJob {
  reservationId: string;
}
```

Te `createForCaller`, **pas** transaksionit:

```ts
const reservation = await this.dataSource.transaction(async (manager) => { ... });

// Outside the transaction on purpose: Redis does not roll back with Postgres.
// A lost job is recoverable by the sweep; a ghost job is not. Phase 7 removes
// the gap entirely with an outbox.
await this.expiryQueue.add(
  EXPIRE_RESERVATION,
  { reservationId: reservation.id },
  {
    // Deterministic id: a retried request cannot queue the same expiry twice.
    jobId: `expire:${reservation.id}`,
    delay: Math.max(0, reservation.expiresAt.getTime() - Date.now()),
  },
);

return reservation;
```

**`jobId` e ndal dublikimin te prodhimi; kontrolli i gjendjes e ndal te
konsumi.** Të dyja duhen, sepse `removeOnComplete` e harron id-në pas një ore.

## 3. Worker-i

```ts
@Processor(RESERVATION_QUEUE)
export class ReservationExpiryProcessor
  extends WorkerHost
  implements OnModuleDestroy
{
  private readonly logger = new Logger(ReservationExpiryProcessor.name);

  constructor(private readonly reservationService: ReservationService) {
    super();
  }

  // Returns how many reservations this run released, for either job kind: the
  // sweep returns its count, a single expiry returns 1 or 0. One number beats
  // two result shapes.
  async process(job: Job<Partial<ExpireReservationJob>>): Promise<number> {
    if (job.name === SWEEP_EXPIRED) {
      return this.reservationService.sweepExpired();
    }

    if (job.name === EXPIRE_RESERVATION) {
      const { reservationId } = job.data;

      if (reservationId === undefined) {
        throw new Error(`${EXPIRE_RESERVATION} job carries no reservationId`);
      }

      // false is the normal case, not a failure: confirmed, cancelled, or the
      // sweep got there first. Throwing would retry work already done.
      return (await this.reservationService.expireIfDue(reservationId)) ? 1 : 0;
    }

    throw new Error(`Unknown job ${job.name}`);
  }

  // Let an in-flight job finish instead of dying mid-transaction.
  async onModuleDestroy(): Promise<void> {
    await this.worker.close();
  }
}
```

## 4. Teste

- një rezervim skadon pasi kalon `expires_at`, dhe inventari kthehet
- `expireIfDue` i thirrur **dy herë** kthen `true` pastaj `false`, dhe inventari
  kthehet **një herë**
- një rezervim `CONFIRMED` nuk skadon: `false`, inventari i paprekur
- një rezervim `CANCELLED` nuk skadon
- një rezervim që **nuk ka skaduar ende** nuk skadon
- një id që nuk ekziston kthen `false` pa hedhur gabim
- dy thirrje **njëkohësisht** mbi të njëjtin rezervim: saktësisht një `true`

Testi i fundit përdor harness-in `race()` të Fazës 4. Idempotenca nën
konkurrencë është e njëjta pyetje si mbishitja, me të njëjtën përgjigje.

---

# Slice 2 — Kthimi i inventarit

**Çfarë mëson:** se "kthe inventarin" është po aq i rrezikshëm sa "merre".

## 1. Pse rritja nuk ka nevojë për kusht

```ts
await manager.increment(
  TicketType,
  { id: reservation.ticketTypeId },
  'quantityAvailable',
  reservation.quantity,
);
```

Pa `WHERE` mbrojtës, ndryshe nga zbritja. Arsyeja është ajo e Fazës 4,
seksioni 10: **një inkrement nuk ka kufi të poshtëm për të shkelur.** Atomiciteti
i mjafton.

Por ka një kufi **të sipërm**: `CHECK (quantity_available <= quantity_total)`.
Nëse ky inkrement e kalon, ai kufizim bie dhe transaksioni zhbëhet.

A mund të ndodhë? Vetëm nëse inventari kthehet dy herë për të njëjtin rezervim —
dhe ajo është pikërisht gjëja që `WHERE status = 'PENDING'` e ndal. Pra
kufizimi mbetet rrjetë sigurie që nuk duhet të bjerë kurrë nga trafiku.

**Nëse bie, është bug, jo konkurrencë.** Ia vlen të logohet si i tillë.

## 2. Sekuenca e plotë

```
transaksioni fillon
  UPDATE reservations SET status='EXPIRED'
    WHERE id=? AND status='PENDING' AND expires_at<=now()   ← merr bllokimin
  affected = 0  →  kthe false, commit bosh
  affected = 1  →  lexo rreshtin, rrit ticket_types
commit
```

**Leximi vjen pas `UPDATE`-it, jo para.** Pse? Sepse pas `UPDATE`-it e dimë që
e kemi fituar garën dhe rreshti është i bllokuar prej nesh. Një lexim para do të
ishte check-then-act.

## 3. Teste

- inventari rritet saktësisht me `quantity` e rezervimit, jo me 1
- dy rezervime të skaduara mbi të njëjtin tier kthejnë të dyja sasitë
- një skadim i ndjekur nga një rezervim i ri jep të njëjtin numër si në fillim
- SQL i papërpunuar që provon ta çojë `quantity_available` mbi `quantity_total`
  refuzohet nga kufizimi

---

# Slice 3 — Rikuperimi

**Çfarë mëson:** se çdo sistem me dy depo të dhënash ka nevojë për një rrugë
pajtimi.

## 1. Pse duhet, edhe me punët e vonuara

Seksioni 5 i leksionit e tregoi vrimën: nëse procesi vdes mes commit-it dhe
`queue.add`, puna nuk ekziston. Asnjë riprovim nuk e sjell, sepse nuk ka çfarë
të riprovohet.

Skanimi nuk e pyet Redis-in fare. E pyet **burimin e vërtetësisë**:

```sql
SELECT id FROM reservations
 WHERE status = 'PENDING' AND expires_at <= now()
 LIMIT 100
```

Nëse një rezervim është `PENDING` dhe afati ka kaluar, duhet skaduar —
pavarësisht nëse ndonjëherë pati punë për të, pavarësisht se çfarë mendon Redis-i.

> Ky është një parim i përgjithshëm: **kur dy sisteme mund të dalin nga sinkroni,
> duhet një proces që i pyet të dyja dhe beson atë që është autoritet.** Outbox-i
> i Fazës 7 është i njëjti mendim, i zbatuar në çastin e shkrimit në vend se më
> vonë.

## 2. Indeksi që ekziston që nga Faza 3

`reservations_status_expires_at_index` mbi `(status, expires_at)` u shkrua në
Fazën 3 pa e përdorur askush. Ky është query-a për të cilin u krijua: filtron
mbi kolonën e parë dhe krahason mbi të dytën.

`EXPLAIN` i tij shkruhet te seksioni 5, me të dhëna të mbjella — ndryshe
planifikuesi zgjedh skanim sekuencial dhe numri nuk thotë asgjë.

## 3. `sweepExpired`

```ts
async sweepExpired(limit = 100): Promise<number> {
  const due = await this.reservationsRepo.find({
    where: {
      status: ReservationStatus.Pending,
      expiresAt: LessThanOrEqual(new Date()),
    },
    select: { id: true },
    take: limit,
  });

  let expired = 0;

  // One transaction each, not one for all: a single poisoned row must not
  // block every other reservation from being released.
  for (const reservation of due) {
    if (await this.expireIfDue(reservation.id)) {
      expired += 1;
    }
  }

  return expired;
}
```

**`limit` nuk është kozmetikë.** Pa të, një sistem që ka qenë i fikur një javë
do të provonte të skadonte dhjetëra mijëra rezervime në një ekzekutim, duke
mbajtur lidhje dhe bllokime për minuta. Me kufi, puna e radhës e merr tufën
tjetër.

**Një transaksion për rresht**, jo një për të gjitha. Një rresht problematik
nuk duhet të bllokojë lirimin e të tjerëve.

## 4. Puna e përsëritur

```ts
// Fixed id, so a restart re-points the same schedule instead of stacking a
// second one beside it. BullMQ 6 removed `repeat` from JobsOptions.
await this.queue.upsertJobScheduler(
  SWEEP_EXPIRED,
  { pattern: '* * * * *' },
  { name: SWEEP_EXPIRED, data: {}, opts: { priority: SWEEP_PRIORITY } },
);
```

Një herë në minutë. Nëse nuk ka çfarë të bëjë, është një query e indeksuar që
kthen zero rreshta — e lirë.

**Shënim i zbatimit:** drafti i kësaj faze kishte
`repeat: { pattern: ... }` me `jobId`. Ajo formë është pikërisht gabimi që
Faza 5 pagoi për ta mësuar: BullMQ 6 e hoqi `repeat` nga `JobsOptions`, dhe një
`jobId` që ndryshon stakon një orar të re në çdo rinisje.

**Dhe skanimi nuk regjistrohet në teste.** `createTestApp` fitoi opsionin
`sweep`, i fikur si parazgjedhje: një cron që ndryshon rezervime në mes të
testit i kthen të gjitha pohimet në garë. Suitat që duan skanim e thërrasin
`sweepExpired` vetë. I njëjti precedent si `rateLimit` i Fazës 5.

## 5. Teste

- një rezervim i skaduar **pa asnjë punë në radhë** skadon prapë nga skanimi
- skanimi respekton `limit`
- skanimi i ekzekutuar dy herë nuk e kthen inventarin dy herë
- skanimi nuk prek rezervimet që nuk kanë skaduar
- `EXPLAIN` mbi query-n e skanimit përdor
  `reservations_status_expires_at_index`

Testi i parë është arsyeja pse ky slice ekziston: **fshi punën nga Redis-i me
dorë, dhe sistemi prapë rimëkëmbet.**

---

# Slice 4 — Dështimet

**Çfarë mëson:** se "çfarë bëj me punët e dështuara" është pyetje produkti, jo
konfigurimi.

## 1. Konfigurimi

```ts
BullModule.registerQueue({
  name: RESERVATION_QUEUE,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: { age: 3600, count: 1000 },
    // Failures outlive successes: a failed job is the only one worth reading.
    removeOnFail: { age: 86400 },
  },
});
```

**Pesë prova me backoff eksponencial** mbulojnë rreth 30 sekonda dështimesh të
përkohshme — mjaft për një rinisje baze, pak për një defekt të vërtetë.

## 2. Çfarë riprovohet dhe çfarë jo

| Dështimi | Riprovohet? |
| --- | --- |
| Lidhja me bazën ra | **Po** — e përkohshme |
| Pool-i ishte plot | **Po** |
| Deadlock (`40P01`) | **Po**, nga riprovimet e BullMQ. `expireIfDue` nuk përdor `withRetry`, dhe rendi i bllokimeve e bën ciklin të pamundur sot (Rishikimi, gjetja 3) |
| `affected = 0` | **Jo** — nuk është dështim fare |
| Rezervimi nuk ekziston | **Jo** — kthe `false`, mos hidh |
| Kufizim i shkelur | **Jo** — bug, jo garë |

Rreshti i parafundit ka rëndësi: një punë që hedh gabim për një rezervim të
fshirë do të provonte pesë herë dhe do të përfundonte te DLQ-ja, pa asnjë
përfitim. **Mungesa nuk është dështim.**

## 3. Dead-letter, dhe çfarë bëhet me të

BullMQ i mban punët e dështuara në një grup të vetin; nuk duhet tabelë e re.

Pyetja e vërtetë: **çfarë ndodh me rezervimin brenda asaj pune?**

Përgjigjja është e qetë dhe ia vlen të thuhet: **asgjë e veçantë.** Skanimi i
slice-it 3 do ta marrë në ciklin tjetër, sepse ai nuk e pyet Redis-in. DLQ-ja
këtu është **instrument diagnoze, jo rrugë rikuperimi**.

Ky është ndryshimi mes një pune që *mban gjendje* dhe një që *bën një kalim të
sigurt*. E dyta nuk ka nevojë për rikuperim të posaçëm sepse çdo ekzekutim i
ardhshëm e bën të njëjtën gjë.

## 4. Vëzhgueshmëria

Minimumi që ia vlen:

```ts
@OnWorkerEvent('failed')
onFailed(job: Job, error: Error): void {
  this.logger.error(
    `${job.name} ${String(job.id)} failed on attempt ${String(job.attemptsMade)}`,
    error.stack,
  );
}
```

Numri i provës është pjesa e dobishme: një dështim i vetëm në provën 1 është
zhurmë, pesë dështime me radhë janë sinjal.

Metrika të vërteta janë trajtë e Fazës 12.

## 5. Teste

- një punë që hedh një gabim të përkohshëm provohet sërish dhe ia del
- vulat kohore mes provave **rriten** (backoff, jo interval fiks)
- një punë që dështon gjithmonë ndalon pas `attempts` dhe shkon te të dështuarat
- një rezervim i prekur nga një punë e dështuar **skadon prapë nga skanimi**
- `affected = 0` nuk e shënon punën si të dështuar

Testi i parafundit është ai që provon se DLQ-ja nuk është rrugë rikuperimi.

---

# Slice 5 — Shkallëzimi

**Çfarë mëson:** se numrat e konkurrencës nuk lexohen vetëm.

## 1. Konkurrenca

```ts
@Processor(RESERVATION_QUEUE, { concurrency: 5 })
```

**Pesë, jo pesëdhjetë.** `DB_POOL_MAX=10`, dhe ato lidhje ndahen me kërkesat
HTTP. Një worker me konkurrencë 50 do t'i merrte të dhjetat dhe do ta linte
API-n duke pritur — një ndërprerje e shkaktuar nga puna në sfond, pa prekur
asnjë rresht të përbashkët.

Rregulli: **konkurrenca e worker-it plus trafiku i pikut nuk duhet ta kalojë
pool-in.** Nëse duhet më shumë, rritet pool-i me vetëdije, ose worker-i ndahet
në procesin e vet me pool-in e vet — që është bisedë e Fazës 10.

## 2. Prioriteti

```ts
// Lower number = higher priority.
{ priority: 1 }   // expire one reservation: frees inventory, do it now
{ priority: 5 }   // the sweep: catching up, can wait
```

Prioriteti ka kuptim **vetëm kur radha ka mbetje**. Në një sistem që rri bosh,
nuk ndryshon asgjë. Ia vlen të vendoset gjithsesi, sepse dita kur radha mbetet
pas është dita kur nuk ke kohë ta shtosh.

## 3. Fikja e qetë, e provuar

```ts
async onModuleDestroy(): Promise<void> {
  await this.worker.close();
}
```

Testi: nis një punë që pret, thirr `app.close()`, dhe pohoje që puna mbaroi dhe
rreshti u shkrua. Pa `worker.close()` ai test dështon.

## 4. Teste

- konkurrenca kufizohet: me `concurrency: 5`, kurrë më shumë se pesë punë
  njëkohësisht (numëruar nga vetë puna)
- punët me prioritet të lartë dalin para atyre me prioritet të ulët
- `app.close()` pret punën në fluturim
- një punë e vrarë mes transaksionit nuk lë gjysmë pune: rreshti ose ndryshoi
  ose jo, kurrë diçka në mes

---

# Slice 6 — Email-et

**Nuk ka kod derisa të ketë vendim.**

Spec-u i rendit si punë të mundshme: njoftime, email verifikimi, reset
fjalëkalimi. Dhe menjëherë pas: *"Mos shto punë pa arsye biznesi të miratuar."*

## Çfarë mungon vërtet sot

| Veçoria | A ekziston? | Vlerësim |
| --- | --- | --- |
| Reset fjalëkalimi | **Jo** | Boshllëk i vërtetë produkti |
| Verifikim email-i | Jo | Regjistrimi punon pa të; shton friksion |
| Njoftim rezervimi | Jo | Dekorativ derisa të ketë përdorues të vërtetë |

## Rekomandimi: shtyhet, dhe arsyeja është konkrete

Një email kërkon një **ofrues** — SMTP ose API — dhe ofruesi kërkon kredenciale,
një domen të verifikuar, dhe trajtim sekretesh. Të tria janë trajtë e **Fazës 12**,
kur ekziston një VPS dhe secrets të vërteta. Dhe kushti i projektit është që
gjithçka të mbetet falas.

Pa ofrues, e vetmja gjë që mund të ndërtohet sot është një transport që
shkruan në log — që **nuk e provon asgjë** veç asaj që radha funksionon, dhe
atë e provon tashmë puna e skadimit.

**Reset-i i fjalëkalimit është boshllëku i vërtetë**, dhe është veçori auth-i me
sipërfaqe sigurie të vetën: tokena me jetëgjatësi të shkurtër, një përdorim i
vetëm, pa rrjedhje informacioni se cili email ekziston. Ajo meriton të vetën, jo
të hyjë kontrabandë si "një punë në sfond".

Thuaj nëse e do gjithsesi; përndryshe Faza 6 mbyllet me skadimin, që është
shembulli që spec-u vetë e quan kryesor.

---

# Rishikimi i 2026-10-21

Kodi i slice-ve 1 deri në 5 u ekzekutua për herë të parë kundër Postgres-it dhe
Redis-it të vërtetë. Ky seksion mban çfarë doli, dhe kodin e propozuar për çfarë
mungon. **Asnjë nga blloqet më poshtë nuk është ende në `src/` apo `test/`:**
presin miratimin tënd.

## Çfarë u gjet dhe u rregullua tashmë

**BullMQ e refuzonte `jobId`-në.** Ekzekutimi i parë i
`test/reservation-expiry.e2e-spec.ts`: 15 nga 18 ranë, të gjitha te
`POST /reservations` me 500 dhe `Error: Custom Id cannot contain :`. BullMQ 6
(`Job.validateOptions`) e lejon `:` në një id të vetin vetëm në formën e vjetër
me tri pjesë të punëve të përsëritura, sepse `:` ndan segmentet e çelësave në
Redis. `expire:<id>` u bë `expire-<id>`, te shërbimi dhe te testi. Pas kësaj:
18 / 18.

Asnjë nga `typecheck`, `lint`, testet e njësisë apo `build` nuk mund ta kapte:
gabimi lind vetëm kur `queue.add` flet me një Redis të vërtetë. Dhe nuk ishte
gabim testi: në prodhim **çdo** rezervim do të kthente 500.

**Dy rregullime të vogla:** gabimi i shtypit `reservationI` te procesori, dhe
`prettier --write` vetëm mbi fajlat e Fazës 6. `npm run format` do të prekte 24
fajla, shumica jashtë kësaj faze, ndaj nuk u ekzekutua.

## Gjetja 1: `queue.add` pas commit-it, kur dështon ose ngec

`scheduleExpiry` thirret pas commit-it, me qëllim (seksioni 5 i leksionit). Por
kur hedh gabim, rezervimi tashmë ekziston dhe mban inventarin, ndërsa klienti
merr 500. Një klient që riprovon mban tani dy tufa biletash. Bug-u i `jobId`-së
e bëri këtë të dukshëm në çdo kërkesë.

Dhe kur Redis-i ka rënë, `queue.add` nuk hedh gabim fare: **ngec**. Matur: me
`{ host, port }`, forma që përdor `QueueModule`, mbi një port ku nuk dëgjon
askush, `queue.add` ishte ende `pending` pas 10 000 ms. Lidhja e prodhuesit nuk
është bllokuese, ndaj BullMQ nuk ia vendos `maxRetriesPerRequest: null`; merr
parazgjedhjet e ioredis, me offline queue të hapur dhe 20 riprovime për komandë.
Ky është mësimi i Fazës 5, *fail-open pa timeout është ngecje*, këtë herë mbi
rrugën e blerjes.

Propozimi: kufizo pritjen, dhe mos e dështo kërkesën.

```ts
const QUEUE_ADD_TIMEOUT_MS = 1000;

// createForCaller, pas transaksionit:
try {
  await this.scheduleExpiry(reservation);
} catch (error: unknown) {
  // Already committed: a 500 here invites a retry that holds a second batch.
  this.logger.error(
    `Expiry job not queued for reservation ${reservation.id}; the sweep will release it`,
    error instanceof Error ? error.stack : String(error),
  );
}

return reservation;
```

```ts
private async scheduleExpiry(reservation: Reservation): Promise<void> {
  let timer: NodeJS.Timeout | undefined;

  // ioredis holds commands while Redis is down, so add() alone never settles.
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`queue.add timed out after ${QUEUE_ADD_TIMEOUT_MS} ms`)),
      QUEUE_ADD_TIMEOUT_MS,
    );
  });

  try {
    await Promise.race([
      this.expiryQueue.add(
        EXPIRE_RESERVATION,
        { reservationId: reservation.id },
        {
          jobId: `expire-${reservation.id}`,
          delay: Math.max(0, reservation.expiresAt.getTime() - Date.now()),
          priority: EXPIRY_PRIORITY,
        },
      ),
      timedOut,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
```

Plus `Logger` te importet nga `@nestjs/common` dhe
`private readonly logger = new Logger(ReservationService.name);`.

**Pse është e sigurt:** seksioni 5 e ka pranuar tashmë që një punë mund të
humbasë, dhe skanimi i slice-it 3 e pajton. Një `queue.add` i dështuar është
pikërisht ai rast. `Promise.race` i bashkëngjit trajtues edhe `add()`-it, ndaj
një refuzim i vonuar nuk bëhet *unhandled rejection*.

**Pse jo një lidhje me `enableOfflineQueue: false`:** `@nestjs/bullmq` ia jep
`connection`-in e radhës edhe worker-it (`bull.explorer.js`), dhe BullMQ
këshillon kundër `enableOfflineQueue: false` te worker-at. Do të duheshin dy
lidhje, dhe `@Processor` nuk e lexon dot konfigurimin. Më shumë pjesë për të
njëjtin rezultat.

**Kostoja e pranuar:** gjatë një ndërprerjeje, çdo kërkesë lë një komandë në
offline queue derisa të mbarojnë riprovimet. Nëse Redis-i kthehet ndërkohë,
puna shtohet me vonesë, dhe kjo është e padëmshme: `expireIfDue` e pyet bazën.

**Vendim për ty:** krijimi i rezervimit vazhdon kur Redis-i ka rënë
(fail-open), njësoj si cache-i dhe limiter-i i Fazës 5. Rekomandimi im: po.

## Gjetja 2: një rresht i helmuar e ngrin skanimin

Komenti i slice-it 3 premton: *një transaksion për rresht, që një rresht
problematik të mos bllokojë lirimin e të tjerëve.* Kodi nuk e mban premtimin.
Një gabim nga `expireIfDue` del nga cikli `for` dhe ndal gjithë tufën. Meqë
skanimi rendit sipas `expires_at ASC`, i njëjti rresht del i pari në çdo cikël:
skanimi ngec përgjithmonë, dhe pikërisht rezervimet pa punë, ato që vetëm
skanimi i liron, mbeten të ngrira.

Një rresht helmohet kur `increment`-i shkel
`CHECK (quantity_available <= quantity_total)`. Trafiku nuk e bën dot këtë
(slice 2, seksioni 1: nëse bie, është bug), por skanimi ekziston pikërisht për
ditën kur diçka është gabim.

```ts
for (const reservation of due) {
  try {
    if (await this.expireIfDue(reservation.id)) {
      expired += 1;
    }
  } catch (error: unknown) {
    // One bad row must not stop the batch; the next sweep retries it.
    this.logger.error(
      `Could not expire reservation ${reservation.id}`,
      error instanceof Error ? error.stack : String(error),
    );
  }
}
```

**Kostoja:** kur baza bie, çdo rresht logon një gabim dhe puna e skanimit
përfundon "me sukses", pa riprovim nga BullMQ. Pranohet, sepse skanimi tjetër
vjen pas një minute. Dhe nëse 100 rreshta janë të helmuar, ata e mbushin
tufën; kjo duket në log si bug, që është ajo që është.

## Gjetja 3: `withRetry` te tabela e slice-it 4

Tabela thoshte që një deadlock mbulohet *brenda* nga `withRetry`. `expireIfDue`
nuk e përdor. Tabela u korrigjua; rekomandimi është të mos mbështillet.

Arsyeja është rendi i bllokimeve. `expireIfDue` dhe `cancelForCaller` marrin
`reservations` pastaj `ticket_types`. `confirmForCaller` merr `reservations`
pastaj `users`. `createForCaller` merr `ticket_types` dhe vetëm fut një rresht
të ri te `reservations`, pa pritur asnjë rresht ekzistues. Asnjë transaksion nuk
mban `ticket_types` duke pritur një rezervim ekzistues, ndaj cikli nuk formohet.
Nëse ndodh prapë, e mbulojnë riprovimet e BullMQ dhe skanimi i radhës.

## Gjetja 4: një orar skanimi i lënë nga `start:dev` hyn në teste

`upsertJobScheduler` e shkruan orarin në Redis, dhe testet ndajnë të njëjtin
Redis me `npm run start:dev`. Opsioni `sweep: false` vetëm ndalon app-in e
testit ta regjistrojë; një orar që la serveri i zhvillimit vazhdon të prodhojë
një skanim çdo minutë, dhe worker-i i testit e merr. Testet e skanimit pohojnë
numra të saktë, ndaj një skanim që bie mes `backdate()` dhe pohimit i prish.

Matur: `drain(true)` në `beforeEach` **nuk** e ndal. Mbi një radhë prove me
`every: 500`, pas `drain(true)` u ekzekutuan 7 punë në 3 sekonda, dhe orari
mbeti. Sot nuk ka ndodhur ende: `bull:reservations:*` ishte bosh para
ekzekutimit. Do të ndodhë pas `start:dev`-it të parë me këtë kod.

```ts
beforeAll(async () => {
  await boot();
  // sweep: false stops this app registering one; it cannot stop a dev boot's.
  await queue.removeJobScheduler(SWEEP_EXPIRED);
});
```

Serveri i zhvillimit e rishkruan orarin në boot-in e radhës. Dhe një rregull që
vlen që tani: mos e mbaj `start:dev` ndezur gjatë `test:e2e`, sepse worker-i i
tij merr punët e testeve.

## Testet që mungojnë

Të gjitha shkojnë brenda `describe('Reservation expiry (e2e)')` te
`test/reservation-expiry.e2e-spec.ts`, që të përdorin të njëjtat ndihmëse.

### Ndryshimet te ndihmëset

```ts
import {
  EXPIRE_RESERVATION,
  EXPIRY_PRIORITY,
  RESERVATION_QUEUE,
  SWEEP_EXPIRED,
  SWEEP_PRIORITY,
} from '../src/reservation/reservation-queue.js';

// reserve merr një tier opsional, për testet që duan një tier të helmuar.
async function reserve(quantity: number, ticketTypeId = tier): Promise<string> {
  const response = await request(app.getHttpServer())
    .post('/api/v1/reservations')
    .set('Authorization', `Bearer ${buyer.token}`)
    .send({ ticketTypeId, quantity })
    .expect(201);

  return response.body.id;
}

// Runs the job POST /reservations queued now, instead of after the TTL.
async function promoteExpiry(id: string): Promise<void> {
  const job = await queue.getJob(`expire-${id}`);

  if (job === undefined) {
    throw new Error(`No expiry job for ${id}`);
  }

  await job.promote();
}

async function jobStateOf(id: string): Promise<string> {
  return queue.getJobState(`expire-${id}`);
}

// Ceiling down to what is left, so returning any ticket trips the CHECK.
async function poison(tierId: string): Promise<void> {
  await dataSource.query(
    'UPDATE ticket_types SET quantity_total = quantity_available WHERE id = $1',
    [tierId],
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Its own function so the shutdown test can boot a fresh app.
async function boot(): Promise<void> {
  app = await createTestApp();
  dataSource = app.get(DataSource);
  reservations = app.get(ReservationService);
  queue = app.get<Queue>(getQueueToken(RESERVATION_QUEUE));
}

afterEach(() => {
  vi.restoreAllMocks();
});
```

`beforeAll` bëhet ai i gjetjes 4.

### Slice 2: inventari i liruar shitet prapë

Te `describe('inventory returned')`:

```ts
it('can be sold again once released', async () => {
  const small = await publishedTier(10);
  const id = await reserve(10, small);

  await request(app.getHttpServer())
    .post('/api/v1/reservations')
    .set('Authorization', `Bearer ${buyer.token}`)
    .send({ ticketTypeId: small, quantity: 1 })
    .expect(409);

  await backdate(id);
  expect(await reservations.expireIfDue(id)).toBe(true);

  await reserve(10, small);
  expect(await availableOf(small)).toBe(0);
});
```

### Slice 3: gjetja 2

Te `describe('sweepExpired')`. Bie kundër kodit të sotëm, sepse
`sweepExpired` refuzon me `23514`.

```ts
it('releases the rest of the batch when one row fails', async () => {
  const poisoned = await publishedTier(100);
  const bad = await reserve(5, poisoned);
  const good = await reserve(3);

  await backdate(good);
  // Older than `good`, so the sweep meets it first.
  await dataSource.query(
    "UPDATE reservations SET expires_at = now() - interval '2 minutes' WHERE id = $1",
    [bad],
  );
  await poison(poisoned);

  expect(await reservations.sweepExpired()).toBe(1);
  expect(await statusOf(good)).toBe('EXPIRED');
  expect(await statusOf(bad)).toBe('PENDING');
});
```

### Gjetja 1

Te `describe('the queued job')`. Të dy bien kundër kodit të sotëm: i pari me
500, i dyti me timeout, sepse kërkesa pret përgjithmonë.

```ts
it('still creates the reservation when the job cannot be queued', async () => {
  vi.spyOn(queue, 'add').mockRejectedValue(new Error('Connection is closed.'));

  const id = await reserve(2);

  expect(await statusOf(id)).toBe('PENDING');
  expect(await queue.getJob(`expire-${id}`)).toBeUndefined();
});

it('does not wait on a queue.add that never settles', async () => {
  vi.spyOn(queue, 'add').mockReturnValue(new Promise<never>(() => undefined));

  const started = Date.now();
  const id = await reserve(2);

  expect(Date.now() - started).toBeLessThan(3000);
  expect(await statusOf(id)).toBe('PENDING');
});
```

### Slice 4: dështimet

`vi.spyOn` mbi `reservations` punon sepse procesori mban të njëjtën instancë të
`ReservationService`. Testi i dytë përdor konfigurimin e vërtetë, jo një
`attempts` të ulur për test: ai është gjëja që provohet.

```ts
describe('failed jobs', () => {
  it('retries a transient failure and then succeeds', async () => {
    const id = await reserve(4);

    await backdate(id);

    const expire = vi
      .spyOn(reservations, 'expireIfDue')
      .mockRejectedValueOnce(new Error('Connection terminated unexpectedly'));

    await promoteExpiry(id);

    expect(
      await waitUntil(async () => (await jobStateOf(id)) === 'completed'),
    ).toBe(true);
    expect(expire).toHaveBeenCalledTimes(2);
    expect(await statusOf(id)).toBe('EXPIRED');
    expect(await availableOf(tier)).toBe(100);
  });

  // Real defaults, so about 15 s: 1 + 2 + 4 + 8 seconds between five attempts.
  it('backs off, gives up after five attempts, and leaves the rest to the sweep', async () => {
    const id = await reserve(4);

    await backdate(id);

    const calledAt: number[] = [];

    vi.spyOn(reservations, 'expireIfDue').mockImplementation(() => {
      calledAt.push(Date.now());

      return Promise.reject(new Error('Connection terminated unexpectedly'));
    });

    await promoteExpiry(id);

    expect(
      await waitUntil(async () => (await jobStateOf(id)) === 'failed', 25000),
    ).toBe(true);
    expect(calledAt).toHaveLength(5);

    const gaps = calledAt.slice(1).map((at, index) => at - calledAt[index]);

    expect(gaps[0]).toBeGreaterThanOrEqual(900);

    for (let index = 1; index < gaps.length; index += 1) {
      expect(gaps[index]).toBeGreaterThan(gaps[index - 1]);
    }

    // The failed set is for reading; recovery never asks Redis.
    vi.restoreAllMocks();
    expect(await reservations.sweepExpired()).toBe(1);
    expect(await statusOf(id)).toBe('EXPIRED');
  }, 30000);

  it('completes rather than fails when there is nothing to expire', async () => {
    const id = await reserve(4);

    await promoteExpiry(id);

    expect(
      await waitUntil(async () => (await jobStateOf(id)) === 'completed'),
    ).toBe(true);
    expect((await queue.getJob(`expire-${id}`))?.returnvalue).toBe(0);
    expect(await statusOf(id)).toBe('PENDING');
  });
});
```

### Slice 5: shkallëzimi

Testi i prioritetit përdor `addBulk`, që i shton të gjashtat në një `MULTI`:
worker-i i sheh të dy llojet njëkohësisht në radhë. Pa të, secila punë do të
ekzekutohej sapo të mbërrinte dhe rendi nuk do të provonte asgjë.
`worker.pause()` u shmang me qëllim: worker-i mund të jetë duke pritur në
`bzpopmin` kur thirret, dhe testi do të bëhej i paqëndrueshëm.

Testi i fikjes mbyll app-in e suitës në mes të punës dhe ngre një të ri për ta
lexuar rezultatin, ndaj nuk ka kurrë dy worker-a që garojnë për të njëjtën punë.

```ts
describe('scaling', () => {
  it('never runs more than five jobs at once', async () => {
    let inFlight = 0;
    let peak = 0;
    let finished = 0;

    vi.spyOn(reservations, 'expireIfDue').mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await sleep(200);
      inFlight -= 1;
      finished += 1;

      return false;
    });

    await queue.addBulk(
      Array.from({ length: 12 }, () => ({
        name: EXPIRE_RESERVATION,
        data: { reservationId: UNKNOWN_ID },
      })),
    );

    expect(await waitUntil(() => Promise.resolve(finished === 12))).toBe(true);
    // Five, not twelve: the limit is reached and held.
    expect(peak).toBe(5);
  });

  it('runs a single expiry before a waiting sweep', async () => {
    const order: string[] = [];

    vi.spyOn(reservations, 'sweepExpired').mockImplementation(() => {
      order.push('sweep');

      return Promise.resolve(0);
    });
    vi.spyOn(reservations, 'expireIfDue').mockImplementation(() => {
      order.push('expire');

      return Promise.resolve(false);
    });

    await queue.addBulk([
      ...Array.from({ length: 3 }, () => ({
        name: SWEEP_EXPIRED,
        data: {},
        opts: { priority: SWEEP_PRIORITY },
      })),
      ...Array.from({ length: 3 }, () => ({
        name: EXPIRE_RESERVATION,
        data: { reservationId: UNKNOWN_ID },
        opts: { priority: EXPIRY_PRIORITY },
      })),
    ]);

    expect(await waitUntil(() => Promise.resolve(order.length === 6))).toBe(true);
    expect(order).toEqual(['expire', 'expire', 'expire', 'sweep', 'sweep', 'sweep']);
  });

  it('lets the job in flight finish when the app closes', async () => {
    const id = await reserve(4);

    await backdate(id);

    const expireIfDue = reservations.expireIfDue.bind(reservations);
    let started = false;

    vi.spyOn(reservations, 'expireIfDue').mockImplementation(
      async (reservationId) => {
        started = true;
        await sleep(500);

        return expireIfDue(reservationId);
      },
    );

    await promoteExpiry(id);
    expect(await waitUntil(() => Promise.resolve(started))).toBe(true);

    await app.close();
    await boot();

    expect(await statusOf(id)).toBe('EXPIRED');
    expect(await availableOf(tier)).toBe(100);
  });

  // A failure after the status UPDATE must take the UPDATE with it.
  it('leaves no half-expired reservation when the release fails', async () => {
    const poisoned = await publishedTier(100);
    const id = await reserve(5, poisoned);

    await backdate(id);
    await poison(poisoned);

    const failure = await reservations.expireIfDue(id).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(errorCode(failure)).toBe('23514');
    expect(await statusOf(id)).toBe('PENDING');
    expect(await availableOf(poisoned)).toBe(95);
  });
});
```

Testi i fundit nuk e vret procesin vërtet. Provon kufirin e transaksionit:
nëse kthimi i inventarit dështon, edhe `status = 'EXPIRED'` zhbëhet. Një proces i
vrarë është i njëjti rast për Postgres-in, sepse një lidhje e humbur bën
rollback.

## Një pyetje e hapur që e zgjidh vetëm testi i fikjes

`@nestjs/bullmq` i mbyll worker-at vetë, te `onApplicationShutdown`
(`bull.explorer.js`), dhe TypeORM e shkatërron `DataSource`-in në të njëjtën
fazë. Nëse `onModuleDestroy` ynë ka rëndësi varet nga rendi i atyre të dyjave.
Pra testi duhet provuar duke hequr `onModuleDestroy` nga procesori. Nëse bie, ai
rresht e justifikon veten. Nëse kalon, rreshti është i tepërt dhe pohimi i
slice-it 5 (*pa `worker.close()` ai test dështon*) është i gabuar, dhe duhet
korrigjuar.

## Pas miratimit

1. Shkruaj blloqet në `src/` dhe `test/`; `typecheck`, `lint`, unit, e2e.
2. Provo secilin test kundër kodit të prishur: hiq `try/catch`-in e skanimit,
   hiq kufirin e `queue.add`, hiq `onModuleDestroy`, ngri `concurrency` në 50,
   ndërro dy prioritetet. Secili duhet të bjerë, dhe mesazhi i dështimit shkruhet
   këtu.
3. Vendos për slice-in 6.
4. Shkurto blloqet e kodit nga ky dokument, përditëso `CLAUDE.md`, commit.

---

# Verifikimi i fazës

1. `typecheck`, `typecheck:db`, `lint`, `build` të pastra. **U krye
   2026-10-21.**
2. Suite-t unit dhe e2e jeshile. **48 / 48 njësi, 243 / 243 e2e në 19 fajla,
   215 s.** Për testet e reja të rishikimit, pas miratimit.
3. **Testi që ka më shumë rëndësi:** fshi punën nga Redis-i me dorë dhe
   konfirmo që rezervimi skadon gjithsesi nga skanimi. **U krye:**
   `releases a due reservation whose job was lost` e fshin punën me
   `drain(true)`, pohon që nuk ekziston, dhe skanimi e skadon.
4. `EXPLAIN` mbi query-n e skanimit, me të dhëna të mbjella, që konfirmon
   `reservations_status_expires_at_index`. **U krye**, me 3000 rreshta të
   mbjella dhe `ANALYZE`.
5. Rinis Redis-in me punë të vonuara në radhë dhe konfirmo që mbijetojnë, sepse
   kjo justifikon `appendonly yes` të Fazës 5. **U krye:** një punë e vonuar në
   një radhë prove ishte ende `delayed` pas `docker compose restart redis`.
   Kujdes për leximin: para rinisjes u bë `BGREWRITEAOF`, dhe `restart` e ndal
   Redis-in pastër me SIGTERM, që e shkruan AOF-in. Një vrasje e fortë me
   `appendfsync everysec` mund të humbasë deri në një sekondë shkrimesh.
6. Ekzekuto `expireIfDue` njëzet herë njëkohësisht mbi të njëjtin rezervim dhe
   konfirmo saktësisht një `true`. **U krye:**
   `under twenty concurrent runs, exactly one wins`.

# Çfarë mbetet për Fazën 7

- **Vrima mes commit-it dhe `queue.add`** mbetet e hapur, e mbuluar nga skanimi.
  Outbox-i e mbyll.
- **Ngjarjet e domenit nuk ekzistojnë ende.** `ReservationExpired` ndodh, por
  asgjë nuk e shpall; vetëm gjendja ndryshon.
- **Dublikimi mbetet normal.** Konsumatorët idempotentë janë rregull, jo
  përjashtim.
