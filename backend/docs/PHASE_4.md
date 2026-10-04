# Faza 4 — Transaksionet dhe Konkurrenca

Dokumenti i punës për Fazën 4. `CLAUDE.md` mban vendimet e mbyllura; arsyetimi
rri këtu. `backend/docs/PHASE_3.md`, seksioni 11, shkroi me vetëdije bug-un që
kjo fazë e ndreq.

Ky dokument është shkruar **si leksion**, jo si referencë. Slice 0 është kapitulli
mësimor dhe nuk ka kod fare; slice-t 1–6 janë puna, dhe secili hapet me atë që
mëson.

Spec-u e thotë problemin me një fjali: *"Mbetet vetëm një biletë. Shumë
përdorues përpiqen ta rezervojnë njëkohësisht. Sistemi duhet të garantojë që
inventari nuk mund të mbishitet."* Dhe shton një kusht: **mos i zbato të dyja
strategjitë verbërisht** — krahasoji, dhe thuaj ku i takon secilës.

## Slice-t

| # | Slice | Çfarë sjell | Gjendja |
| --- | --- | --- | --- |
| 0 | Leksioni | ACID, izolimi, tri strategjitë | done |
| 1 | Matja | Një garë me Postgres të vërtetë që **provon** mbishitjen | done |
| 2 | Zbritja atomike me kusht | Fiksi. `500` bëhet `409` | done |
| 3 | Pessimistic `FOR UPDATE` | Krahasimi, i matur | done |
| 4 | Optimistic compare-and-swap | Krahasimi, i matur | done |
| 5 | Deadlock, rendi, riprovimi | `withRetry`, rendi i bllokimeve | done |
| 6 | Strategjia përfundimtare | Kohëzgjatja, pool-i, vendimi i shkruar | **numrat mungojnë** |

---

# Slice 0 — Leksioni

Pa kod.

## 1. Skena

Një koncert. Mbetet **një** biletë. Njëzet veta kanë faqen hapur dhe klikojnë
"Blej" brenda të njëjtës sekondë.

Serveri merr njëzet kërkesa. Node-i i përpunon njëkohësisht — kjo është e gjithë
poenta e tij. Secila kërkesë bën të njëjtën gjë: shiko sa bileta ka, dhe nëse ka,
zbrite.

Pyetja nuk është "a do të punojë". Pyetja është: **çfarë ndodh saktësisht kur dy
prej tyre e bëjnë këtë në të njëjtin mikrosekondë?**

Përgjigjja varet nga diçka që nuk duket fare në kod, dhe kjo është arsyeja pse
kjo fazë ekziston.

## 2. Çfarë bën vërtet një transaksion

Në Fazën 3 e shkruam këtë pa e menduar shumë:

```ts
await this.dataSource.transaction(async (manager) => { ... });
```

Një transaksion bën **dy** premtime, dhe ne kemi përfituar vetëm nga i pari.

**Premtimi i parë: ose të gjitha, ose asnjëra.** Nëse zbresim inventarin dhe
pastaj shkrimi i rezervimit dështon, zbritja zhbëhet. Kjo është pjesa që të gjithë
e dinë, dhe Faza 3 e përdori saktë.

**Premtimi i dytë: sikur të ishe vetëm.** Transaksioni yt duhet të sillet sikur
asnjë transaksion tjetër të mos ekzistonte në atë çast.

Ky premtim i dytë është **i pjesshëm**. Nuk është gënjeshtër, por as garanci e
plotë — dhe sa i plotë është, e zgjedh ti me nivelin e izolimit. Gjithë faza
është rreth këtij premtimi.

## 3. ACID, pa fjalor

Katër shkronja, të përkthyera në këtë projekt:

| Shkronja | Në këtë projekt |
| --- | --- |
| **A**tomicity | Një rezervim zbret inventarin **dhe** shkruan rreshtin, ose asnjërën |
| **C**onsistency | `quantity_available` nuk del kurrë nga `[0, quantity_total]`; `credits` nuk shkon nën zero |
| **I**solation | Dy blerës që garojnë për biletën e fundit nuk mund ta shohin të dy si të lirë |
| **D**urability | Një pagesë e konfirmuar mbijeton edhe nëse serveri fiket |

Faza 3 i ka tashmë **A** dhe **D** falas nga `dataSource.transaction`, dhe **C**
nga kufizimet `CHECK`.

**I-ja është e prishura.** Vetëm ajo. E gjithë Faza 4 është një shkronjë.

## 4. Anatomia e një lost update

Ja kodi që shkruan pothuajse kushdo herën e parë:

```ts
const tier = await repo.findOne({ where: { id } });   // lexo
if (tier.quantityAvailable < 1) throw ...;            // vendos
tier.quantityAvailable = tier.quantityAvailable - 1;  // llogarit
await repo.save(tier);                                // shkruaj
```

Duket krejt i arsyeshëm. Lexon, kontrollon, zbret. Ku është problemi?

Problemi është se midis **lexo** dhe **shkruaj** vlera udhëton nga baza e të
dhënave te Node dhe kthehet. Ajo udhëtim zgjat ndoshta një milisekondë. Dhe në
atë milisekondë, gjithçka mund të ndodhë.

Ja vija kohore me dy blerës:

```
koha ──────────────────────────────────────────────────►

Ana:   SELECT → sheh 1
Beni:      SELECT → sheh 1          ← Beni s'e di që Ana po e merr
Ana:   1 - 1 = 0    UPDATE SET available = 0    COMMIT
Beni:                    1 - 1 = 0    UPDATE SET available = 0    COMMIT

Rezultati:  available = 0
            rezervime = 2
            bileta fizike = 1
```

**Të dy lexuan 1. Të dy llogaritën 0. Të dy shkruan 0.** Shkrimi i Anës u
mbishkrua nga ai i Benit — por Beni nuk e mbishkroi një vlerë që nuk e kishte
parë; ai e mbishkroi një vendim që nuk e dinte se ishte marrë.

Ky quhet **lost update** — përditësim i humbur. Dhe vër re çfarë **nuk** ndodhi:
asnjë gabim. Asnjë log. Të dy blerësit morën `201 Created` dhe një biletë në
llogari. Mbishitja u zbulua ditën e koncertit, te dera.

> **Pse është kaq e vështirë ta kapësh?** Sepse me një test manual nuk ndodh
> kurrë. Ti klikon një herë, pret, klikon prapë. Çarja kohore ekziston vetëm nën
> ngarkesë të njëkohshme, dhe kjo është pikërisht dita e lançimit.

