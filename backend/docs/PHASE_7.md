# Faza 7 — Ngjarjet dhe Transactional Outbox

Dokumenti i punës për Fazën 7. Shkruar si leksion, si Fazat 4–6.

Faza 6 e la një vrimë hapur me vetëdije: mes `COMMIT`-it dhe `queue.add` ka një
çast ku procesi mund të vdesë dhe puna të mos lindë kurrë. Skanimi i rikuperimit
e mbulon atë për **një** rast. Kjo fazë e mbyll për të gjitha.

Spec-u e thotë problemin drejtpërdrejt: *"Një transaksion i bazës ia del, por
publikimi i një ngjarjeje të jashtme dështon. Sistemi duhet të shmangë humbjen e
heshtur të ngjarjeve të rëndësishme."*

Dhe një kufi: **pa Kafka ende.** Fillimisht ngjarje brenda monolitit, pastaj
outbox-i. Kafka është Faza 8.

## Slice-t

| # | Slice | Çfarë sjell | Gjendja |
| --- | --- | --- | --- |
| 0 | Leksioni | Komanda, ngjarje, dual write, at-least-once | draft |
| 1 | Ngjarjet brenda monolitit | `EventEmitter`, kufijtë e moduleve | draft |
| 2 | Tabela `outbox` | Migrimi 10, indeksi i pjesshëm | draft |
| 3 | Shkrimi në të njëjtin transaksion | Një commit, jo dy | draft |
| 4 | Publikuesi | `SKIP LOCKED`, riprovim, poison | draft |
| 5 | Konsumatorët idempotentë | Dedup, dhe pse duhet gjithsesi | draft |
| 6 | Kufijtë | Rendi, latenca, çfarë nuk garantohet | draft |

---

# Slice 0 — Leksioni

Pa kod.

## 1. Tri gjëra që ngatërrohen me njëra-tjetrën

Spec-u kërkon t'i dallojmë, dhe dallimi nuk është akademik — vendos se kush
mund ta refuzojë diçka.

### Komanda — "bëje këtë"

```
CreateReservation { ticketTypeId, quantity }
```

Në urdhërore. Një marrës. **Mund të refuzohet** — biletat mbaruan, nuk ke
kredite. Dërguesi pret përgjigje dhe i intereson rezultati.

Çdo endpoint `POST` në këtë projekt është një komandë.

### Ngjarje domeni — "kjo ndodhi"

```
ReservationCreated { reservationId, ticketTypeId, quantity, userId }
```

Në të kryer. **Zero ose më shumë dëgjues.** Dhe pjesa kyçe:

> **Një ngjarje nuk refuzohet dot.** Është fakt. Rezervimi tashmë ekziston;
> të thuash "jo" nuk e zhbën.

Ky dallim vendos dizajnin: nëse një dëgjues dështon, ngjarja mbetet e vërtetë.
Prandaj dëgjuesit nuk mund ta ndalojnë veprimin, dhe prandaj dështimi i tyre
duhet trajtuar veçmas.

### Ngjarje integrimi — "kjo ndodhi, dhe të tjerët e dinë"

E njëjta gjë, por **kalon kufirin** e sistemit. Dallimi i vërtetë nuk është
teknik por kontraktual: sapo një sistem tjetër e lexon, forma e saj bëhet
premtim që nuk e ndryshon dot lirisht. Ka version, ka dokumentim, ka pasoja.

Në Fazën 7 të gjitha mbeten **brenda** monolitit. Faza 8 i kalon disa përtej.

### Tabela

| | Komandë | Ngjarje domeni | Ngjarje integrimi |
| --- | --- | --- | --- |
| Koha | urdhërore | e kryer | e kryer |
| Marrës | një | zero ose shumë | të panjohur |
| Refuzohet? | **po** | jo | jo |
| Kufiri | brenda | brenda | **jashtë** |
| Ndryshon lirshëm? | po | po | **jo** |

## 2. Problemi i shkrimit të dyfishtë

