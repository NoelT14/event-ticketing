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
| 1 | Puna e skadimit | Prodhuesi, worker-i, `expireIfDue` | e kryer |
| 2 | Kthimi i inventarit | Rendi i bllokimeve, transaksioni | e kryer |
| 3 | Rikuperimi | Skanimi mbi `(status, expires_at)` | e kryer |
| 4 | Dështimet | Retries, backoff, dead-letter | e kryer |
| 5 | Shkallëzimi | Konkurrenca, prioriteti, fikja e qetë | e kryer |
| 6 | Email-et | Vendim, jo detyrim | **e lënë e hapur** |

**Gjendja (2026-10-21): Faza 6 është e mbaruar**, me slice-in 6 të lënë të hapur
me vendim të pronarit. Ekzekutimi i parë kundër Redis-it të vërtetë gjeti një bug
që prishte çdo `POST /reservations` dhe katër gjetje të tjera; të gjitha janë te
**Rishikimi i 2026-10-21**, bashkë me provën që çdo test i ri bie kundër kodit
të prishur.

Fajlat: `src/reservation/reservation-queue.ts`,
`reservation-expiry.processor.ts`, `reservation-expiry.scheduler.ts`,
plus `expireIfDue` / `sweepExpired` / `scheduleExpiry` te
`reservation.service.ts`, radha te `reservation.module.ts`, opsioni `sweep` te
`test/create-test-app.ts`, dhe 29 testet e `test/reservation-expiry.e2e-spec.ts`.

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

Një transaksion: `UPDATE ... SET status = 'EXPIRED' WHERE id = ? AND status =
'PENDING' AND expires_at <= now()`, dhe vetëm nëse `affected === 1`, lexo rreshtin
dhe rrit `ticket_types.quantity_available` me `quantity` e tij. Kodi:
`ReservationService.expireIfDue`.

**Rendi i bllokimeve:** `reservations` pastaj `ticket_types` — i njëjti si
`cancelForCaller`. Rregulli i Fazës 4 mbahet.

**`affected === 0` kthen `false`, nuk hedh gabim.** Nuk ka ndodhur asgjë e
keqe: dikush tjetër arriti i pari, dhe kjo është sjellje normale, jo dështim.
Një `throw` këtu do të shkaktonte riprovime të padobishme dhe do ta mbushte
DLQ-në me punë që bënë saktësisht atë që duhej.

## 2. Radha dhe prodhuesi

Emrat te `src/reservation/reservation-queue.ts`. Te `createForCaller`, **pas**
transaksionit, `scheduleExpiry` shton një punë `expire-reservation` me
`jobId: expire-<uuid>`, `delay` deri te `expires_at`, dhe `priority: 1`.

**`jobId` e ndal dublikimin te prodhimi; kontrolli i gjendjes e ndal te
konsumi.** Të dyja duhen, sepse `removeOnComplete` e harron id-në pas një ore.

**Pse `-` dhe jo `:`.** Drafti kishte `expire:<id>`, dhe BullMQ 6 e refuzon `:`
në një id të vetin (Rishikimi, më poshtë): çdo `POST /reservations` kthente 500.

**`queue.add` nuk e dështon kërkesën.** Pritja kufizohet në 1000 ms, dhe një
dështim logohet; skanimi e liron rezervimin. Vendimi dhe matja te gjetja 1 e
Rishikimit.

## 3. Worker-i

`ReservationExpiryProcessor` te `src/reservation/reservation-expiry.processor.ts`.
Një worker për të dy llojet e punëve, dhe kthen një numër: sa rezervime liroi.
Skanimi kthen numrin e vet, një skadim i vetëm `1` ose `0`.

`false` nga `expireIfDue` është rasti normal, jo dështim: u konfirmua, u anulua,
ose skanimi arriti i pari. Një `throw` do të riprovonte punë të kryer.

## 4. Teste