## 5. Pse `CHECK` nuk të shpëton këtu

Në Fazën 3 e quajtëm `CHECK (quantity_available >= 0)` "mbrojtjen e fundit". Dhe
është — por jo për këtë.

Ktheju vijës kohore më sipër. Vlera përfundimtare është `0`. A e shkel `0 >= 0`?
**Jo.** Është krejtësisht e ligjshme.

Kufizimi nuk ka si ta dijë që dy transaksione mendonin se po shkruanin të njëjtën
gjë për arsye të ndryshme. Ai sheh një numër, dhe numri është i pranueshëm.

Ky është mësimi i parë i rëndë i fazës: **një kufizim mbron nga vlera të
pavlefshme, jo nga vendime të humbura.**

## 6. Forma e dytë e gabuar — ajo që shkroi Faza 3

Faza 3 shkroi qëllimisht një variant tjetër:

```sql
UPDATE ticket_types
   SET quantity_available = quantity_available - 1
 WHERE id = $1
```

Vër re ndryshimin: **aritmetika ndodh brenda bazës.** Vlera nuk udhëton më te
Node. Kjo e zhduk plotësisht lost update-in.

```
Ana:   UPDATE ... - 1   →  1 bëhet 0    COMMIT
Beni:       UPDATE ... - 1   →  pret ... pastaj 0 bëhet -1   ✗ CHECK
```

Beni nuk e mbishkruan më Anën. Ai pret, pastaj zbret nga vlera **e vërtetë**.
Por nuk ka asnjë kontroll nëse ka bileta, ndaj shkon në `-1`, dhe `CHECK`-u e
ndalon.

| | Lexo-llogarit-shkruaj | Zbritje relative |
| --- | --- | --- |
| Mbishet? | **Po, në heshtje** | Jo |
| Humbësi merr | `201` | `500` |
| `CHECK` aktivizohet | Kurrë | Po |
| Të dhënat mbeten të sakta | **Jo** | Po |

Forma e dytë është **shumë** më e mirë. Të dhënat nuk gënjejnë kurrë. Por
humbësi merr një `500 Internal Server Error` — dhe kjo është gënjeshtër e llojit
tjetër: nuk është faji i serverit, biletat mbaruan. Kjo është informatë biznesi,
jo defekt.

Dhe ka një problem më të thellë: **kontrolli i vërtetë ndodhet te kufizimi.**
Kufizimi duhet të jetë rrjeta e sigurisë, jo shkalla. Nëse një ditë dikush e heq
atë `CHECK` për performancë, mbishitja kthehet pa asnjë paralajmërim.

## 7. Bllokimet e rreshtave: kush e mban çelësin dhe sa gjatë

Që Beni "të presë" më sipër, diçka duhet ta bëjë të presë. Ajo diçka është një
**bllokim rreshti** (row lock).

Rregulli në Postgres është i thjeshtë dhe vlen të mbahet mend:

> Kur një transaksion bën `UPDATE` mbi një rresht, ai merr një bllokim ekskluziv
> mbi atë rresht, dhe **e mban deri në `COMMIT` ose `ROLLBACK`**.

Jo deri në fund të deklaratës. Deri në fund të **transaksionit**.

Mendoje si çelësin e një dhome. Ti e merr kur prek rreshtin, dhe e kthen vetëm
kur del nga transaksioni. Kushdo tjetër që do të prekë atë rresht rri te dera.

Pasoja që rrjedh prej këtej, dhe që është ndoshta rregulli më praktik i gjithë
fazës:

> **Sa gjatë zgjat transaksioni, aq gjatë mbahet bllokimi.**

Prandaj `CLAUDE.md` thotë që brenda një transaksioni nuk bëhen thirrje rrjeti.
Një API e jashtme prej 200 ms brenda transaksionit të rezervimit do të thotë 200
ms gjatë të cilave **askush në botë** nuk blen dot nga ai tier.

Leximet e zakonshme (`SELECT`) nuk bllokojnë dhe nuk bllokohen. Në Postgres,
lexuesit nuk i pengojnë shkruesit dhe shkruesit nuk i pengojnë lexuesit — kjo
është MVCC, dhe është arsyeja pse `GET /events` nuk ngadalësohet fare sa kohë
shitjet janë në kulm.

## 8. Nivelet e izolimit

Këtu mbaron pjesa e përgjithshme dhe fillon Postgres-i konkret.

| Niveli | Foto e të dhënave merret | Kur përplaset një shkrim |
| --- | --- | --- |
| `READ COMMITTED` *(i parazgjedhur)* | në çdo **deklaratë** | pret, pastaj **rivlerëson `WHERE`-in** mbi rreshtin e ri |
| `REPEATABLE READ` | në fillim të **transaksionit** | ndërpritet me `40001 could not serialize access` |
| `SERIALIZABLE` | fillim transaksioni + kontrolle SSI | ndërpritet me `40001` kur zbulon një cikël të rrezikshëm |

**`READ COMMITTED` është i parazgjedhur dhe është ai që përdorim.** Çdo deklaratë
sheh gjendjen e commit-uar në çastin kur nis *ajo deklaratë* — jo transaksioni.

## 9. Rivlerësimi — fakti që mban gjithë fazën

Kjo është pjesa që s'e gjen dot duke lexuar TypeORM, dhe është ajo që e bën
zgjidhjen të punojë.

Kur transaksioni B bën `UPDATE` mbi një rresht që A po e përditëson, B pret. Deri
këtu e prisnim. Por çfarë ndodh **pasi** A bën commit?

B **nuk** vazhdon verbërisht. Postgres e rimerr rreshtin e commit-uar dhe
**rikontrollon kushtin `WHERE` mbi vlerën e re**. Nëse kushti nuk vlen më,
rreshti nuk preket fare.

Mekanizmi quhet `EvalPlanQual`.

Kjo do të thotë që kjo deklaratë:

```sql
UPDATE ticket_types
   SET quantity_available = quantity_available - 1
 WHERE id = $1 AND quantity_available >= 1
```

është **e saktë pa asnjë bllokim të shprehur dhe pa asnjë riprovim**, në nivelin
e parazgjedhur. Beni pret, rilexon `0`, rikontrollon `0 >= 1` → false, dhe nuk
preket asnjë rresht. `affected = 0` do të thotë "mbaruan".