Dy sisteme — Postgres dhe Redis — pa transaksion të përbashkët. Duam që të dyja
të ndodhin ose asnjëra. Nuk mundemi.

```
commit DB ──╳── publiko          ngjarje e humbur
publiko ──╳── commit DB          ngjarje për diçka që s'ndodhi
```

**Nuk ka rend i cili e zgjidh.** Kjo është pika që vlen të mbahet mend: nuk
është gabim që ndreqet me kujdes ose me `try/catch`. Është pasojë e të pasurit
dy sisteme.

Faza 6 zgjodhi të parën, me arsye të shkruar: një punë e humbur pajtohet me
skanim, një punë fantazmë jo. Por ajo zgjidhje **shkallëzohet keq** — çdo lloj i
ri ngjarjeje do të kërkonte skanimin e vet.

## 3. Outbox-i e kthen dyshen në një

Ideja është e thjeshtë deri në zhgënjim:

> **Shkruaje ngjarjen në të njëjtën bazë, në të njëjtin transaksion, si
> ndryshimin e gjendjes.**

```
transaksioni fillon
  UPDATE ticket_types ...
  INSERT INTO reservations ...
  INSERT INTO outbox (event_type, payload) VALUES ('ReservationCreated', ...)
commit            ← një commit i vetëm, atomik
```

Tani nuk ka më dy shkrime. Ka një. Nëse transaksioni bën commit, ngjarja
**është** aty. Nëse bën rollback, nuk është. Asnjë çast nuk ekziston ku njëra
ka ndodhur dhe tjetra jo.

Pastaj një proces i veçantë — **relay**, ose publikues — lexon rreshtat e
papublikuar dhe i dërgon jashtë.

```
Transaksioni i biznesit          Relay-i
  gjendja + outbox ──commit──►  [outbox]  ──lexo──► publiko ──► shëno
```

## 4. Çfarë blen, dhe çfarë jo

Kjo është pjesa që spec-u kërkon shprehimisht të shpjegohet.

**Blen: ngjarja nuk humbet kurrë.** Nëse puna u krye, ngjarja ekziston. Kjo është
e tëra, dhe mjafton.

**Nuk blen: exactly-once.** Relay-i mund të publikojë dhe të vdesë para se ta
shënojë. Në rinisje e sheh ende të papublikuar dhe e dërgon prapë.

```
lexo ──► publiko ──╳── shëno         dublikim
lexo ──╳── publiko                   asgjë e humbur, do provohet prapë
```

Ky është i njëjti dual write, i zhvendosur — por tani në anën **e sigurt**: e
keqja më e madhe është një dublikatë, jo një humbje. Dhe një dublikatë trajtohet
nga konsumatori; një humbje jo.

> **Pra at-least-once mbetet.** Outbox-i nuk e zhduk; e bën të vetmen mundësi
> të keqe. Prandaj slice 5 ekziston.

**Nuk blen: rend global.** Ngjarjet e agregatëve të ndryshëm mund të mbërrijnë
në çfarëdo rendi. Brenda një agregati rendi ruhet nëse publikon sipas
sekuencës — dhe ajo kërkon ose një relay të vetëm, ose ndarje sipas
`aggregate_id`.

**Kosto: latencë.** Ngjarja del kur relay-i e lexon, jo kur commit-i ndodh. Me
poll çdo sekondë, latenca është deri në një sekondë. Për njoftime është mirë;
për diçka që duhet të ndodhë menjëherë, outbox-i është mjeti i gabuar.

**Kosto: një tabelë që rritet** dhe një proces më shumë për të mbajtur.

## 5. Pse fillohet brenda monolitit

Spec-u thotë: *"Fillimisht zbato ngjarje brenda monolitit modular aty ku ka
kuptim. Pastaj fut outbox-in."*

Arsyeja është se pjesa e vështirë **nuk është transporti** — është kufiri. Të
pyesësh "cili modul e zotëron këtë fakt, dhe kush ka nevojë ta dijë" është punë
dizajni që nuk ndryshon nëse mesazhi shkon nëpër Kafka apo nëpër një thirrje
funksioni.

