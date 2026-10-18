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
| 1 | Puna e skadimit | Prodhuesi, worker-i, `expireIfDue` | e shkruar |
| 2 | Kthimi i inventarit | Rendi i bllokimeve, transaksioni | e shkruar |
| 3 | Rikuperimi | Skanimi mbi `(status, expires_at)` | e shkruar |
| 4 | Dështimet | Retries, backoff, dead-letter | e shkruar |
| 5 | Shkallëzimi | Konkurrenca, prioriteti, fikja e qetë | e shkruar |
| 6 | Email-et | Vendim, jo detyrim | **shtyrë** |

**Gjendja:** kodi i slice-ve 1–5 është në pemën e punës, i pa-commit-uar.
`typecheck`, `lint` dhe 48 testet e njësisë jeshile; suita e re e2e
(`test/reservation-expiry.e2e-spec.ts`, 17 teste) pret Docker-in.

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
| Deadlock (`40P01`) | **Po** — `withRetry` i Fazës 4 e mbulon brenda |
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

# Verifikimi i fazës

1. `typecheck`, `typecheck:db`, `lint`, `build` të pastra.
2. Suite-t unit dhe e2e jeshile.
3. **Testi që ka më shumë rëndësi:** fshi punën nga Redis-i me dorë dhe
   konfirmo që rezervimi skadon gjithsesi nga skanimi.
4. `EXPLAIN` mbi query-n e skanimit, me të dhëna të mbjella, që konfirmon
   `reservations_status_expires_at_index`.
5. Rinis Redis-in me punë të vonuara në radhë dhe konfirmo që mbijetojnë — kjo
   justifikon `appendonly yes` të Fazës 5.
6. Ekzekuto `expireIfDue` njëzet herë njëkohësisht mbi të njëjtin rezervim dhe
   konfirmo saktësisht një `true`.

# Çfarë mbetet për Fazën 7

- **Vrima mes commit-it dhe `queue.add`** mbetet e hapur, e mbuluar nga skanimi.
  Outbox-i e mbyll.
- **Ngjarjet e domenit nuk ekzistojnë ende.** `ReservationExpired` ndodh, por
  asgjë nuk e shpall; vetëm gjendja ndryshon.
- **Dublikimi mbetet normal.** Konsumatorët idempotentë janë rregull, jo
  përjashtim.