> Kjo është pikërisht ajo që do spec-u kur thotë *"mbështetu te sjellja e
> PostgreSQL-it, jo te supozimet mbi abstraksionet e ORM-së"*. Asgjë te TypeORM
> nuk ta thotë. I njëjti kod mbi MySQL, ose i njëjti kod nën `REPEATABLE READ`,
> sillet ndryshe.

**Asnjë slice nuk e ngre nivelin e izolimit.** `REPEATABLE READ` do ta kthente
çdo rezervim me përplasje në një `40001` që aplikacioni duhet ta riprovojë — më
shumë pjesë lëvizëse për një garanci që `WHERE`-i tashmë e jep. Slice 4 e mat
këtë pohim në vend që ta pranojë.

## 10. Tri strategjitë

### A. Përditësim atomik me kusht

```sql
UPDATE ticket_types
   SET quantity_available = quantity_available - $2
 WHERE id = $1
   AND quantity_available >= $2
```

Një deklaratë. Bllokimi merret brenda `UPDATE`-it dhe mbahet deri te commit.
`affected = 0` do të thotë "mbaruan". Pa riprovim.

### B. Bllokim pesimist

```sql
SELECT * FROM ticket_types WHERE id = $1 FOR UPDATE;   -- merr çelësin tani
-- aplikacioni vendos
UPDATE ticket_types SET quantity_available = $2 WHERE id = $1;
COMMIT;
```

Dy udhëtime. Bllokimi merret te `SELECT`-i dhe mbahet **ndërsa aplikacioni
mendon**, përfshirë kërcimin e rrjetit te Node dhe kthimin.

Quhet "pesimist" sepse supozon se përplasja **do** të ndodhë, ndaj merr çelësin
paraprakisht.

### C. Kontroll optimist

```sql
UPDATE ticket_types
   SET quantity_available = $3
 WHERE id = $1
   AND quantity_available = $2   -- vlera që pashë kur lexova
```

Lexo, vendos, shkruaj vetëm nëse askush nuk e lëvizi. Nëse `affected = 0`, dikush
e lëvizi, ndaj **gjithçka që llogarite është e vjetruar** dhe nis nga e para.

Quhet "optimist" sepse supozon se përplasja **nuk** do të ndodhë, ndaj nuk merr
asnjë çelës dhe merret me pasojat vetëm nëse gabon. `@VersionColumn` i TypeORM-it
është e njëjta ide me një numërues të veçantë.

### Krahasimi

| | A. Me kusht | B. Pesimist | C. Optimist |
| --- | --- | --- | --- |
| Udhëtime për provë | 1 | 2 | 2 |
| Bllokim gjatë mendimit të aplikacionit | jo | **po** | jo |
| Riprovime nën përplasje | asnjë | asnjë | **shumë** |
| I saktë te `READ COMMITTED` | po | po | po |
| Vendime mbi disa rreshta | jo | po | po |

**Parashikimi, që matet te slice-t 2–4:** A fiton për këtë ngarkesë, sepse
vendimi është një krahasim aritmetik mbi një rresht, të cilin baza e bën vetë. B
është ajo që zgjedh kur vendimi ka nevojë për disa rreshta ose për diçka që baza
s'e llogarit dot. C është për përplasje **të rralla** me mendim të gjatë; mbi një
rresht të vetëm të nxehtë degradon, sepse çdo humbës riprovon në të njëjtën luftë.

## 11. Deadlock

Nëse dy transaksione marrin të njëjtët dy rreshta **në rend të kundërt**, secili
pret çelësin që e mban tjetri:

```
A:  merr çelësin e ticket_types  ──► pret çelësin e users
B:  merr çelësin e users         ──► pret çelësin e ticket_types
```

Asnjëri nuk lëviz dot. Kjo është një **deadlock**.

Postgres e zbulon vetë ciklin (pas `deadlock_timeout`, 1 sekondë si parazgjedhje)
dhe **vret njërin** me `40P01 deadlock detected`. Asgjë nuk ngrin përgjithmonë —
por një përdorues e humb kërkesën për një arsye që s'ka të bëjë fare me të.

Zgjidhja nuk është kod i zgjuar. Është **një rend i vetëm, i shkruar diku**: nëse
çdo rrugë i merr rreshtat në të njëjtin rend, cikli nuk formohet dot kurrë.

## 12. Riprovimi — dhe kur është i gabuar

Dy gabime, dhe vetëm dy, janë të sigurta për riprovim:

| Kodi | Kuptimi | Pse është i sigurt |
| --- | --- | --- |
| `40001` | serialization failure | Baza e ndërpreu; asgjë nuk u shkrua |
| `40P01` | deadlock detected | Njësoj — transaksioni u zhbë i plotë |

Të dyja do të thonë "baza dorëzoi në vendin tënd dhe nuk mbeti asnjë gjurmë",
ndaj përsëritja është e sigurt.

Çfarë **nuk** riprovohet kurrë:

- **`409 sold out`** — kjo është përgjigjja e saktë. Riprovimi thjesht djeg një
  lidhje për të marrë të njëjtin `409`.
- **`23505` unique violation** — do ta shkelë prapë.
- **Çdo gabim biznesi** — nuk ndryshon duke e përsëritur.

Dhe një rregull strukturor: **riprovimi rrethon transaksionin, nuk rri brenda
tij.** Një transaksion që mori `40001` është tashmë i vdekur; riprovimi duhet të
hapë një të ri.

## 13. Lidhjet e pool-it

Një detaj i fundit që lidh gjithçka me botën reale.

Një transaksion që **pret** një bllokim e mban të zënë lidhjen e vet të pool-it.
Ai nuk po bën punë, por po zë vend.

Me `DB_POOL_MAX=10`, njëmbëdhjetë blerës të njëkohshëm për një tier do të thotë
se njëri prej tyre pret për një **lidhje** para se të presë për **bllokimin**.

Ky është argumenti për strategjinë A, i thënë në një monedhë tjetër: një deklaratë
e vetme e mban lidhjen për një udhëtim; pesimisti e mban për dy plus kohën e
mendimit. Përgjysmimi i kohës së bllokimit përgjysmon edhe thellësinë e radhës.

Ngritja e `DB_POOL_MAX` **nuk** është zgjidhja. Postgres-i vetë sillet keq mbi
disa qindra lidhje, dhe një pool më i madh se sa baza mund të shërbejë vetëm e
zhvendos radhën. PgBouncer është bisedë e Fazës 11/12.