Dhe ka një kurth udhëzues: një emitues **sinkron** brenda transaksionit, ku
dëgjuesi përdor të njëjtin `EntityManager`, është krejt transaksional — por
atëherë është thjesht një thirrje funksioni me hapa shtesë. Sapo dëgjuesi prek
diçka jashtë atij transaksioni, problemi kthehet.

> Emituesi brenda procesit nuk e zgjidh dual write-in. Ai vetëm **e bën të
> dukshëm kufirin**, që outbox-i pastaj ta mbrojë.

## 6. Ku `SKIP LOCKED` më në fund i takon

Faza 3, seksioni 3, e refuzoi modelin një-rresht-për-vend. Faza 4 e përmendi
`SKIP LOCKED` dhe tha: *"mënyra si u shpërndan rreshta të ndryshëm punëtorëve
që garojnë — me një numërues ka vetëm një rresht, ndaj kapërcimi i tij do të
thotë të mos shesësh asgjë."*

Këtu ka **shumë** rreshta dhe mund të ketë **shumë** relay. Secili duhet të
marrë një tufë që askush tjetër nuk e ka:

```sql
SELECT * FROM outbox
 WHERE published_at IS NULL
 ORDER BY occurred_at
 FOR UPDATE SKIP LOCKED
 LIMIT 50
```

Pa `SKIP LOCKED`, relay-i i dytë do të **priste** të parin dhe do të punonte
në seri. Me të, merr tufën tjetër dhe punon paralelisht.

Kjo është mënyra si një teknikë e refuzuar në një fazë bëhet e duhura në një
tjetër — jo sepse ndryshoi mendja, por sepse ndryshoi forma e problemit.

## 7. Pyetje kontrolli

1. Pse një ngjarje domeni nuk refuzohet dot?
2. Pse asnjë rend mes "commit" dhe "publiko" nuk e zgjidh problemin?
3. Çfarë bën outbox-i që dy shkrime nuk e bëjnë dot?
4. Pse mbetet at-least-once edhe me outbox?
5. Pse `SKIP LOCKED` është i gabuar te numëruesi dhe i duhur te outbox-i?
6. Çfarë latence shton outbox-i, dhe prej nga vjen?

---

# Slice 1 — Ngjarjet brenda monolitit

**Çfarë mëson:** se kufiri është vendimi, jo transporti.

## 1. Ngjarjet që ekzistojnë vërtet

Spec-u propozon tri. Të treta korrespondojnë me fakte që sistemi tashmë i
prodhon:

| Ngjarja | Kur | Kush ka nevojë ta dijë |
| --- | --- | --- |
| `ReservationCreated` | `createForCaller` ia del | Planifikuesi i skadimit |
| `ReservationExpired` | `expireIfDue` kthen `true` | Njoftimet (Faza 12+) |
| `PaymentCompleted` | `confirmForCaller` ia del | Faturimi, analitika (Faza 8) |

**Vetëm e para ka dëgjues sot.** Dy të tjerat shkruhen sepse janë fakte reale
dhe sepse Faza 8 do t'i marrë — jo sepse dikush i pret.

Kjo është kufiri i rregullit "mos trillo": një ngjarje që përshkruan diçka që
**vërtet ndodh** nuk është shpikje. Një ngjarje `ReservationAbandoned`, që nuk i
korrespondon asnjë kalimi gjendjeje, do të ishte.

## 2. Forma

`src/events/domain-event.ts`:

```ts
export const DomainEvent = {
  ReservationCreated: 'reservation.created',
  ReservationExpired: 'reservation.expired',
  PaymentCompleted: 'payment.completed',
} as const;

export interface ReservationCreatedPayload {
  reservationId: string;
  ticketTypeId: string;
  userId: string;
  quantity: number;
  expiresAt: string;
}

export interface ReservationExpiredPayload {
  reservationId: string;
  ticketTypeId: string;
  quantity: number;
}

export interface PaymentCompletedPayload {
  paymentId: string;
  reservationId: string;
  userId: string;
  amountCredits: number;
}
```