Të gjitha te `describe('expireIfDue')` në `test/reservation-expiry.e2e-spec.ts`,
jeshile:

- një rezervim skadon pasi kalon `expires_at`, dhe inventari kthehet
- `expireIfDue` i thirrur **dy herë** kthen `true` pastaj `false`, dhe inventari
  kthehet **një herë**
- një rezervim `CONFIRMED` nuk skadon: `false`, inventari i paprekur
- një rezervim `CANCELLED` nuk skadon
- një rezervim që **nuk ka skaduar ende** nuk skadon
- një id që nuk ekziston kthen `false` pa hedhur gabim
- **njëzet** thirrje njëkohësisht mbi të njëjtin rezervim: saktësisht një `true`

Idempotenca nën konkurrencë është e njëjta pyetje si mbishitja e Fazës 4, me të
njëjtën përgjigje.

---

# Slice 2 — Kthimi i inventarit

**Çfarë mëson:** se "kthe inventarin" është po aq i rrezikshëm sa "merre".

## 1. Pse rritja nuk ka nevojë për kusht

`manager.increment(TicketType, ..., 'quantityAvailable', reservation.quantity)`,
pa `WHERE` mbrojtës, ndryshe nga zbritja. Arsyeja është ajo e Fazës 4,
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

Te `describe('inventory returned')`, jeshile:

- inventari rritet saktësisht me `quantity` e rezervimit, jo me 1
- dy rezervime të skaduara mbi të njëjtin tier kthejnë të dyja sasitë
- inventari i liruar **shitet prapë**: një tier me 10 shitet i tëri, rezervimi
  tjetër merr 409, skadimi e liron, dhe 10 të reja kalojnë
- SQL i papërpunuar që provon ta çojë `quantity_available` mbi `quantity_total`
  refuzohet nga kufizimi (`23514`)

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

`ReservationService.sweepExpired(limit = 100)`: merr id-të `PENDING` me afat të
kaluar, të renditura sipas `expires_at, id`, dhe thërret `expireIfDue` për secilën.
Një `limit` që nuk është numër i plotë pozitiv refuzohet me `RangeError`.

**`limit` nuk është kozmetikë.** Pa të, një sistem që ka qenë i fikur një javë
do të provonte të skadonte dhjetëra mijëra rezervime në një ekzekutim, duke
mbajtur lidhje dhe bllokime për minuta. Me kufi, puna e radhës e merr tufën
tjetër.

**Një transaksion për rresht**, jo një për të gjitha, **dhe një `try/catch` për
rresht**. Transaksioni i veçantë nuk mjafton vetëm: drafti e kishte, dhe një
gabim prapë dilte nga cikli dhe ndalte tufën (Rishikimi, gjetja 2). Tani gabimi
logohet dhe skanimi vazhdon.

## 4. Puna e përsëritur

`ReservationExpiryScheduler` thërret `upsertJobScheduler(SWEEP_EXPIRED, { pattern:
'* * * * *' }, ...)` me `priority: 5`, nën një id fiks, që një rinisje ta
rishkruajë orarin në vend që të shtojë një të dytë.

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

Dhe orari **hiqet** në fillim të suitës (`removeJobScheduler`), sepse një orar
që la `start:dev` në Redis-in e përbashkët vazhdon të ndizet, dhe `drain(true)`
nuk e ndal (Rishikimi, gjetja 4).

## 5. Teste

Te `describe('sweepExpired')`, jeshile:

- një rezervim i skaduar **pa asnjë punë në radhë** skadon prapë nga skanimi
- skanimi respekton `limit`
- skanimi i ekzekutuar dy herë nuk e kthen inventarin dy herë
- skanimi nuk prek rezervimet që nuk kanë skaduar
- **një rresht i helmuar nuk e ndal tufën**: rreshti i mirë skadon, i helmuari
  mbetet `PENDING`. Ra kundër kodit pa `try/catch` me `23514`.