## 14. Çfarë nuk ndryshon në këtë fazë

- **`CHECK (quantity_available >= 0 AND quantity_available <= quantity_total)`
  mbetet.** Pas kësaj faze nuk duhet të aktivizohet më kurrë nga trafiku — dhe
  pikërisht prandaj rri. Një kufizim që nuk bie kurrë është dëshmia se kodi është
  i saktë. Ditën që bie, diçka e re u shkrua gabim.
- **Pa Redis, pa radhë, pa bllokim të shpërndarë.** Faza 5 e ka Redis-in.
- **Pa thirrje rrjeti brenda transaksioneve.** Seksioni 7 shpjegon pse.

## 15. Pyetje kontrolli

Nëse u përgjigjesh këtyre pa u kthyer lart, leksioni zuri vend:

1. Pse `CHECK (quantity_available >= 0)` **nuk** e kap formën lexo-llogarit-shkruaj?
2. Sa gjatë e mban një `UPDATE` bllokimin e rreshtit?
3. Çfarë bën Postgres-i kur një `UPDATE` i bllokuar zhbllokohet — vazhdon apo rikontrollon?
4. Pse zgjidhja jonë nuk ka nevojë për riprovim?
5. Përse `409` është përgjigje më e mirë se `500` kur mbarojnë biletat?
6. Kur do të zgjidhje optimist në vend të përditësimit me kusht?
7. Çfarë e parandalon një deadlock, dhe pse nuk është kod?

---

# Slice 1 — Matja

**Sjell një test, asnjë kod prodhimi.** Mate bug-un para se ta prekësh.

**Çfarë mëson:** se të dy format e gabuara dështojnë **ndryshe**, dhe se vetëm
njëra mbishet vërtet. Pa këtë matje, fiksi i slice-it 2 është besim; me të, është
provë.

## 1. `backend/test/support/race.ts`

```ts
import type { DataSource, EntityManager } from 'typeorm';

export interface RaceOutcome<T> {
  fulfilled: T[];
  rejected: Error[];
}

// Each attempt gets its own transaction, all in flight at once.
export async function race<T>(
  dataSource: DataSource,
  attempts: number,
  work: (manager: EntityManager, index: number) => Promise<T>,
): Promise<RaceOutcome<T>> {
  const settled = await Promise.allSettled(
    Array.from({ length: attempts }, (_unused, index) =>
      dataSource.transaction((manager) => work(manager, index)),
    ),
  );

  return {
    fulfilled: settled
      .filter((r): r is PromiseFulfilledResult<T> => r.status === 'fulfilled')
      .map((r) => r.value),
    rejected: settled
      .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      .map((r) => r.reason as Error),
  };
}

// Holds `count` transactions open at once so every read happens before any
// write. Deterministic, unlike hoping the scheduler interleaves.
export async function openTransactions(
  dataSource: DataSource,
  count: number,
): Promise<EntityManager[]> {
  const runners = await Promise.all(
    Array.from({ length: count }, async () => {
      const runner = dataSource.createQueryRunner();

      await runner.connect();
      await runner.startTransaction();

      return runner;
    }),
  );

  return runners.map((runner) => runner.manager);
}
```

`openTransactions` zë një lidhje pool-i për çdo transaksion, ndaj `count` duhet të
rrijë mirë nën `DB_POOL_MAX`. Dy mjaftojnë për të provuar një lost update.

**Pse dy transaksione të hapura dhe jo thjesht `Promise.all`?** Sepse me
`Promise.all` shpresojmë që planifikuesi t'i ndërthurë ashtu siç duam. Një test që
varet nga fati është një test që një ditë kalon pa e meritur. Duke i mbajtur të dy
transaksionet hapur, **çdo lexim ndodh para çdo shkrimi**, me siguri.

## 2. `backend/test/concurrency-baseline.e2e-spec.ts`

Fixture: një event i publikuar me një tier, `quantityTotal = 1`.

```ts
// FORM 1 — read, compute, write an absolute value. What most people write.
it('oversells silently: two buyers, one ticket, two reservations', async () => {
  const [a, b] = await openTransactions(dataSource, 2);

  // Both read before either writes.
  const seenByA = await readAvailable(a, tier);
  const seenByB = await readAvailable(b, tier);

  expect(seenByA).toBe(1);
  expect(seenByB).toBe(1); // B never learns that A is about to take it

  await writeAvailable(a, tier, seenByA - 1);
  await commit(a);

  await writeAvailable(b, tier, seenByB - 1);
  await commit(b);

  // 0 >= 0, so the CHECK constraint is perfectly happy.
  await expect(availableOf(tier)).resolves.toBe(0);

  // And two people own the same seat.
  await expect(countReservations(tier)).resolves.toBe('2');
});
```

```ts
// FORM 2 — what Phase 3 actually shipped. Relative decrement, no guard.
it('does not oversell, but fails with 500 instead of 409', async () => {
  const outcome = await race(dataSource, 20, async (manager) =>
    naiveReserve(manager, tier, 1),
  );

  expect(outcome.fulfilled).toHaveLength(1);
  expect(outcome.rejected).toHaveLength(19);

  // Every loser is a constraint violation, not a business decision.
  for (const error of outcome.rejected) {
    expect(error.message).toContain('ticket_types_available_within_total');
  }

  await expect(availableOf(tier)).resolves.toBe(0);
});
```

## 3. Baza e krahasimit që regjistrohet

| Forma | Mbishet? | Humbësi merr | `CHECK`-u aktivizohet |
| --- | --- | --- | --- |
| 1. lexo-llogarit-shkruaj | **Po, në heshtje** | `201` | Jo — `0 >= 0` kalon |
| 2. zbritje relative (Faza 3) | Jo | `500` | Po, 19 herë |
| 3. zbritje me kusht (slice 2) | Jo | `409` | Kurrë |

Forma 1 është shembulli i spec-ut duke dështuar pikërisht siç përshkruhet, dhe
tregon se `CHECK`-u **nuk** e shpëton dot një lost update. Forma 2 tregon
kufizimin duke bërë punën e mbrojtjes së fundit — dhe duke u ngarkuar me një punë
që i takon query-së.

**Ky suite mbetet jeshil përgjithmonë.** Nuk është bug që do ta ndreqim; është
**kontrolli** i eksperimentit. Ditën që forma 1 pushon së mbishituri pa e ndryshuar
ne, diçka tjetër ndryshoi dhe duam ta dimë.