**Payload-i mban id dhe fakte, jo entitete.** Një entitet i serializuar e lidh
ngjarjen me skemën e brendshme; ajo bëhet problem ditën kur shtohet një kolonë.
Datat si varg ISO, sepse JSON nuk ka tip date.

## 3. Dëgjuesi i parë

Planifikimi i skadimit **del nga `ReservationService`** dhe bëhet dëgjues:

```ts
@Injectable()
export class ReservationExpiryScheduler {
  constructor(
    @InjectQueue(RESERVATION_QUEUE) private readonly queue: Queue,
  ) {}

  @OnEvent(DomainEvent.ReservationCreated)
  async scheduleExpiry(payload: ReservationCreatedPayload): Promise<void> {
    await this.queue.add(
      EXPIRE_RESERVATION,
      { reservationId: payload.reservationId },
      {
        jobId: `expire:${payload.reservationId}`,
        delay: Math.max(0, Date.parse(payload.expiresAt) - Date.now()),
      },
    );
  }
}
```

Fitimi nuk është teknik, është pronësi: `ReservationService` ndalon së ditur që
ekziston një radhë. Ai prodhon faktin; dikush tjetër vendos çfarë bëhet me të.

## 4. Çfarë nuk ndreq ky slice

Emetimi ende ndodh **pas commit-it**, ndaj vrima e Fazës 6 mbetet e hapur.

Kjo është me qëllim. Ky slice zhvendos **kufirin**; slice 3 zhvendos
**garancinë**. Të dyja bashkë do të fshihnin se cili problem zgjidhi cila.

## 5. Teste

- `createForCaller` emeton `ReservationCreated` me id-të e sakta
- `expireIfDue` emeton `ReservationExpired` vetëm kur kthen `true`
- `confirmForCaller` emeton `PaymentCompleted`
- një dëgjues që hedh gabim **nuk e rrëzon** veprimin që e prodhoi faktin
- planifikuesi vendos një punë me `delay` dhe `jobId` të saktë

Testi i parafundit është rregulli i leksionit, i provuar: ngjarja është fakt dhe
dëgjuesi nuk e refuzon dot.

---

# Slice 2 — Tabela outbox

**Çfarë mëson:** se një indeks i pjesshëm është i duhuri kur query-a shikon
vetëm një pakicë.

## 1. Migrimi 10

```js
// @ts-check
'use strict';

/** @param {import('knex').Knex} knex */
exports.up = async (knex) => {
  await knex.schema.createTable('outbox', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));

    // Which thing this happened to. No foreign key on purpose: the event
    // outlives the row it describes.
    table.text('aggregate_type').notNullable();
    table.uuid('aggregate_id').notNullable();

    table.text('event_type').notNullable();
    table.jsonb('payload').notNullable();

    table
      .timestamp('occurred_at', { useTz: true })
      .notNullable()
      .defaultTo(knex.fn.now());

    table.timestamp('published_at', { useTz: true }).nullable();
    table.integer('attempts').notNullable().defaultTo(0);
    table.text('last_error').nullable();

    table.index(['aggregate_type', 'aggregate_id'], 'outbox_aggregate_index');
  });

  // Partial index: the relay only ever asks for unpublished rows, and those
  // are a tiny minority. The table grows; this index does not.
  await knex.raw(`
    CREATE INDEX outbox_unpublished_index
        ON outbox (occurred_at)
     WHERE published_at IS NULL
  `);

  await knex.raw(`
    ALTER TABLE outbox
      ADD CONSTRAINT outbox_attempts_non_negative
      CHECK (attempts >= 0)
  `);
};

/** @param {import('knex').Knex} knex */
exports.down = async (knex) => {
  await knex.raw('ALTER TABLE outbox DROP CONSTRAINT outbox_attempts_non_negative');
  await knex.schema.dropTable('outbox');
};
```