- `EXPLAIN` mbi query-n e skanimit përdor
  `reservations_status_expires_at_index`, me 3000 rreshta të mbjella

Testi i parë është arsyeja pse ky slice ekziston: **fshi punën nga Redis-i me
dorë, dhe sistemi prapë rimëkëmbet.**

---

# Slice 4 — Dështimet

**Çfarë mëson:** se "çfarë bëj me punët e dështuara" është pyetje produkti, jo
konfigurimi.

## 1. Konfigurimi

Te `reservation.module.ts`, `defaultJobOptions` e radhës `reservations`:
`attempts: 5`, `backoff: { type: 'exponential', delay: 1000 }`,
`removeOnComplete: { age: 3600, count: 1000 }`, dhe `removeOnFail: { age: 86400 }`,
sepse një punë e dështuar është e vetmja që ia vlen të lexohet më vonë.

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

Minimumi që ia vlen: `@OnWorkerEvent('failed')` te procesori logon emrin, id-në
dhe numrin e provës së punës, me stack-un. `job` mund të jetë `undefined` në atë
ngjarje, ndaj trajtohet.

Numri i provës është pjesa e dobishme: një dështim i vetëm në provën 1 është
zhurmë, pesë dështime me radhë janë sinjal.

Metrika të vërteta janë trajtë e Fazës 12.

## 5. Teste

Te `describe('failed jobs')`, jeshile, mbi konfigurimin e vërtetë dhe jo mbi një
`attempts` të ulur për test. `vi.spyOn` mbi `ReservationService` arrin te
worker-i, sepse procesori mban të njëjtën instancë.

- një gabim i përkohshëm provohet sërish dhe ia del: dy thirrje, `completed`
- pesë prova, pastaj `failed`; çdo hapësirë mes provave është **të paktën 1.5
  herë** e mëparshmja; dhe skanimi e liron rezervimin pas kësaj
- `affected = 0` e mbyll punën si `completed` me `returnvalue` `0`, jo `failed`

Testi i dytë zgjat rreth 15 s (1 + 2 + 4 + 8). Kufiri 1.5 herë është me qëllim:
"më e gjatë se e mëparshmja" do ta kalonte edhe një backoff fiks nga fati,
sepse zhurma e kohës mund t'i renditë katër hapësira pothuajse të barabarta.
Dhe pjesa e fundit e tij është ajo që provon se DLQ-ja nuk është rrugë
rikuperimi.

---

# Slice 5 — Shkallëzimi

**Çfarë mëson:** se numrat e konkurrencës nuk lexohen vetëm.

## 1. Konkurrenca

`@Processor(RESERVATION_QUEUE, { concurrency: 5 })`. **Pesë, jo pesëdhjetë.** `DB_POOL_MAX=10`, dhe ato lidhje ndahen me kërkesat
HTTP. Një worker me konkurrencë 50 do t'i merrte të dhjetat dhe do ta linte
API-n duke pritur — një ndërprerje e shkaktuar nga puna në sfond, pa prekur
asnjë rresht të përbashkët.

Rregulli: **konkurrenca e worker-it plus trafiku i pikut nuk duhet ta kalojë
pool-in.** Nëse duhet më shumë, rritet pool-i me vetëdije, ose worker-i ndahet
në procesin e vet me pool-in e vet — që është bisedë e Fazës 10.

## 2. Prioriteti

`EXPIRY_PRIORITY = 1` dhe `SWEEP_PRIORITY = 5`; numri më i ulët del i pari. Një
skadim i vetëm liron inventar tani; skanimi po kap të mbeturat dhe mund të presë.

Prioriteti ka kuptim **vetëm kur radha ka mbetje**. Në një sistem që rri bosh,
nuk ndryshon asgjë. Ia vlen të vendoset gjithsesi, sepse dita kur radha mbetet
pas është dita kur nuk ke kohë ta shtosh.

## 3. Fikja e qetë, e provuar