---

# Slice 2 — Zbritja atomike me kusht

**Çfarë mëson:** se vendimi duhet të jetë aty ku janë të dhënat. Gjithë fiksi është
një rresht `AND`.

## 1. `createForCaller` te `reservation.service.ts`

```ts
async createForCaller(
  userId: string,
  dto: CreateReservationDto,
): Promise<Reservation> {
  return this.dataSource.transaction(async (manager) => {
    const ticketType = await manager.findOne(TicketType, {
      where: {
        id: dto.ticketTypeId,
        event: { status: EventStatus.Published },
      },
    });

    if (ticketType === null) {
      throw new NotFoundException(TICKET_TYPE_NOT_FOUND);
    }

    // The guard lives in the WHERE, so Postgres decides under the row lock.
    // affected === 0 is the sold-out answer, not an error.
    const { affected } = await manager
      .createQueryBuilder()
      .update(TicketType)
      .set({ quantityAvailable: () => 'quantity_available - :quantity' })
      .where('id = :id')
      .andWhere('quantity_available >= :quantity')
      .setParameters({ id: ticketType.id, quantity: dto.quantity })
      .execute();

    if (affected === 0) {
      throw new ConflictException('Not enough tickets left');
    }

    return manager.save(
      manager.create(Reservation, {
        userId,
        ticketTypeId: ticketType.id,
        quantity: dto.quantity,
        status: ReservationStatus.Pending,
        expiresAt: new Date(
          Date.now() + this.appConfiguration.reservationTtlMinutes * 60 * 1000,
        ),
      }),
    );
  });
}
```

**Fragmenti i papërpunuar përdor emrin e kolonës, jo të vetisë.**
`quantity_available`, jo `quantityAvailable`. `.set({ prop: () => 'sql' })` e
kalon vargun ashtu siç është — çelësi majtas përkthehet, vargu djathtas jo.
Gabimi jep `column does not exist` në runtime, i padukshëm për typecheck-un.

**`findOne`-i para `UPDATE`-it mbetet**, dhe nuk është check-then-act: ai
përgjigjet *"a ekziston ky tier dhe a është eventi i tij në shitje"*, gjë që nuk
vjetrohet në asnjë mënyrë që të ketë rëndësi — një event nuk ç'publikohet. Vendimi
që **garon** është ai i disponueshmërisë, dhe ai u zhvendos te `WHERE`-i.

## 2. Diferenca kundrejt Fazës 3

```diff
-await manager.decrement(
-  TicketType,
-  { id: ticketType.id },
-  'quantityAvailable',
-  dto.quantity,
-);
+const { affected } = await manager
+  .createQueryBuilder()
+  .update(TicketType)
+  .set({ quantityAvailable: () => 'quantity_available - :quantity' })
+  .where('id = :id')
+  .andWhere('quantity_available >= :quantity')
+  .setParameters({ id: ticketType.id, quantity: dto.quantity })
+  .execute();
+
+if (affected === 0) {
+  throw new ConflictException('Not enough tickets left');
+}
```

Kaq. Kjo është e gjithë Faza 4 në formën e saj më të vogël — dhe pa leksionin
sipër, askush s'e kupton dot pse mjafton.

## 3. Testet që ndryshojnë

Te `reservations.e2e-spec.ts`, regjistrimi i Fazës 3 zëvendësohet:

```diff
-it('oversells into a 500 rather than a 409, and rolls the write back', ...)
+it('refuses the sold-out buyer with 409 and never touches the constraint', ...)
```

```ts
it('gives exactly one winner out of twenty concurrent buyers', async () => {
  const outcome = await race(dataSource, 20, (manager) =>
    reserveThroughService(manager, tier, 1),
  );

  expect(outcome.fulfilled).toHaveLength(1);
  expect(outcome.rejected).toHaveLength(19);

  for (const error of outcome.rejected) {
    expect(error).toBeInstanceOf(ConflictException);
  }

  await expect(availableOf(tier)).resolves.toBe(0);
  await expect(countReservations(tier)).resolves.toBe('1');
});
```

```ts
// 10 tickets, 20 buyers asking for 1 each.
it('sells every ticket and not one more', async () => {
  const outcome = await race(dataSource, 20, (manager) =>
    reserveThroughService(manager, tenTickets, 1),
  );

  expect(outcome.fulfilled).toHaveLength(10);
  expect(outcome.rejected).toHaveLength(10);
  await expect(availableOf(tenTickets)).resolves.toBe(0);
});
```

```ts
// Partial fills are refused whole: 3 left, a request for 5 takes nothing.
it('refuses a request larger than what remains, atomically', async () => {
  await setAvailable(tier, 3);

  await expect(reserve(buyer.token, { ticketTypeId: tier, quantity: 5 }))
    .resolves.toMatchObject({ status: 409 });

  await expect(availableOf(tier)).resolves.toBe(3);
});
```

Testi i fundit ka një mësim brenda: **kërkesa refuzohet e tërë.** Me 3 bileta të
mbetura dhe një kërkesë për 5, nuk shesim 3. Kjo është vendim biznesi, jo teknik —
dikush që do 5 vende bashkë nuk i duhen 3 të ndarë — dhe `AND quantity_available
>= :quantity` e zbaton pa asnjë kod shtesë.

**Testi i kufizimit `CHECK` mbetet.** Tani nuk duhet të aktivizohet më nga trafiku
i aplikacionit, dhe testi me SQL të papërpunuar është ai që vazhdon të provojë se
është ende i armatosur.

---

# Slice 3 — Bllokimi pesimist, i matur

I zbatuar **vetëm në teste**, si krahasimi që kërkon spec-u. Asgjë te `src/` nuk
ndryshon.

**Çfarë mëson:** se "i saktë" dhe "i përshtatshëm" nuk janë e njëjta gjë.

## 1. Zbatimi që krahasohet

```ts
async function pessimisticReserve(
  manager: EntityManager,
  ticketTypeId: string,
  quantity: number,
): Promise<void> {
  // FOR UPDATE on ticket_types only: the join to events must not be locked.
  const ticketType = await manager.findOne(TicketType, {
    where: { id: ticketTypeId },
    lock: { mode: 'pessimistic_write', tables: ['ticket_types'] },
  });

  if (ticketType === null) {
    throw new NotFoundException('Ticket type not found');
  }

  if (ticketType.quantityAvailable < quantity) {
    throw new ConflictException('Not enough tickets left');
  }

  await manager.update(
    TicketType,
    { id: ticketTypeId },
    { quantityAvailable: ticketType.quantityAvailable - quantity },
  );
}
```