## 2. Indeksi i pjesshëm, dhe pse ia vlen

Ky është koncept i ri për projektin, dhe i takon track-ut të bazës.

Një indeks normal mbi `published_at` do të përmbante **çdo** rresht — përfshirë
miliona të publikuara që askush nuk i kërkon më kurrë. Ai rritet bashkë me
tabelën, zë memorie, dhe ngadalëson çdo `INSERT`.

```sql
CREATE INDEX ... ON outbox (occurred_at) WHERE published_at IS NULL
```

Ky përmban **vetëm** rreshtat e papublikuar. Nëse relay-i ecën normalisht, ata
janë disa dhjetëra. Indeksi mbetet i vogël pavarësisht sa rritet tabela, dhe një
rresht del prej tij automatikisht sapo shënohet i publikuar.

Postgres e përdor vetëm kur kushti i query-së **përfshin** kushtin e indeksit —
pra `WHERE published_at IS NULL` duhet të jetë aty fjalë për fjalë. Kjo
verifikohet me `EXPLAIN`, jo besohet.

## 3. Pa foreign key

`aggregate_id` nuk ka FK. Me qëllim.

Një ngjarje është **regjistrim i diçkaje që ndodhi**. Nëse një ditë rreshti që
përshkruan fshihet, ngjarja mbetet e vërtetë — ndodhi. Një FK me `RESTRICT` do
ta bënte fshirjen të pamundur përgjithmonë; me `CASCADE` do të fshinte histori.

Ky është i njëjti arsyetim si `RESTRICT` kudo tjetër, i zbatuar në drejtimin e
kundërt: **mos lidh një fakt me ekzistencën e vazhdueshme të subjektit të tij.**

## 4. Pastrimi

Tabela rritet pa kufi. Rreshtat e publikuar nuk kanë vlerë pas disa ditësh.

Një punë e përsëritur e Fazës 6:

```sql
DELETE FROM outbox
 WHERE published_at IS NOT NULL
   AND published_at < now() - interval '7 days'
```

Shtatë ditë mjaftojnë për diagnozë dhe janë nën kufijtë e ruajtjes së çdo gjëje
tjetër këtu. Pa këtë, tabela bëhet problemi i ditës që askush nuk e pret.

## 5. Verifikimi

- `\d outbox`: të dy indekset, kufizimi, dhe **mungesa** e FK-ve
- `EXPLAIN` mbi query-n e relay-t përdor `outbox_unpublished_index`
- `EXPLAIN` mbi të njëjtën query **pa** `WHERE published_at IS NULL` **nuk** e
  përdor — kjo e provon se indeksi është vërtet i pjesshëm
- `db:down` pastaj `db:up`

---

# Slice 3 — Shkrimi në të njëjtin transaksion

**Çfarë mëson:** se gjithë fiksi është një `INSERT` në vendin e duhur.

## 1. Shkruesi

`src/outbox/outbox.service.ts`:

```ts
@Injectable()
export class OutboxService {
  // Takes a manager, never a repository: the whole point is that this INSERT
  // joins the caller's transaction.
  async record(
    manager: EntityManager,
    event: {
      aggregateType: string;
      aggregateId: string;
      eventType: string;
      payload: Record<string, unknown>;
    },
  ): Promise<void> {
    await manager.insert(OutboxEvent, {
      aggregateType: event.aggregateType,
      aggregateId: event.aggregateId,
      eventType: event.eventType,
      payload: event.payload,
    });
  }
}
```

**Nënshkrimi është dizajni.** Duke marrë `EntityManager` si argument të parë,
është e pamundur ta thërrasësh jashtë një transaksioni pa e vënë re. Një version
që injekton repository-n e vet do të dukej njësoj dhe do të ishte i gabuar.

## 2. Thirrja

Te `createForCaller`, brenda transaksionit ekzistues:

```ts
return this.dataSource.transaction(async (manager) => {
  // ... conditional decrement, affected check ...

  const reservation = await manager.save(manager.create(Reservation, { ... }));

  // Same transaction. One commit decides both.
  await this.outbox.record(manager, {
    aggregateType: 'reservation',
    aggregateId: reservation.id,
    eventType: DomainEvent.ReservationCreated,
    payload: {
      reservationId: reservation.id,
      ticketTypeId: reservation.ticketTypeId,
      userId: reservation.userId,
      quantity: reservation.quantity,
      expiresAt: reservation.expiresAt.toISOString(),
    },
  });

  return reservation;
});
```

Dhe **emetimi pas commit-it hiqet.** Ai ishte vrima.

## 3. Diferenca

```diff
 const reservation = await this.dataSource.transaction(async (manager) => {
   ...
+  await this.outbox.record(manager, { ... });
   return reservation;
 });
-
-await this.eventEmitter.emitAsync(DomainEvent.ReservationCreated, payload);
```

Kaq. Një rresht brenda, një rresht jashtë i hequr — dhe klasa e humbjes së
ngjarjeve zhduket.

## 4. Çfarë ndodh tani kur procesi vdes

| Çasti i vdekjes | Rezultati |
| --- | --- |
| Para commit-it | Pa rezervim, pa ngjarje. I qëndrueshëm |
| Pas commit-it | Rezervim **dhe** ngjarje. Relay-i e merr kur ngrihet |
| Mes tyre | **Nuk ekziston** çast i tillë |

Rreshti i fundit është gjithë faza.

## 5. Teste

- një rezervim i suksesshëm shkruan saktësisht një rresht outbox
- një rezervim i refuzuar (`409`) **nuk** shkruan asnjë rresht outbox
- një transaksion që dështon pas `record` e zhbën edhe rreshtin e outbox-it
- `published_at` është `NULL` kur shkruhet
- payload-i përmban id-të, jo entitetin e serializuar
- `confirmForCaller` dhe `expireIfDue` shkruajnë ngjarjet e tyre, në të njëjtin
  transaksion

Testi i dytë dhe i tretë janë ata që provojnë atomicitetin. Pa ta, kjo fazë nuk
ka provuar asgjë.

---

# Slice 4 — Publikuesi

**Çfarë mëson:** se `SKIP LOCKED` është mjeti për të ndarë punë mes punëtorëve.

## 1. Relay-i

```ts
@Injectable()
export class OutboxRelay {
  private readonly logger = new Logger(OutboxRelay.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async publishBatch(limit = 50): Promise<number> {
    return this.dataSource.transaction(async (manager) => {
      // SKIP LOCKED is what lets a second relay take the next batch instead of
      // waiting for this one. Phase 4 named it; here it finally fits.
      const rows: OutboxEvent[] = await manager
        .createQueryBuilder(OutboxEvent, 'outbox')
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .where('outbox.published_at IS NULL')
        .orderBy('outbox.occurred_at', 'ASC')
        .limit(limit)
        .getMany();

      let published = 0;

      for (const row of rows) {
        try {
          await this.eventEmitter.emitAsync(row.eventType, row.payload);

          await manager.update(
            OutboxEvent,
            { id: row.id },
            { publishedAt: new Date() },
          );

          published += 1;
        } catch (error) {
          // The row stays unpublished and comes back next pass. Recording the
          // attempt is what makes a poison message visible.
          await manager.update(
            OutboxEvent,
            { id: row.id },
            {
              attempts: row.attempts + 1,
              lastError: error instanceof Error ? error.message : String(error),
            },
          );

          this.logger.error(
            `Outbox ${row.id} failed on attempt ${String(row.attempts + 1)}`,
          );
        }
      }

      return published;
    });
  }
}
```

## 2. Tri vendime brenda

**Bllokimi mbahet për gjithë tufën.** Transaksioni rri hapur ndërsa publikohen
pesëdhjetë rreshta. Kjo është e pranueshme vetëm sepse publikimi këtu është
brenda procesit. Kur Faza 8 e bën thirrje rrjeti, `limit` duhet të bjerë ose
publikimi duhet të dalë jashtë bllokimit — dhe rregulli i Fazës 4 e thotë:
**asnjë thirrje rrjeti ndërsa mbahet një bllokim.** Kjo shënohet si borxh.