`onModuleDestroy` te procesori thërret `this.worker.close()`, që ndalon së marri
punë dhe pret atë në dorë.

**Pse duhet, edhe pse `@nestjs/bullmq` i mbyll worker-at vetë.** Ai i mbyll te
`onApplicationShutdown` (`bull.explorer.js`), në të njëjtën fazë ku TypeORM
shkatërron `DataSource`-in. `onModuleDestroy` vjen para asaj faze, ndaj puna
mbaron ndërsa baza është ende e hapur. Provuar: me hook-un e hequr, testi i
fikjes bie me `expected 'PENDING' to be 'EXPIRED'`, domethënë shkrimi i punës
humbi.

## 4. Teste

Te `describe('scaling')`, jeshile:

- kurrë më shumë se pesë punë njëkohësisht, numëruar nga vetë puna mbi 12 punë;
  dhe kulmi është **saktësisht** 5, që provon se kufiri arrihet
- skadimet dalin para skanimeve kur të dy llojet presin bashkë
- `app.close()` pret punën në fluturim, dhe një app i ri e lexon rezultatin
- një dështim pas `UPDATE`-it të statusit e zhbën edhe atë: rezervimi mbetet
  `PENDING`, inventari i paprekur

Testi i prioritetit shton të gjashtat me `addBulk`, në një `MULTI`, që worker-i
t'i shohë të dy llojet njëkohësisht; pa të, secila punë ekzekutohet sapo mbërrin
dhe rendi nuk provon asgjë. `worker.pause()` u shmang: worker-i mund të jetë
duke pritur në `bzpopmin` kur thirret.

Testi i fikjes mbyll app-in e suitës në mes të punës dhe ngre një të ri për të
lexuar, ndaj nuk ka kurrë dy worker-a që garojnë për të njëjtën punë.

Testi i fundit nuk e vret procesin vërtet. Provon kufirin e transaksionit, që
për Postgres-in është i njëjti rast: një lidhje e humbur bën rollback.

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

**Vendimi (2026-10-21): lihet e hapur.** Faza 6 mbyllet me skadimin, që është
shembulli që spec-u vetë e quan kryesor. Email-et nuk janë refuzuar; rikthehen
kur të ketë ofrues, më herët në Fazën 12, dhe reset-i i fjalëkalimit si veçori
auth-i më vete.

---

# Rishikimi i 2026-10-21

Kodi i slice-ve 1 deri në 5 u ekzekutua për herë të parë kundër Postgres-it dhe
Redis-it të vërtetë. Ky seksion mban çfarë doli, çfarë u ndryshua, dhe si u
provua secili ndryshim.

## Bug-u që prishte çdo rezervim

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
kur hidhte gabim, rezervimi tashmë ekzistonte dhe mbante inventarin, ndërsa
klienti merrte 500. Një klient që riprovon mban dy tufa biletash. Bug-u i
`jobId`-së e bëri këtë të dukshëm në çdo kërkesë.

Dhe kur Redis-i ka rënë, `queue.add` nuk hedh gabim fare: **ngec**. Matur: me
`{ host, port }`, forma që përdor `QueueModule`, mbi një port ku nuk dëgjon
askush, `queue.add` ishte ende `pending` pas 10 000 ms. Lidhja e prodhuesit nuk
është bllokuese, ndaj BullMQ nuk ia vendos `maxRetriesPerRequest: null`; merr
parazgjedhjet e ioredis, me offline queue të hapur dhe 20 riprovime për komandë.
Ky është mësimi i Fazës 5, *fail-open pa timeout është ngecje*, këtë herë mbi
rrugën e blerjes.

**Vendimi (2026-10-21): fail-open.** Krijimi i rezervimit vazhdon kur Redis-i ka
rënë, njësoj si cache-i dhe limiter-i i Fazës 5.