Vër re: ky është **pikërisht** kodi lexo-llogarit-shkruaj i seksionit 4 — ai që
mbishet. Dhe tani është i saktë. Ndryshimi i vetëm është `FOR UPDATE`, që e bën
leximin ekskluziv, kështu që askush s'mund të lexojë të njëjtën vlerë ndërkohë.

**`tables: ['ticket_types']` ka rëndësi.** Pa të, TypeORM i ngjit një `FOR UPDATE`
të zhveshur një query-je që bashkon `events`, dhe Postgres përpiqet të bllokojë
edhe rreshtin e eventit — përplasje pa kuptim, dhe gabim i drejtpërdrejtë nëse
bashkimi bëhet ndonjëherë outer join. Opsioni pret emra **tabelash**, jo emra
relacionesh.

## 2. Variante që vlen t'i dish

```ts
lock: { mode: 'pessimistic_write', onLocked: 'nowait' }
// -> 55P03 lock_not_available instead of waiting

lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' }
// -> silently skips locked rows; the right tool for a queue, the wrong one here
```

`skip_locked` është mënyra si u shpërndan **rreshta të ndryshëm** punëtorëve që
garojnë — modeli një-rresht-për-vend që Faza 3 e refuzoi te seksioni 3. Me një
numërues ka vetëm një rresht, ndaj "kapërcimi" i tij do të thotë të mos shesësh
asgjë.

## 3. Çfarë mat krahasimi

I njëjti harness, i njëjti fixture, 20 blerës për 1 biletë:

| | Me kusht (slice 2) | Pesimist |
| --- | --- | --- |
| Deklarata për provë | 1 | 2 |
| Bllokimi merret | brenda `UPDATE` | te `SELECT` |
| Bllokimi lirohet | `COMMIT` | `COMMIT` |
| **Bllokim gjatë një udhëtimi te Node** | jo | **po** |
| Fitues / humbës | 1 / 19 | 1 / 19 |

Të dyja janë të sakta. Ndryshimi është **kohëzgjatja e bllokimit**: pesimisti e
mban rreshtin nga `SELECT`-i deri te commit, dhe ndërkohë fati i rreshtit udhëton
te Node dhe kthehet. Çdo mikrosekondë e asaj kohe është kohë kur asnjë blerës
tjetër nuk e prek dot atë tier.

Numrat e matur shkruhen te seksioni 6, jo këtu.

---

# Slice 4 — Kontrolli optimist, i matur

Gjithashtu vetëm në teste.

**Çfarë mëson:** se një teknikë e mirë mund të jetë zgjedhje e keqe, dhe pse
pikërisht.

## 1. Zbatimi që krahasohet

```ts
async function optimisticReserve(
  manager: EntityManager,
  ticketTypeId: string,
  quantity: number,
): Promise<number> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const ticketType = await manager.findOneByOrFail(TicketType, {
      id: ticketTypeId,
    });

    if (ticketType.quantityAvailable < quantity) {
      throw new ConflictException('Not enough tickets left');
    }

    // Compare-and-swap on the value we read. @VersionColumn is the same idea
    // with a dedicated counter, and needs a migration we do not want.
    const { affected } = await manager
      .createQueryBuilder()
      .update(TicketType)
      .set({ quantityAvailable: ticketType.quantityAvailable - quantity })
      .where('id = :id')
      .andWhere('quantity_available = :seen')
      .setParameters({
        id: ticketTypeId,
        seen: ticketType.quantityAvailable,
      })
      .execute();

    if (affected === 1) {
      return attempt;
    }
    // Somebody moved it. Everything we computed is stale; start over.
  }

  throw new ConflictException('Too much contention, try again');
}
```

## 2. Pse humbet mbi një rresht të vetëm të nxehtë

**Problemi i parë është strukturor.** Çdo provë është transaksion më vete, ndaj
kjo **nuk** mund të rrijë brenda një `dataSource.transaction` — një CAS i zhbërë
do ta ndotte. Vetëm kjo e bën të sikletshme këtu.

**Problemi i dytë është aritmetika.** Njëzet blerës mbi një rresht: një fiton për
raund, ndaj humbësit riluajnë. Puna totale është afërsisht `N + (N-1) + (N-2) + …`,
pra **O(N²)**, dhe me `MAX_ATTEMPTS` të kufizuar shumica e blerësve përfundojnë me
"shumë përplasje" — gabim më i keq se një `409 sold out` i ndershëm, sepse nuk të
thotë nëse ka mbetur ndonjë biletë apo jo.

Testi e regjistron këtë në vend që ta pohojë:

```ts
it('needs many retries, and some buyers exhaust them', async () => {
  const outcome = await race(dataSource, 20, (manager) =>
    optimisticReserve(manager, tenTickets, 1),
  );

  // Winners exist, but several had to go round more than once.
  expect(Math.max(...outcome.fulfilled)).toBeGreaterThan(1);
});
```

## 3. Ku optimisti është përgjigjja e duhur

Jo këtu — por nuk është teknikë e keqe:

- **Përplasje të rralla.** Dy veta rrallë redaktojnë të njëjtin përshkrim eventi.
- **Mendim i gjatë.** Një formular i hapur në shfletues dy minuta; nuk mban dot
  bllokim baze për dy minuta, ndaj kontrolli i versionit në çastin e ruajtjes
  është e vetmja mundësi.
- **Redaktim objektesh të tëra**, ku "ajo që lexova ndryshoi nën mua" është
  konflikt i vërtetë për përdoruesin, që ia vlen t'i raportohet.

`PATCH /events/:id` dhe `PATCH /ticket-types/:id` janë saktësisht kjo formë.
Asnjëri nuk merr kolonë versioni në këtë fazë — askush nuk ka raportuar redaktim
të humbur — por aty do të shkonte. Dhe **redaktimet e kapacitetit prekin
`quantity_available`**, të cilin slice 2 i Fazës 3 e shënoi tashmë si shkrues të
dytë mbi rreshtin e nxehtë.

---

# Slice 5 — Deadlock, rendi dhe riprovimi

**Çfarë mëson:** se disa probleme nuk zgjidhen me kod, por me një marrëveshje.

## 1. Si provokohet një i vërtetë