**Një dështim nuk e ndal tufën.** `try` brenda lakut, jo jashtë. Një ngjarje e
prishur nuk guxon të bllokojë çdo ngjarje pas saj — ajo është përkufizimi i një
poison message.

**`attempts` dhe `last_error` shkruhen edhe në dështim.** Pa to, një rresht që
dështon përgjithmonë duket njësoj si një i sapokrijuar, dhe askush nuk e gjen
kurrë.

## 3. Nxitja

Një punë e përsëritur e Fazës 6, çdo sekondë:

```ts
await this.outboxQueue.add(
  PUBLISH_OUTBOX,
  {},
  { repeat: { every: 1000 }, jobId: 'outbox-relay' },
);
```

**Një sekondë është latenca e ngjarjeve.** Nëse një ditë duhet më pak, zgjidhja
nuk është poll më i shpeshtë por `LISTEN`/`NOTIFY` i Postgres-it — ku commit-i
e zgjon relay-n. Ajo shtohet kur të ketë nevojë të matur, jo tani.

## 4. Mesazhet e helmuara

Një rresht me `attempts` të lartë nuk do të publikohet kurrë. Zgjedhja:

| Mundësia | Vlerësimi |
| --- | --- |
| Riprovo përgjithmonë | Rresht i vdekur që lexohet në çdo cikël |
| Hiqe nga query-a mbi një prag | **E zgjedhur** — `attempts < 10` te `WHERE` |
| Fshije | Humb provën e asaj që ndodhi |

Me pragun, rreshti mbetet në tabelë për diagnozë por del nga rruga e nxehtë.
Një alarm mbi "sa rreshta e kaluan pragun" është monitorim i Fazës 12.

## 5. Teste

- rreshtat e papublikuar publikohen dhe shënohen
- një rresht i shënuar **nuk** publikohet sërish
- një dëgjues që dështon e lë rreshtin të papublikuar dhe rrit `attempts`
- një dështim nuk i pengon rreshtat e tjerë në të njëjtën tufë
- dy relay njëkohësisht nuk e publikojnë **të njëjtin** rresht
- rendi brenda një agregati ruhet
- rreshtat mbi pragun e provave anashkalohen

Testi i pestë përdor `openTransactions` të Fazës 4 dhe është ai që provon se
`SKIP LOCKED` bën atë që thuhet.

---

# Slice 5 — Konsumatorët idempotentë

**Çfarë mëson:** se dublikimi është normal, dhe trajtohet te marrësi.

## 1. Pse duhet, edhe me outbox

Leksioni, seksioni 4: relay-i mund të publikojë dhe të vdesë para se të shënojë.
Rreshti kthehet në ciklin tjetër dhe publikohet **sërish**.

Kjo nuk është gabim për t'u ndrequr. Është çmimi i mospasjes së exactly-once,
dhe exactly-once mbi dy sisteme nuk ekziston.

## 2. Tri mënyra, sipas dëgjuesit

**(a) Idempotencë nga gjendja** — më e forta, kur ekziston.

Planifikuesi i skadimit e ka falas: `queue.add` me të njëjtin `jobId` dy herë
prodhon një punë. Dhe vetë puna është idempotente nga Faza 6.

**(b) Idempotencë nga kufizimi** — kur ngjarja prodhon një rresht.

`UNIQUE (reservation_id)` te `payments` tashmë e bën ngarkimin dy herë të
pamundur. Një dëgjues që provon e merr `23505` dhe e përkthen në "tashmë e
bërë", jo në dështim.

**(c) Një regjistër i përpunimit** — vetëm kur asnjëra nga dy nuk vlen.

```ts
await manager.insert(ProcessedEvent, {
  consumerName: 'notification-sender',
  outboxEventId: event.id,
});
// UNIQUE (consumer_name, outbox_event_id) → a duplicate throws 23505
```