**Si:** `scheduleExpiry` e garon `queue.add` me një kohëmatës prej
`QUEUE_ADD_TIMEOUT_MS = 1000`, dhe `createForCaller` e kap dështimin, e logon si
`ERROR` me id-në e rezervimit, dhe kthen rezervimin. `Promise.race` i
bashkëngjit trajtues edhe `add()`-it, ndaj një refuzim i vonuar nuk bëhet
*unhandled rejection*.

**Pse e sigurt:** seksioni 5 e ka pranuar tashmë që një punë mund të humbasë, dhe
skanimi i slice-it 3 e pajton. Një `queue.add` i dështuar është pikërisht ai rast.

**Pse jo një lidhje me `enableOfflineQueue: false`:** `@nestjs/bullmq` ia jep
`connection`-in e radhës edhe worker-it (`bull.explorer.js`), dhe BullMQ
këshillon kundër `enableOfflineQueue: false` te worker-at. Do të duheshin dy
lidhje, dhe `@Processor` nuk e lexon dot konfigurimin. Më shumë pjesë për të
njëjtin rezultat.

**Kostoja e pranuar:** gjatë një ndërprerjeje, çdo kërkesë lë një komandë në
offline queue derisa të mbarojnë riprovimet. Nëse Redis-i kthehet ndërkohë,
puna shtohet me vonesë, dhe kjo është e padëmshme: `expireIfDue` e pyet bazën.

**Provuar** me dy teste te `describe('the queued job')`. Kundër kodit pa
ndryshimin: një `queue.add` që refuzon dha `expected 201 "Created", got 500`,
dhe një `queue.add` që nuk mbaron kurrë e mbajti kërkesën derisa testi ra me
`Test timed out in 5000ms`. Me ndryshimin: 201, brenda 3000 ms.

## Gjetja 2: një rresht i helmuar e ngrinte skanimin

Komenti i slice-it 3 premtonte: *një transaksion për rresht, që një rresht
problematik të mos bllokojë lirimin e të tjerëve.* Kodi nuk e mbante premtimin.
Një gabim nga `expireIfDue` dilte nga cikli `for` dhe ndalte gjithë tufën. Meqë
skanimi rendit sipas `expires_at ASC`, i njëjti rresht dilte i pari në çdo
cikël: skanimi ngecte përgjithmonë, dhe pikërisht rezervimet pa punë, ato që
vetëm skanimi i liron, mbeteshin të ngrira.

Një rresht helmohet kur `increment`-i shkel
`CHECK (quantity_available <= quantity_total)`. Trafiku nuk e bën dot këtë
(slice 2, seksioni 1: nëse bie, është bug), por skanimi ekziston pikërisht për
ditën kur diçka është gabim.

**Si:** një `try/catch` për rresht te `sweepExpired`. Gabimi logohet me id-në
dhe stack-un, dhe cikli vazhdon.

**Kostoja:** kur baza bie, çdo rresht logon një gabim dhe puna e skanimit
përfundon "me sukses", pa riprovim nga BullMQ. Pranohet, sepse skanimi tjetër
vjen pas një minute. Dhe nëse 100 rreshta janë të helmuar, ata e mbushin
tufën; kjo duket në log si bug, që është ajo që është.

**Provuar:** `releases the rest of the batch when one row fails`. Kundër kodit
pa `try/catch` ra me `violates check constraint
"ticket_types_available_within_total"`.

## Gjetja 3: `withRetry` te tabela e slice-it 4

Tabela thoshte që një deadlock mbulohet *brenda* nga `withRetry`. `expireIfDue`
nuk e përdor. Tabela u korrigjua, dhe thirrja nuk u mbështoll.

Arsyeja është rendi i bllokimeve. `expireIfDue` dhe `cancelForCaller` marrin
`reservations` pastaj `ticket_types`. `confirmForCaller` merr `reservations`
pastaj `users`. `createForCaller` merr `ticket_types` dhe vetëm fut një rresht
të ri te `reservations`, pa pritur asnjë rresht ekzistues. Asnjë transaksion nuk
mban `ticket_types` duke pritur një rezervim ekzistues, ndaj cikli nuk formohet.
Nëse ndodh prapë, e mbulojnë riprovimet e BullMQ dhe skanimi i radhës.