```ts
it('deadlocks when two transactions take the same rows in opposite order', async () => {
  const [a, b] = await openTransactions(dataSource, 2);

  await a.query('UPDATE ticket_types SET quantity_available = quantity_available WHERE id = $1', [tier]);
  await b.query('UPDATE users SET credits = credits WHERE id = $1', [buyer.id]);

  // Each now wants the row the other holds.
  const aWaits = a.query('UPDATE users SET credits = credits WHERE id = $1', [buyer.id]);
  const bWaits = b.query('UPDATE ticket_types SET quantity_available = quantity_available WHERE id = $1', [tier]);

  const settled = await Promise.allSettled([aWaits, bWaits]);
  const failures = settled.filter((r) => r.status === 'rejected');

  // Postgres breaks the cycle itself: one victim, SQLSTATE 40P01.
  expect(failures).toHaveLength(1);
  expect((failures[0] as PromiseRejectedResult).reason.code).toBe('40P01');
});
```

Vër re `SET quantity_available = quantity_available` — një përditësim që nuk
ndryshon asgjë. Qëllimi është vetëm **të marrë bllokimin**, pa prekur të dhënat.

## 2. Rregulli që e parandalon

**Çdo rrugë i merr rreshtat në të njëjtin rend.** Faza 3 e regjistroi tabelën;
këtu bëhet rregull, jo vëzhgim.

| Rruga | Rendi |
| --- | --- |
| create | `ticket_types` |
| cancel | `reservations` → `ticket_types` |
| confirm | `reservations` → `users` |

Çdo rrugë e re që prek edhe `ticket_types` edhe `users` duhet ta marrë
**`ticket_types` të parin**. Ky është tani rendi i bllokimeve i projektit, i
shkruar që shkruesi i ardhshëm të mos e rizbulojë me kokë.

## 3. `src/database/with-retry.ts`

```ts
import { Logger } from '@nestjs/common';

// 40001 serialization failure, 40P01 deadlock detected. Both mean "the database
// gave up on your behalf and nothing was written", so replaying is safe.
const RETRYABLE = new Set(['40001', '40P01']);

const logger = new Logger('withRetry');

function isRetryable(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    RETRYABLE.has(error.code)
  );
}

export async function withRetry<T>(
  work: () => Promise<T>,
  attempts = 3,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (attempt >= attempts || !isRetryable(error)) {
        throw error;
      }

      logger.warn(`Retrying after ${String(attempt)} attempt(s)`);

      // Jitter, so two victims do not collide again in lockstep.
      await new Promise((resolve) =>
        setTimeout(resolve, Math.random() * 20 * attempt),
      );
    }
  }
}
```

**Jitter-i nuk është dekorim.** Nëse dy viktima presin saktësisht të njëjtën kohë,
ato përplasen prapë njëkohësisht dhe cikli përsëritet. Rastësia i shpërndan.

**`withRetry` rrethon transaksionin, nuk rri brenda tij:**

```ts
return withRetry(() => this.dataSource.transaction(async (manager) => { ... }));
```

## 4. Ku zbatohet

**Askund ende, me vetëdije.** Me `READ COMMITTED` dhe një rend të qëndrueshëm
bllokimesh, as `40001` as `40P01` nuk lindin dot nga rrugët që ka ky projekt.

Helper-i dhe testet e tij dërgohen sepse çasti kur do të duhen është çasti kur do
të shkruhej nën presion — dhe pikërisht atëherë shkruhet bug-u "riprovo një gabim
biznesi".

Teste njësi për të:

- kthen vlerën me sukses në provën e parë
- riprovon një `40001` dhe pastaj ia del
- riprovon një `40P01` dhe pastaj ia del
- **nuk** riprovon një `ConflictException`
- **nuk** riprovon një `23505` unique violation
- dorëzohet pas `attempts` dhe rihedh gabimin e fundit

---

# Slice 6 — Strategjia përfundimtare

**Çfarë mëson:** se një vendim inxhinierik nuk është i mbaruar derisa të jetë i
shkruar, me arsyet e të refuzuarave.

## 1. Vendimi

**`UPDATE` atomik me kusht te `READ COMMITTED`, me `CHECK` si rrjetë sigurie.**

```sql
UPDATE ticket_types
   SET quantity_available = quantity_available - $2
 WHERE id = $1 AND quantity_available >= $2
```

Të refuzuarat, me arsye:

| E refuzuar | Pse |
| --- | --- |
| Pesimist `FOR UPDATE` | I saktë, por e mban rreshtin gjatë një udhëtimi te Node për një vendim që Postgres e merr vetë |
| Optimist CAS | Riprovime O(N²) mbi një rresht të nxehtë; mesazhi i dështimit nuk dallon "mbaruan" nga "të zënë" |
| `REPEATABLE READ` | E kthen përplasjen në `40001` që aplikacioni duhet ta riprovojë, për një garanci që `WHERE`-i e jep tashmë |
| `SERIALIZABLE` | Njësoj, plus kosto SSI, për një krahasim numrash mbi një rresht |

Kreditet e përdorin tashmë të njëjtën formë te `confirmForCaller`:
`WHERE id = :userId AND credits >= :amount`. Dy rreshta të nxehtë, një model i
vetëm.

## 2. Kohëzgjatja e bllokimit

Bllokimi mbahet nga `UPDATE` deri te `COMMIT`, ndaj **gjatësia e transaksionit
është gjatësia e bllokimit.**

- Asnjë HTTP, email apo publikim në radhë brenda një transaksioni.
- Lexo çfarë mundesh **para** `dataSource.transaction`, jo brenda.
- `findOne`-i që validon tierin mund të dilte jashtë transaksionit. Rri brenda
  sepse është kërkim me çelës parësor mbi të njëjtën lidhje, dhe nxjerrja e tij
  fiton mikrosekonda duke ndarë leximin nga shkrimi.

## 3. Përdorimi i lidhjeve

Një transaksion që pret bllokim **e mban** lidhjen e vet të pool-it. Me
`DB_POOL_MAX=10`, njëmbëdhjetë blerës njëkohësisht për një tier do të thotë se
njëri prej tyre pret për një *lidhje* para se të presë për *bllokimin*.

Ky është argumenti për `UPDATE`-in me kusht, i thënë në monedhë tjetër: një
deklaratë e mban lidhjen për një udhëtim, pesimisti për dy plus kohën e mendimit.

Ngritja e `DB_POOL_MAX` nuk është zgjidhja. PgBouncer është bisedë e Fazës 11/12.