Shkruhet **në të njëjtin transaksion** me efektin. Ndryshe ke dual write prapë,
një nivel më poshtë.

## 3. Rregulli i zgjedhjes

> Përdor (c) vetëm kur (a) dhe (b) nuk zbatohen. Një regjistër i përpunimit është
> tabelë tjetër që rritet, dhe shpesh kufizimi që tashmë ke e bën të njëjtën punë.

Në projektin sot, **asnjë dëgjues nuk ka nevojë për (c)**. Shkruhet si model për
ditën kur të ketë.

## 4. Teste

- i njëjti rresht outbox i publikuar dy herë prodhon një efekt të vetëm
- një dëgjues që merr të njëjtën ngjarje dy herë nuk dublikon rreshta
- `jobId` i përcaktuar e ndal planifikimin e dyfishtë të skadimit

---

# Slice 6 — Kufijtë

Spec-u kërkon shprehimisht: *"Shpjego kufizimet dhe kompromiset."*

## 1. Çfarë garanton

- **Një ngjarje për çdo ndryshim gjendjeje që bëri commit.** As më pak.
- **Asnjë ngjarje për një transaksion që u zhbë.**
- **Rend brenda një agregati**, nëse publikohet sipas `occurred_at` dhe tufa nuk
  ndahet mes relay-ve.

## 2. Çfarë nuk garanton

- **Exactly-once.** Dublikimi është normal. Konsumatorët janë idempotentë.
- **Rend global.** Dy agregatë mund të mbërrijnë në çfarëdo rendi.
- **Latencë të ulët.** Deri në intervalin e poll-it.
- **Rend mes relay-ve.** Me dy relay dhe `SKIP LOCKED`, tufa B mund të
  publikohet para tufës A. Nëse rendi ka rëndësi, duhet një relay i vetëm ose
  ndarje sipas `aggregate_id` — dhe kjo e fundit është pikërisht ajo që bëjnë
  partitionet e Kafkës në Fazën 8.

## 3. Kompromise të pranuara me vetëdije

| Kompromisi | Pse pranohet |
| --- | --- |
| Poll çdo sekondë | `LISTEN/NOTIFY` shtohet kur latenca të matet si problem |
| Bllokimi mbahet gjatë publikimit | Publikimi është brenda procesit; Faza 8 e ndryshon |
| Tabela rritet | Punë pastrimi mbi 7 ditë |
| Pa FK mbi `aggregate_id` | Ngjarja i mbijeton subjektit |
| Rreshtat e helmuar mbeten | Diagnozë mbi pastërti |

## 4. Çfarë ndryshon në Fazën 8

Relay-i publikon në Kafka në vend të emituesit brenda procesit. Dhe atëherë:

- Publikimi bëhet **thirrje rrjeti**, ndaj nuk mund të rrijë brenda bllokimit —
  borxhi i slice-it 4 shlyhet.
- `aggregate_id` bëhet **çelësi i partitionit**, dhe rendi brenda agregatit
  fitohet nga vetë Kafka.
- Konsumatorët dalin nga procesi, dhe idempotenca pushon së qeni e zgjedhur:
  bëhet e detyrueshme.

---

# Verifikimi i fazës

1. `typecheck`, `typecheck:db`, `lint`, `build` të pastra.
2. `\d outbox`: të dy indekset, kufizimi, pa FK.
3. `EXPLAIN` që provon se indeksi i pjesshëm përdoret **vetëm** me
   `WHERE published_at IS NULL`.
4. Suite-t unit dhe e2e jeshile.
5. **Testi që ka më shumë rëndësi:** vrit procesin mes commit-it dhe publikimit
   (ose simuloje duke e ndalur relay-n), rinise, dhe konfirmo që ngjarja del
   gjithsesi.
6. Dy relay njëkohësisht: asnjë rresht i publikuar dy herë.
7. `db:down` pastaj `db:up`.