## Gjetja 4: një orar skanimi i lënë nga `start:dev` hynte në teste

`upsertJobScheduler` e shkruan orarin në Redis, dhe testet ndajnë të njëjtin
Redis me `npm run start:dev`. Opsioni `sweep: false` vetëm ndalon app-in e
testit ta regjistrojë; një orar që la serveri i zhvillimit vazhdon të prodhojë
një skanim çdo minutë, dhe worker-i i testit e merr. Testet e skanimit pohojnë
numra të saktë, ndaj një skanim që bie mes `backdate()` dhe pohimit i prish.

Matur: `drain(true)` në `beforeEach` **nuk** e ndal. Mbi një radhë prove me
`every: 500`, pas `drain(true)` u ekzekutuan 7 punë në 3 sekonda, dhe orari
mbeti.

**Si:** `beforeAll` i suitës thërret `queue.removeJobScheduler(SWEEP_EXPIRED)`.
Serveri i zhvillimit e rishkruan orarin në boot-in e radhës. Dhe një rregull:
mos e mbaj `start:dev` ndezur gjatë `test:e2e`, sepse worker-i i tij merr punët
e testeve.

Nuk ka test për këtë: rreziku është një garë kohe me një orar që sot nuk
ekziston, dhe mekanizmi është ai që u mat më lart.

## Çdo test i ri, i parë duke rënë

Rregulli i Fazës 4: një test jeshil që askush nuk e ka parë të bjerë nuk provon
asgjë. Secili test i ri u ekzekutua kundër kodit të prishur në mënyrën e vetme
që ruan, dhe fajlat u kthyen bajt për bajt pas çdo prove.

- `try/catch` i skanimit i hequr: `releases the rest of the batch...` ra me
  `23514`
- kufiri dhe `catch`-i i `queue.add` të hequr: dy testet e gjetjes 1 ranë me 500
  dhe me timeout
- `onModuleDestroy` i hequr: `lets the job in flight finish...` ra me
  `expected 'PENDING' to be 'EXPIRED'`
- `concurrency: 50`: `never runs more than five...` ra me `expected 12 to be 5`
- `EXPIRY_PRIORITY = 9`: `runs a single expiry before...` ra me
  `['sweep', 'sweep', 'expire', ...]`
- `attempts: 1`: `retries a transient failure...` ra me timeout, puna nuk
  arriti kurrë `completed`
- `backoff: 'fixed'`: `backs off, gives up...` ra me
  `expected 1031 to be greater than 1570.5`
- `false` i kthyer në gabim te procesori: `completes rather than fails...` ra
  me timeout, sepse puna u riprovua në vend që të mbyllej
- `UPDATE`-i i statusit jashtë transaksionit: `leaves no half-expired...` ra me
  `expected 'EXPIRED' to be 'PENDING'`

Dy prej tyre ranë nga timeout-i i testit dhe jo nga një pohim, sepse `waitUntil`
pret po aq sa testi. Rënia është e vërtetë; mesazhi thjesht është më pak i
qartë.

`can be sold again once released` nuk ka version të prishur të vetin: kthimin e
inventarit e ruajnë tashmë testet e tjera të slice-it 2, dhe ky shton vetëm që
inventari i kthyer është vërtet i shitshëm.

---

# Verifikimi i fazës

1. `typecheck`, `typecheck:db`, `lint`, `build` të pastra. **U krye
   2026-10-21.**
2. Suite-t unit dhe e2e jeshile. **48 / 48 njësi, 254 / 254 e2e në 19 fajla,
   260 s**, mbi kodin përfundimtar, përfshirë 29 testet e skadimit.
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