## 4. Numrat që shkruhen këtu

Korrektësia u mat; **shpejtësia jo ende.**

| Strategjia | 20 blerës, 1 biletë | 20 blerës, 10 bileta | Mbishitje |
| --- | --- | --- | --- |
| Me kusht | 1 fitues, 19 × `409` | 10 dhe 10 | asnjë |
| Pesimist | 1 fitues, 19 refuzime | 10 dhe 10 | asnjë |
| Optimist | 1 fitues | 10, me riprovime | asnjë |

Të tria janë të sakta — ajo ishte pika e krahasimit. Optimisti u mat duke e
bërë funksionin të kthejë numrin e provës në të cilën ia doli; testi pohon se
më i larti është `> 1`, pra dikush **rishkoi nga e para** — gjë që `UPDATE`-i
me kusht nuk e bën kurrë.

**Koha reale mbetet e pamatur, me vetëdije.** Koha për test (rreth 2.3 s
secili) dominohet nga fixture-i: njëzet regjistrime me argon2id para se të
nisë gara. Hashimi i ngadaltë — i zgjedhur me qëllim në Fazën 1 — e mbyt
sinjalin. Një matës i vërtetë duhet të matë **vetëm** garën, me përdoruesit
e krijuar më parë, dhe ai numer mbetet për t'u shënuar këtu.

Po ashtu për t'u bërë: `EXPLAIN`-i i `UPDATE`-it me kusht që konfirmon index
scan mbi çelësin parësor, dhe një ekzekutim me `DB_LOGGING=true` që tregon
saktesisht **një** `UPDATE` për rezervim.

## 4b. Shkruesi i dytë mbi rreshtin e nxehtë

Fiksi i slice-it 2 mbuloi rrugën e rezervimit. **Nuk mbuloi redaktimin e
kapacitetit**, dhe ajo rrugë ishte ende Forma 1 e plotë: lexo, llogarit, shkruaj
një vlerë absolute, pa transaksion.

```
Organizatori lexon:  total 500, available 420  →  sold = 80
Një blerës rezervon 10:            available 410   (sold është tani 90)
Organizatori shkruan: total 600, available = 600 − 80 = 520
```

Duheshin `510`. Dhjetë bileta të shitura u kthyen në stok, dhe
`CHECK (quantity_available <= quantity_total)` nuk e kap sepse `520 <= 600`
kalon — pikerisht pse kufizimet nuk mbrojnë nga vendime të humbura.

**Fiksi është pesimist, jo `UPDATE` me kusht**, dhe arsyeja është te seksioni 10
i leksionit: vendimi këtu ka nevojë për **dy kolona dhe aritmetikë**
(`sold = total − available`, pastaj `nextTotal − sold`), jo për një krahasim të
vetem që Postgres-i e bën brenda një deklarate. Kjo është saktesisht rasti ku
`FOR UPDATE` është zgjedhja e duhur.

```ts
return this.dataSource.transaction(async (manager) => {
  // Authorization first. This read joins events, and a locking read must
  // not, so the two are deliberately separate queries.
  const scoped = await manager.findOne(TicketType, {
    where: this.scopeFor(id, caller),
  });

  if (scoped === null) {
    throw new NotFoundException(TICKET_TYPE_NOT_FOUND);
  }

  // Then take the row. A buyer can reserve between the two reads, so the
  // arithmetic must run on the locked values, never on the scoped ones.
  const ticketType = await manager.findOne(TicketType, {
    where: { id: scoped.id },
    lock: { mode: 'pessimistic_write' },
  });
  ...
});
```

**Dy lexime, me qëllim.** I pari është autorizimi dhe kalon nëpër `scopeFor`,
që bashkon `events`. Një lexim me `FOR UPDATE` nuk duhet ta bëjë atë bashkim,
ndaj i dyti merr rreshtin vetëm me çelësin parësor. Pronesia nuk ndryshon dot
mes të dyve — asnjë rrugë nuk e lëviz një tier te një event tjetër — ndaj kjo
nuk është check-then-act.

Rendi i bllokimeve mbetet i respektuar: kjo rrugë prek vetëm `ticket_types`.

### Testi i provoi të dyja gjendjet

Testet e reja te `concurrency-strategies.e2e-spec.ts` u ekzekutuan edhe kundërt
kodit të vjetër, për të konfirmuar se e kapin bug-un:

```
× keeps what is already sold when an edit lands mid-drop
    AssertionError: expected 515 to be 510

× never lets the edit invent tickets that were already sold
    AssertionError: expected 42 to be 45
```

Pesë bileta të shitura të kthyera në stok në rastin e parë, tri të humbura në
të dytin. Me fiksin, të dy kalojnë.

## 5. Verifikimi

**Bërë, 2026-10-04.** `typecheck`, `typecheck:db`, `lint`, `build` të pastra.
**48 teste njësi** dhe **202 teste end-to-end** jeshile — nga 39 dhe 184 para
kësaj faze. Fajlat e rinj:

| Fajli | Çfarë mbron |
| --- | --- |
| `test/support/race.ts` | Harness-i: `race`, `openTransactions`, `closeTransactions` |
| `test/concurrency-baseline.e2e-spec.ts` | Grupi i kontrollit — të dy format e gabuara |
| `test/concurrency-strategies.e2e-spec.ts` | Tri strategjitë, plus gara e redaktimit të kapacitetit |
| `test/deadlock.e2e-spec.ts` | Një `40P01` i vërtetë, dhe rendi që e parandalon |
| `src/database/with-retry.spec.ts` | Tetë teste: çfarë riprovohet dhe çfarë jo |

Lista e plotë e kontrolleve:

1. `typecheck`, `typecheck:db`, `lint`, `build` të pastra.
2. Suite-t unit dhe e2e jeshile, përfshirë testin e rishkruar të mbishitjes.
3. Suite-i i bazës ende e demonstron formën 1 duke mbishitur — është kontrolli i
   eksperimentit dhe duhet të vazhdojë të dështojë.
4. `20 blerës / 1 biletë` jep saktësisht 1 × `201` dhe 19 × `409`.
5. `20 blerës / 10 bileta` jep saktësisht 10 dhe 10.
6. `SELECT * FROM ticket_types WHERE quantity_available < 0` nuk kthen asgjë,
   kurrë.
7. Kufizimi `CHECK` nuk shfaqet më kurrë te logu i aplikacionit.
