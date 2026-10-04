# Faza 5 — Redis, Caching dhe BullMQ

Dokumenti i punës për Fazën 5. Shkruar **si leksion**, si Faza 4: slice 0 është
kapitulli mësimor pa kod, slice-t 1–6 janë puna.

Spec-u hapet me një kusht, jo me një veçori: *"Fute Redis-in vetëm pasi të ketë
një nevojë konkrete."* Ndaj seksioni i parë i leksionit është **nevoja**, dhe
nëse ajo nuk qëndron, faza nuk duhet të ekzistojë.

Dy gjëra që spec-u i ndalon shprehimisht: **mos containerizo NestJS-in dhe
React-in** (ajo është Faza 10), dhe mos shto punë në sfond pa arsye biznesi (ajo
është Faza 6).

## Slice-t

| # | Slice | Çfarë sjell | Gjendja |
| --- | --- | --- | --- |
| 0 | Leksioni | Redis, cache-aside, TTL, invalidim, stampede, penetration, BullMQ | done |
| 1 | Redis në Docker | `compose.yaml`, konfigurimi, lidhja, health check | done |
| 2 | Rate limiting | Borxhi i regjistruar dy herë nga Faza 3 | done |
| 3 | Cache-aside | `GET /events` dhe `GET /events/:id`, me TTL | done |
| 4 | Invalidimi | Publikimi dhe redaktimi pastrojnë cache-in | done |
| 5 | Stampede dhe penetration | Single-flight, negative caching | done |
| 6 | BullMQ | Radha, worker-i, fikja e qetë, besueshmëria | done |

---

# Slice 0 — Leksioni

Pa kod.

## 1. Nevoja — dhe pse jo më parë

Fazat 0–4 nuk kishin Redis me qëllim. Tani ka **dy** nevoja të regjistruara, dhe
një të tretë që vjen në Fazën 6.

### Nevoja 1: rate limiting (e regjistruar dy herë si rrezik i hapur)

Faza 3 hapi `GET /events` dhe `GET /events/:id` pa token. `PHASE_3.md`, seksioni
8, e shkroi zi mbi të bardhë: *"Nuk ka rate limiting deri në Fazën 5. Kjo është
rrezik i pranuar dhe i regjistruar, jo mbikëqyrje."*

Paginimi me maksimum të fortë kufizon sa **të dhëna** merr një kërkesë. Nuk
kufizon **sa kërkesa** bën dikush. Njëzet mijë kërkesa në minutë nga një IP e
vetme është ende e lejuar.

**Pse Redis dhe jo memorie e procesit?** Sepse një limiter në memorie numëron për
një proces. Me dy instanca, kufiri dyfishohet pa e kërkuar askush; me `start:dev`
që rindizet, numëruesi zerohet. Nga Faza 10 do ketë më shumë se një instancë. Një
limiter i shpërndarë ka nevojë për një numërues të përbashkët, dhe ai është
pikërisht ajo që Redis bën mirë.

### Nevoja 2: pika e vetme që shkrepet në një drop

Kur hapen biletat e një koncerti, mijëra njerëz hapin **të njëjtën** faqe brenda
disa sekondash. Jo faqe të ndryshme — të njëjtën.

Dhe këtu duhet ndershmëri: `EXPLAIN`-i i Fazës 3 e matë atë query në **0.075 ms**.
Nuk është e ngadaltë. Ndaj cache-i **nuk** justifikohet me latencë.

Justifikohet me **volum**. Dhjetë mijë kërkesa për të njëjtën përgjigje janë
dhjetë mijë lidhje pool-i të marra me qira për 0.075 ms secila — dhe
`DB_POOL_MAX=10`. Faza 4 e mësoi se radha e pool-it është vendi ku ngarkesa
shfaqet e para. Një cache-hit nuk prek fare pool-in.

> Ky është dallimi që vlen të mbahet mend: **cache-i për latencë** dhe **cache-i
> për ngarkesë** janë dy arsye të ndryshme. E dyta vlen edhe kur query-a është e
> shpejtë.

### Nevoja 3: skadimi i rezervimeve (Faza 6)

Faza 3 shkroi `expires_at` dhe indeksin `(status, expires_at)`, pastaj nuk
skadoi asgjë. Ai rresht është premtim i pambajtur: një rezervim `PENDING` mban
inventarin **përgjithmonë** tani.

Kjo kërkon punë të shtyrë në kohë, dhe Faza 5 e ngre infrastrukturën që Faza 6 e
përdor.

## 2. Çfarë është Redis, konkretisht

Një bazë të dhënash në memorie, me një proces të vetëm që ekzekuton komandat
**një nga një**.

Ky "një nga një" është veçoria, jo kufizimi. Nuk ka garë brenda një komande, ndaj
`INCR` është atomik pa asnjë bllokim — dhe pikërisht prandaj është i përshtatshëm
për numërues të përbashkët, si ai i rate limiting-ut.

Çfarë e bën të ndryshëm nga Postgres-i, për qëllimet tona:

| | Postgres | Redis |
| --- | --- | --- |
| Vendi | disk, me cache | memorie |
| Modeli | relacional, transaksione | çelës-vlerë, struktura |
| Rolet | **burimi i vërtetësisë** | kopje që mund të humbet |
| Skadim automatik | jo | **po, TTL për çelës** |

Rreshti i tretë është rregulli kryesor: **asgjë në Redis nuk guxon të jetë burimi
i vetëm i një fakti.** Nëse Redis-i fshihet i gjithi, aplikacioni duhet të
vazhdojë punën, vetëm më ngadalë. Nëse një fshirje e Redis-it humbet të dhëna
biznesi, arkitektura është e gabuar.

Njëri prej përdorimeve tanë e shkel pak këtë rregull, dhe atë shkelje e trajtojmë
hapur te seksioni 10: **radha e punëve**.

## 3. Cache-aside, dhe alternativat

Tri modele, dhe arsyeja e zgjedhjes.

### Cache-aside (lazy loading) — i zgjedhuri

```
LEXIM:   kërko në cache
         ├── hit  → kthe
         └── miss → pyet Postgres → shkruaj në cache me TTL → kthe

SHKRIM:  shkruaj në Postgres → fshi çelësin
```

Aplikacioni e di që ka cache. Cache-i nuk di gjë për bazën.

- Vetëm të dhënat që kërkohen vërtet mbushin memorien.
- Nëse Redis-i fiket, çdo lexim bëhet miss dhe gjithçka punon.
- Çmimi: kërkesa e **parë** pas çdo skadimi është e ngadaltë. Dhe nëse mbërrijnë
  një mijë njëkohësisht, të njëmijta janë të ngadalta — ky është **stampede**,
  seksioni 8.

### Read-through / write-through

Cache-i rri **përpara** bazës dhe e mbush vetë. Kodi i aplikacionit nuk e di që
ka cache.

Më i pastër në teori, por kërkon një shtresë që e kupton skemën tonë, dhe
dështimi i cache-it bëhet dështim i leximit. Për një aplikacion të vetëm me dy
pika të nxehta, kjo është infrastrukturë e panevojshme.

### Write-behind

Shkrimet shkojnë te cache-i dhe shkarkohen në bazë më vonë. **Jo**, dhe jo nga
shija: do të thotë që një pagesë e konfirmuar mund të jetojë vetëm në memorie.
Faza 4 ndërtoi gjithçka mbi garancitë ACID të Postgres-it; kjo do t'i hiqte.

## 4. TTL — pse çdo çelës duhet të skadojë

Një çelës pa TTL është një gabim që nuk zbulohet kurrë. Nëse një invalidim
harrohet diku, pa TTL ai çelës mbetet i gabuar **përgjithmonë**.

TTL-ja është rrjeta e sigurisë e invalidimit, dhe raporti është i drejtpërdrejtë:
sa më i gjatë TTL-ja, aq më e gjatë dritarja e të dhënave të gabuara nëse
invalidimi anashkalohet.

Zgjedhja e numrit është zgjedhje biznesi, jo teknike. Pyetja e saktë nuk është
"sa shpejt duhet të jetë" por **"sa vjetër e durojmë këtë të dhënë?"**

| Çfarë | TTL i propozuar | Pse |
| --- | --- | --- |
| Lista e eventeve (faqja 1) | 30 s | Një event i ri që shfaqet 30 s më vonë nuk dëmton askënd |
| Detaji i eventit | 10 s | Përmban `quantityAvailable`, që ndryshon gjatë dropit |
| 404 negativ | 10 s | Një event i sapopublikuar nuk duhet të dukej i padukshëm për gjatë |

## 5. Invalidimi

Dy mënyra, dhe i përdorim të dyja.

**Në kohë** — TTL. Nuk kërkon kod. Toleron harresën.

**Me qëllim** — fshi çelësin në çastin që të dhëna ndryshojnë. I saktë
menjëherë, por kërkon që kushdo që shkruan ta mbajë mend.

Rregulli praktik: **fshi, mos përditëso.** Pas një shkrimi, hidhe çelësin dhe lëri
leximin e radhës ta mbushë prapë. Përditësimi i çelësit do të thotë të rillogarisë
përgjigjen në rrugën e shkrimit, dhe kjo ka dy problema: aritmetika dublikohet në
dy vende, dhe dy shkrime të njëkohshme mund t'i shkruajnë çelësin në rend të
kundërt dhe të lënë pas vlerën e vjetër.

Fshirja nuk ka këtë problem. Një çelës i fshirë nuk gabon dot.

## 6. Konsistenca — çfarë lejohet të vjetrohet

Kjo është pyetja më e rëndësishme e një cache-i, dhe përgjigjja e saj kërkon një
lidhje me Fazën 4.

`GET /events/:id` kthen `quantityAvailable`. Gjatë një dropi, ai numër ndryshon
disa herë në sekondë. Një cache prej 10 sekondash do të thotë që shfaqim numra
të gabuar.

**Dhe është në rregull.** Pse?

Sepse ai numër ishte **tashmë** i gabuar pa cache. Mes çastit kur Postgres-i e
lexoi dhe çastit kur piksel-i u pikturua në ekranin e përdoruesit, kaluan
dhjetëra milisekonda dhe dhjetëra bileta. Numri që shikon kushdo është
historikisht i vjetër. Gjithmonë.

Ajo që ka rëndësi është që **vendimi** të mos jetë i vjetër — dhe ai vendim nuk
merret aty. Merret te:

```sql
UPDATE ticket_types SET quantity_available = quantity_available - $2
 WHERE id = $1 AND quantity_available >= $2
```

Pra:

> **Numri i shfaqur është orientues; `UPDATE`-i me kusht është autoriteti.**
> Faza 4 është arsyeja pse një cache i vjetruar është i sigurt këtu.

Pa Fazën 4, caching-u i disponueshmërisë do të ishte i rrezikshëm, sepse dikush
do të mbështetej mbi numrin për të vendosur. Me Fazën 4, numri mund të gënjejë
lirshëm: humbësi merr një `409` të ndershëm.

Ky është një model i përgjithshëm që vlen përtej këtij projekti: **të dhënat
orientuese mund të cache-ohen; vendimet nuk cache-ohen kurrë.**

## 7. Rregulli i sigurisë: çfarë nuk cache-ohet kurrë

Më e rrezikshmja e gjithë fazës, dhe shkruhet shkurt:

> **Mos cache-o kurrë një përgjigje nën një çelës që nuk përmban atë që e bëri
> atë përgjigje të ndryshme.**

Nëse një përgjigje varet nga **kush** pyet, dhe çelësi nuk përmban kush, atëherë
përgjigjja e një përdoruesi iu shërbehet një tjetri.

Zbatimi konkret:

| Rrugë | Cache? | Pse |
| --- | --- | --- |
| `GET /events` | **Po** | Publike, e njëjta për të gjithë, vetëm `PUBLISHED` |
| `GET /events/:id` | **Po** | Njësoj |
| `GET /organizations/:id/events` | **Jo** | Përmban draftet, varet nga organizata e thirrësit |
| `GET /reservations` | **Jo** | Përmban rezervimet e thirrësit |
| `GET /auth/me` | **Jo** | Identiteti dhe bilanci |

Dy të parat kthejnë saktësisht të njëjtat bajte për një anonim dhe për një admin.
Prandaj janë të sigurta. Të tjerat janë të ndryshme për çdo thirrës, dhe një
çelës i përbashkët do të ishte rrjedhje të dhënash — **jo bug performance, por
incident sigurie**.

Prandaj cache-i shkon te shtresa e **service**-it mbi rrugët publike, i shkruar
me dorë, dhe **nuk** ndërtohet si një interceptor i përgjithshëm që cache-on çdo
`GET`. Një interceptor i tillë është pikërisht mënyra si shkruhet aksidentalisht
rrjedhja e mësipërme.

## 8. Cache stampede

Një çelës i nxehtë skadon. Në atë mikrosekondë mbërrijnë një mijë kërkesa. Të
gjitha bëjnë miss. Të gjitha pyesin Postgres-in. Të gjitha shkruajnë të njëjtin
çelës.

```
koha ──────────────────────────────►
                TTL skadon
                    │
1000 kërkesa ───────┼──► 1000 miss ──► 1000 query ──► pool-i i 10 lidhjeve mbytet
```

Ironia: cache-i e shkaktoi. Pa cache, ngarkesa do të ishte e shpërndarë; me
cache, ajo mblidhet në pika të mprehta çdo herë që skadon TTL-ja. Quhet edhe
**thundering herd**.

Zgjidhja është **single-flight**: vetëm një kërkesë lejohet të rillogarisë.

```
SET cache:lock:<key> 1 NX PX 5000
  ├── fitoi  → pyet Postgres, shkruaj çelësin, liro
  └── humbi  → prit shkurt, rilexo çelësin; po mungon prapë, pyet bazën
```

`NX` do të thotë "vetëm nëse nuk ekziston" — një fitues i vetëm, atomik. `PX`
është skadim i detyrueshëm, që një proces i rrëzuar të mos e mbajë bllokimin
përgjithmonë.

**Humbësit nuk duhet të bllokohen pa kufi.** Nëse pritja mbaron, ata thjesht
pyesin bazën. Kjo degradon në sjelljen e pacache-uar, që është e ngadaltë por e
saktë — dhe e saktë-dhe-e-ngadaltë fiton gjithmonë kundrejt të-shpejtë-dhe-të
ngecur.

## 9. Cache penetration

Stampede-i është për çelësa që **ekzistojnë**. Penetration-i është për çelësa që
**nuk ekzistojnë**.

Një kërkesë për një event që nuk ekziston nuk shkruan asgjë në cache — nuk ka
çfarë të shkruajë. Ndaj çdo kërkesë e tillë kalon drejt e në Postgres. Kush
dërgon UUID-e të rastësishme në lak e anashkalon cache-in **plotësisht**, dhe
rate limiting-u i slice-it 2 është kufiri i vetëm.

Mbrojtja: **cache-o edhe mungesën.** Një çelës që thotë "ky nuk ekziston", me TTL
të shkurtër.

Çmimi, dhe duhet thënë: një event i sapopublikuar mund të dukej i padukshëm deri
sa të skadojë ai 404 i cache-uar. Prandaj TTL-ja negative është e shkurtër (10 s)
**dhe** publikimi e fshin çelësin, si te slice 4.

Vlen të vihet re se një mbrojtje e pjesshme ekziston tashmë: `ParseUUIDPipe` te
Faza 3 i refuzon id-të e shformuara me `400` para se të preket baza. Vetëm UUID-e
të formës së saktë por inekzistente kalojnë.

> Alternativa klasike këtu është një **Bloom filter** — një strukturë që thotë
> "sigurisht nuk ekziston" ose "ndoshta ekziston" me shumë pak memorie. Nuk ia
> vlen për këtë shkallë, dhe negative caching-u e zë vendin e saj. Ia vlen t'i
> dihet emri.

## 10. Politika e evictionit — kurthi që vret radhën

Këtu është vendimi më i rëndësishëm i konfigurimit të gjithë fazës, dhe shumë
projekte e gabojnë.

Një Redis i vetëm do të shërbejë **dy** gjëra me nevoja të kundërta:

| | Cache | Radha (BullMQ) |
| --- | --- | --- |
| Humbja e të dhënave | e padëmshme | **humbje pune** |
| Nevoja për persistencë | asnjë | **po** |
| Politika e dëshiruar e evictionit | `allkeys-lru` | **`noeviction`** |

Një cache do `allkeys-lru`: kur mbushet memoria, hidh çelësat më të pashfrytëzuar.
Krejt e arsyeshme — një çelës cache-i i hedhur është vetëm një miss.

Një radhë **nuk e duron dot**. Të dhënat e BullMQ-së nuk janë cache; ato janë
punë që pret. Nëse LRU heq strukturat e BullMQ-së sepse memoria u mbush, punët
zhduken pa zhurmë. BullMQ e kërkon shprehimisht `maxmemory-policy noeviction`.

**Vendimi: `noeviction`, plus AOF të ndezur, plus TTL i detyrueshëm për çdo çelës
cache-i.**

Pasoja që duhet pranuar: me `noeviction`, nëse memoria mbushet, shkrimet
dështojnë në vend që të bëjnë vend. Ndaj hapësira e çelësave duhet të jetë e
**kufizuar**, dhe aty vjen një vendim i slice-it 3: cache-ojmë vetëm faqen e
parë të listës, nuk cache-ojmë çdo kombinim `limit`/`offset`. Pa këtë kufi,
hapësira e çelësave është e pakufizuar dhe `noeviction` bëhet bombë me sahat.

Alternativa — dy instanca Redis, një për cache me LRU dhe një për radhën me
`noeviction` — është ajo që bën një sistem i rritur. Për një aplikacion të vetëm
në një makinë, dy procese Redis janë dy gjëra për t'u mbajtur në vend të një, dhe
TTL-ja e detyrueshme plus hapësira e kufizuar e zëvendësojnë. Shkruhet si vendim,
jo si mosdije, dhe pika e rishikimit është Faza 10.

## 11. BullMQ — modeli

Kater fjalë, dhe rolet e tyre:

```
Producer                Radha (Redis)                 Worker
   │                         │                           │
   │ queue.add('job', data)  │                           │
   ├────────────────────────►│                           │
   │                         │   worker merr punën       │
   │                         ├──────────────────────────►│
   │                         │                           │ e përpunon
   │                         │◄──────────────────────────┤ completed / failed
```

- **Producer** — kushdo që thërret `queue.add()`. Në rastin tonë, një service.
- **Radha** — struktura në Redis. Nuk është vetëm një listë: BullMQ mban grupe
  të veçanta për punë që presin, aktive, të vonuara, të dështuara.
- **Worker** — procesi që merr dhe përpunon. Tani rri brenda të njëjtit proces
  Nest; mund të ndahej më vonë pa ndryshuar producerin.
- **Job** — një njësi pune me të dhëna, një id, dhe një histori provash.

### Veçoritë që i përdorim, dhe pse

| Veçori | Për çfarë |
| --- | --- |
| `delay` | Skadimi i rezervimit duhet të ndodhë pas 15 minutash, jo tani |
| `attempts` + `backoff` | Një dështim i përkohshëm nuk duhet t'i humbasë punën |
| `jobId` | Kontrolli kryesor i dublikimit, seksioni 12 |
| `concurrency` | Sa punë paralelisht — dhe kujtimi se çdo punë merr një lidhje Postgres |
| `removeOnComplete` / `removeOnFail` | Pa të, Redis-i mbushet me histori punësh |

`concurrency` lidhet drejt me mësimin e Fazës 4: një worker me `concurrency: 50`
dhe `DB_POOL_MAX=10` do të krijojë radhë te pool-i, jo punë paralele. Numrat
duhet të shihen bashkë.

## 12. At-least-once, dhe pse idempotenca nuk është opsionale

BullMQ dërgon **at-least-once**, jo exactly-once. Pse?

Mendo një worker që mbaron punën dhe pastaj vdes **para** se t'i thotë Redis-it
"mbarova". Redis-i e shikon bllokimin të skaduar, e quan punën të ngecur
(*stalled*) dhe ia jep një worker-i tjetër. Puna u bë dy herë.

Kjo nuk është defekt që ndreqet. Exactly-once mbi dy sisteme të ndara (Redis dhe
Postgres) kërkon që të dyja të bëjnë commit bashkë, dhe ato nuk mund. Ajo bisedë
është Faza 7, me outbox-in.

Ndaj rregulli, dhe spec-u e thotë të njëjtën gjë: **supozo që çdo punë mund të
ekzekutohet më shumë se një herë, dhe shkruaje që kjo të mos ketë rëndësi.**

Pyetja e saktë për çdo punë nuk është "a mund të ekzekutohet dy herë" — mund.
Pyetja është: **çfarë do të ndodhte nëse ekzekutohej dy herë?**

Faza 3 e përgatiti përgjigjen pa e thënë: *"asnjë kalim nuk del nga një gjendje
përfundimtare."* Një punë skadimi që kontrollon `status === 'PENDING'` para se të
veprojë është e sigurt sa herë të ekzekutohet, sepse ekzekutimi i dytë e gjen
`EXPIRED` dhe nuk bën gjë.

Kjo është **idempotenca nga gjendja** — forma më e fortë, sepse nuk varet nga
asnjë bookkeeping.

Dy mjete shtesë:

**`jobId` i përcaktuar.** `queue.add(name, data, { jobId: reservation.id })`.
BullMQ refuzon një punë të dytë me të njëjtin id sa kohë e para është ende e
njohur. Kjo e ndal dublikimin te prodhimi; kontrolli i gjendjes e ndal te
konsumi. **Të dyja duhen**, sepse `removeOnComplete` në fund e harron id-në.

**Një rregull strukturor:** mos publiko kurrë në radhë **brenda** një
transaksioni. Redis-i nuk bën rollback bashkë me Postgres-in, ndaj:

- publikim brenda transaksionit që pastaj bëhet rollback → punë për të cilën nuk
  ekziston gjë
- publikim pas commit-it, dhe procesi vdes mes tyre → punë që nuk u krijua kurrë

Faza 5 zgjedh të dytën, sepse një punë e humbur është më e lehtë të pajtohet se
një punë fantazmë, dhe sepse `reservations_status_expires_at_index` e lejon një
skanim rikuperues: *gjej `PENDING` me `expires_at` të kaluar*. Fiksi i vërtetë
është **transactional outbox**, dhe ai është Faza 7.

## 13. Pyetje kontrolli

1. Pse një limiter në memorie të procesit nuk mjafton?
2. Query-a e listimit zgjat 0.075 ms. Pse e cache-ojmë?
3. Pse fshijmë çelësin pas një shkrimi dhe nuk e përditësojmë?
4. `quantityAvailable` i cache-uar është i gabuar. Pse është i sigurt?
5. Pse `GET /reservations` nuk cache-ohet kurrë?
6. Çfarë është stampede dhe pse e shkakton cache-i?
7. Pse `noeviction` dhe jo `allkeys-lru`?
8. Një punë ekzekutohet dy herë. Çfarë e mban të sigurt?

---

# Slice 1 — Redis në Docker

**Çfarë mëson:** se konfigurimi i infrastrukturës është vendim, jo kopjim.

## 1. `compose.yaml`

```yaml
  redis:
    image: redis:8-alpine
    container_name: event-ticketing-redis
    restart: unless-stopped
    # noeviction because BullMQ requires it: queue data is pending work, not
    # cache. Every cache key carries its own TTL instead.
    command: >
      redis-server
      --maxmemory 256mb
      --maxmemory-policy noeviction
      --appendonly yes
    ports:
      - '127.0.0.1:6379:6379'
    volumes:
      - redis-data:/data
    healthcheck:
      test: ['CMD', 'redis-cli', 'ping']
      interval: 5s
      timeout: 3s
      retries: 5

volumes:
  redis-data:
```

**Alpine këtu, por jo për Postgres.** `CLAUDE.md` e ndalon Alpine-in për Postgres
sepse koleksioni glibc vendos renditjen e indekseve dhe duhet të përputhet me
produksionin. Redis-i nuk krahason tekst sipas gjuhës dhe nuk ka indekse me
renditje, ndaj ajo arsye nuk vlen. **Arsyeja, jo zakoni**, është ajo që vendos.

**`127.0.0.1` vetëm**, si Postgres-i. Një Redis i ekspozuar pa fjalëkalim është
një nga rrugët më të zakonshme të kompromentimit të një serveri.

**Pa fjalëkalim lokalisht**, sepse porta nuk del nga makina. Faza 12 shton
`requirepass` kur ndarja e rrjetit ndryshon.

**AOF i ndezur** sepse punët e BullMQ-së duhet t'i mbijetojnë rindezjes.
`appendonly yes` shkruan çdo komandë në një log; kostoja është I/O, dhe për
këtë volum nuk ka rëndësi.

> **Një fjalë mbi licencën.** Redis-i ndryshoi licencë në 2024 dhe Redis 8 është
> AGPLv3 — e përshtatshme për vetë-hostim si i ynë. **Valkey** është forku BSD i
> udhëhequr nga Linux Foundation dhe është zëvendësues i drejtpërdrejtë. Të dyja
> janë falas për këtë përdorim; versioni dhe licenca verifikohen në çastin e
> zbatimit, jo nga kujtesa.

## 2. Mjedisi

`env.validation.ts`:

```ts
@IsString()
@IsNotEmpty()
REDIS_HOST: string;

@Type(() => Number)
@IsInt()
@Min(1)
@Max(65535)
REDIS_PORT: number;

@Type(() => Number)
@IsInt()
@Min(1)
@Max(3600)
CACHE_TTL_SECONDS: number;

@Type(() => Number)
@IsInt()
@Min(1)
@Max(3600)
RATE_LIMIT_WINDOW_SECONDS: number;

@Type(() => Number)
@IsInt()
@Min(1)
RATE_LIMIT_MAX: number;
```

`src/config/redis.config.ts` — namespace i katërt, pas `app`, `database`,
`auth`:

```ts
import { registerAs } from '@nestjs/config';
import { requiredEnv } from './required-env.js';

export const redisConfig = registerAs('redis', () => ({
  host: requiredEnv('REDIS_HOST'),
  port: Number(requiredEnv('REDIS_PORT')),
  cacheTtlSeconds: Number(requiredEnv('CACHE_TTL_SECONDS')),
  rateLimitWindowSeconds: Number(requiredEnv('RATE_LIMIT_WINDOW_SECONDS')),
  rateLimitMax: Number(requiredEnv('RATE_LIMIT_MAX')),
}));
```

Këtu **meriton** namespace i vetin, ndryshe nga `STARTING_CREDITS` që u shtua te
`app`: janë pesë vlera të lidhura me një varësi të vetme.

`.env` dhe `.env.example`:

```
REDIS_HOST=localhost
REDIS_PORT=6379
CACHE_TTL_SECONDS=30
RATE_LIMIT_WINDOW_SECONDS=60
RATE_LIMIT_MAX=120
```

## 3. `src/redis/redis.module.ts`

```ts
import { Global, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import Redis from 'ioredis';
import { redisConfig } from '../config/redis.config.js';

export const REDIS = 'REDIS_CLIENT';

// Global because the cache and the queues both need the same client, and a
// second connection pool for the same server is waste.
@Global()
@Module({
  imports: [ConfigModule.forFeature(redisConfig)],
  providers: [
    {
      provide: REDIS,
      inject: [redisConfig.KEY],
      useFactory: (config: ConfigType<typeof redisConfig>): Redis =>
        new Redis({
          host: config.host,
          port: config.port,
          // BullMQ requires null: it blocks on reads, and a retry cap would
          // abort a legitimately long block.
          maxRetriesPerRequest: null,
          enableReadyCheck: true,
        }),
    },
  ],
  exports: [REDIS],
})
export class RedisModule implements OnApplicationShutdown {
  private readonly logger = new Logger(RedisModule.name);

  async onApplicationShutdown(): Promise<void> {
    this.logger.log('Closing Redis connection');
  }
}
```

**`maxRetriesPerRequest: null` nuk është opsionale** për një lidhje që BullMQ e
përdor. Worker-i i BullMQ-së përdor komanda bllokuese që presin me vetëdije; me
një kufi provash, ioredis-i e ndërpret një pritje krejt normale dhe worker-i
dështon pa arsye.

## 4. Health check

`CLAUDE.md` e shtyu këtë vendim deri tani: *"Rishiko Terminus-in në Fazën 5/10
kur të ketë disa varësi dhe kontejnerët të kërkojnë ndarje liveness/readiness."*

**Vendimi: mbetet i shkruar me dorë, Terminus shtyhet në Fazën 10.**

Dy varësi ende nuk justifikojnë një varësi të tretë. Ajo që **vërtet** sjell
Terminus-i është ndarja liveness/readiness, dhe atë e kërkojnë kontejnerët — pra
Faza 10. Kjo radhë shkruhet tani, që të mos shtyhet në heshtje për të tretën herë.

```ts
async check(): Promise<HealthResponse> {
  const [database, cache] = await Promise.all([
    this.checkDatabase(),
    this.checkRedis(),
  ]);

  return { status: database && cache ? 'ok' : 'degraded', database, cache };
}

private async checkRedis(): Promise<boolean> {
  try {
    return (await this.redis.ping()) === 'PONG';
  } catch {
    return false;
  }
}
```

**`degraded`, jo `down`.** Redis i fikur nuk e rrëzon aplikacionin: cache-i bëhet
miss dhe rate limiting-u... dhe këtu ka një vendim që slice 2 duhet ta marrë
hapur.

## 5. Teste

- `GET /api/v1/health` raporton `cache: true` me Redis-in ngritur
- me klientin e Redis-it i mbyllur, raporton `cache: false` dhe `status: degraded`,
  dhe prapë kthen `200` — një kontroll shëndeti që dështon kur një varësi dështon
  nuk lë asgjë për të diagnostikuar
- aplikacioni **nuk** niset nëse mungon `REDIS_HOST`

---

# Slice 2 — Rate limiting

**Çfarë mëson:** se "fail open" dhe "fail closed" është vendim biznesi, dhe se
besimi i një header-i është vrimë sigurie.

## 1. Çfarë ndërtohet dhe çfarë merret gati

`@nestjs/throttler` sjell guard-in, dekoratorët dhe përjashtimin `429`. Ajo që
**nuk** sjell është ruajtja e përbashkët — parazgjedhja është memoria e procesit,
dhe seksioni 1 i leksionit shpjegoi pse nuk mjafton.

Ndaj: **guard-i zyrtar, ruajtja e shkruar nga ne.**

Kjo është vija e ndarjes që `CLAUDE.md` nënkupton. Shkrimi i një rate limiter-i
nga zeroja është gabim klasik — ka dekoratorë, kodin `429`, header-at
`Retry-After` dhe përjashtimet për rrugë. Shkrimi i një `ThrottlerStorage` mbi
Redis është rreth tridhjetë rreshta dhe një algoritëm i vetëm i matshëm.

> Ndërfaqja `ThrottlerStorage` ka ndryshuar mes versioneve kryesore. Verifikoje
> kundrejt `node_modules/@nestjs/throttler/**/*.d.ts` pas instalimit, siç bën ky
> projekt me TypeORM-in — jo nga kujtesa dhe jo nga blogjet.

## 2. Algoritmi

Dritare fikse, një komandë, atomike:

```lua
-- KEYS[1] = counter key, ARGV[1] = window in milliseconds
local hits = redis.call('INCR', KEYS[1])

if hits == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end

return { hits, redis.call('PTTL', KEYS[1]) }
```

**Pse një skript Lua dhe jo `INCR` pastaj `EXPIRE`?** Sepse mes të dyjave procesi
mund të vdesë. Rezultati do të ishte një numërues **pa skadim** — një IP e
bllokuar përgjithmonë. Redis-i ekzekuton një skript si një komandë të vetme, ndaj
ajo gjendje nuk formohet dot.

**Dritare fikse, me vetëdije.** Kufizimi i njohur: 120 kërkesa në fund të një
dritareje plus 120 në fillim të tjetrës janë 240 brenda një sekonde. Një
*sliding window* me `ZADD`/`ZREMRANGEBYSCORE` e ndreq, me kosto një sorted set
për klient dhe më shumë memorie.

Për mbrojtje nga abuzimi, kufiri i dritares fikse nuk ka rëndësi: dyfishi i
kufirit për një çast është ende dy rend madhësie nën atë që do të bëjë një lak i
pakufizuar. Shkruhet si zgjedhje, jo si mosdije.

## 3. Ruajtja

```ts
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(redisConfig.KEY)
    private readonly config: ConfigType<typeof redisConfig>,
  ) {}

  async increment(key: string, ttl: number): Promise<ThrottlerStorageRecord> {
    const [hits, ttlMs] = (await this.redis.eval(
      INCREMENT_SCRIPT,
      1,
      `ratelimit:${key}`,
      String(ttl * 1000),
    )) as [number, number];

    return {
      totalHits: hits,
      timeToExpire: Math.ceil(ttlMs / 1000),
      isBlocked: hits > this.config.rateLimitMax,
      timeToBlockExpire: Math.ceil(ttlMs / 1000),
    };
  }
}
```

## 4. Vendimi i vërtetë: fail open apo fail closed?

Redis-i fiket. Çfarë bën limiter-i?

| | Fail **open** | Fail **closed** |
| --- | --- | --- |
| Sjellja | lejo gjithçka | refuzo gjithçka me `429` |
| Rrezik | pa mbrojtje nga abuzimi | **gjithë trafiku publik bie** |

**Vendimi: fail open, me një log `error`.**

Arsyeja është përpjesëtimi i dëmit. Një Redis i rënë pa limiter të lë të
ekspozuar ndaj një abuzimi që mund të ndodhë. Një Redis i rënë me fail closed
**garanton** ndërprerje totale të shfletimit publik — nga një varësi që leksioni
e quajti "kopje që mund të humbet".

Një cache që rrëzon aplikacionin kur bie nuk është cache; është varësi e
fshehur. E njëjta logjikë vlen për limiter-in.

```ts
// Redis down must not take the public site with it. Logged at error, because
// running unprotected is a real condition someone has to know about.
```

## 5. Kurthi i IP-së

Limiter-i numëron për klient, dhe klienti identifikohet nga IP-ja. Prapa një
reverse proxy, IP-ja e vërtetë rri te `X-Forwarded-For`.

Dhe një header **mund të trillohet nga kushdo**.

```
X-Forwarded-For: 1.2.3.4
```

Nëse aplikacioni e besojnë atë header pa kushte, kushdo e anashkalon limiter-in
duke dërguar një IP të rastësishme me çdo kërkesë. Çdo kërkesë numërohet si
klient i ri dhe kufiri nuk arrihet kurrë.

Rregulli:

> **Mos aktivizo `trust proxy` derisa të ekzistojë vërtet një proxy që e vendos
> atë header dhe e mbishkruan ato që vijnë nga jashtë.**

Në Fazën 5 nuk ka proxy — frontend-i i Vite-s i bën proxy kërkesat lokalisht, por
ajo nuk është e ekspozuar. Ndaj:

- `trust proxy` mbetet **i fikur**
- Faza 11 e ndez, njëkohësisht me konfigurimin e Nginx-it që e vendos
  `X-Forwarded-For` dhe **hedh** vlerën e dërguar nga klienti

Kjo shkruhet te `CLAUDE.md` si varësi mes fazave, sepse ndezja e njërës pa
tjetrën është e keqe në të dy drejtimet.

## 6. Ku zbatohet

| Rruga | Kufiri | Pse |
| --- | --- | --- |
| `GET /events`, `GET /events/:id` | `RATE_LIMIT_MAX` për dritare | Sipërfaqja anonime, arsyeja e gjithë kësaj |
| `POST /auth/login`, `POST /auth/register` | **shumë më i ulët** (10/min) | Mbrojtje nga stuffing dhe enumerim |
| Pjesa tjetër | i parazgjedhur | |

Rrugët e autentikimit meritojnë një kufi të veçantë dhe të rreptë. Faza 1 e barazoi
kohën e përgjigjes për të mos rrjedhur se ekziston një llogari; një limiter i
ngushtë mbi login-in e mbron të njëjtën gjë nga ana e volumit.

## 7. Teste

- kërkesa `RATE_LIMIT_MAX + 1` brenda dritares merr `429`
- pas skadimit të dritares, kërkesa punon prapë
- dy IP të ndryshme kanë numërues të ndarë
- login-i e arrin kufirin e vet **para** atij të përgjithshëm
- **me Redis-in i rrëzuar, kërkesat kalojnë** dhe shkruhet një log `error`
- një `X-Forwarded-For` i trilluar **nuk** i resetin numëruesin, sepse `trust
  proxy` është i fikur

Testi i parafundit është ai që regjistron vendimin "fail open" si të qëllimshëm.

---

# Slice 3 — Cache-aside

**Çfarë mëson:** se dizajni i çelësit është dizajn, dhe se një hapësirë çelësash
e pakufizuar nën `noeviction` është bombë me sahat.

## 1. `src/cache/cache.service.ts`

```ts
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type Redis from 'ioredis';
import { redisConfig } from '../config/redis.config.js';
import { REDIS } from '../redis/redis.module.js';

@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(redisConfig.KEY)
    private readonly config: ConfigType<typeof redisConfig>,
  ) {}

  // Every miss and every Redis failure falls through to `load`. A cache that
  // can break a read is not a cache.
  async wrap<T>(
    key: string,
    load: () => Promise<T>,
    ttlSeconds = this.config.cacheTtlSeconds,
  ): Promise<T> {
    try {
      const cached = await this.redis.get(key);

      if (cached !== null) {
        return JSON.parse(cached) as T;
      }
    } catch (error) {
      this.logger.error(`Cache read failed for ${key}`, error);
    }

    const value = await load();

    try {
      // EX is not optional: a key without a TTL is a bug that never surfaces.
      await this.redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (error) {
      this.logger.error(`Cache write failed for ${key}`, error);
    }

    return value;
  }

  async forget(...keys: string[]): Promise<void> {
    if (keys.length === 0) {
      return;
    }

    try {
      await this.redis.del(...keys);
    } catch (error) {
      // Worth knowing about: the TTL is now the only thing fixing this key.
      this.logger.error(`Cache invalidation failed for ${keys.join(', ')}`, error);
    }
  }
}
```

**Çdo `try/catch` i këtij fajli është vendimi "fail open" i përsëritur.** Një
Redis i rënë e bën aplikacionin më të ngadaltë, nuk e prish.

**`forget` që dështon është më serioz nga sa duket**, dhe prandaj logohet si
`error`: pas tij, TTL-ja është e vetmja gjë që do t'i ndreqë të dhënat e
vjetruara. Ky është gjithë kuptimi i seksionit 4 të leksionit në një bllok
`catch`.

## 2. Dizajni i çelësave

```ts
export const cacheKeys = {
  // Only offset 0: see the note below.
  eventsFirstPage: (limit: number): string => `cache:events:list:${limit}`,
  eventDetail: (id: string): string => `cache:events:${id}`,
  eventMissing: (id: string): string => `cache:events:${id}:missing`,
} as const;
```

**Vetëm faqja e parë cache-ohet, dhe kjo është vendim i vetëdijshëm.**

`limit` është 1–50 dhe `offset` është i pakufizuar, ndaj `limit × offset` është
hapësirë e pakufizuar çelësash. Me `maxmemory-policy noeviction` (leksioni,
seksioni 10), një hapësirë e pakufizuar çelësash do të thotë që memoria mbushet
dhe pastaj **shkrimet dështojnë** — përfshirë shkrimet e radhës së punëve.

Pra kufiri nuk është kursim; është kushti që e bën `noeviction` të sigurt.

Dhe nuk humbet pothuajse asgjë: trafiku i faqes 1 është ai që vjen në pika të
mprehta. Faqja 40 vizitohet rrallë dhe shkon drejt e në Postgres, ku `EXPLAIN`-i
i Fazës 3 tregoi se offset-i i thellë tashmë e braktis indeksin — një problem
tjetër, që cache-i nuk do ta zgjidhte.

```ts
// In EventService.listPublished
if (offset !== 0) {
  return this.queryPublished(limit, offset);
}

return this.cacheService.wrap(cacheKeys.eventsFirstPage(limit), () =>
  this.queryPublished(limit, offset),
);
```

## 3. Vendi: service, jo interceptor

Tundimi është një `@UseInterceptors(CacheInterceptor)` mbi çdo `GET`.

**Jo**, dhe arsyeja është seksioni 7 i leksionit. Një interceptor i përgjithshëm
nuk e di nëse një përgjigje varet nga thirrësi. Vendosja e tij mbi
`GET /reservations` do t'i shërbente rezervimet e një përdoruesi një tjetrit —
incident sigurie, nga një rresht që duket si optimizim.

Caching-u shkruhet me dorë, në service, vetëm për dy metodat që janë vërtetuar
publike. Është më shumë kod dhe nuk mund të gabohet në heshtje.

## 4. Çfarë matet

| | Pa cache | Me cache |
| --- | --- | --- |
| `GET /events` (hit) | 2 query (rreshtat + `COUNT`) | 1 `GET` në Redis |
| Lidhje pool-i të prekura | 1 | **0** |
| `GET /events/:id` (hit) | 2 query (event + tiers) | 1 `GET` në Redis |

Rreshti i dytë është i vërteti. Faza 4 e mësoi se radha e pool-it është vendi ku
ngarkesa shfaqet e para; një cache-hit nuk e prek fare pool-in.

## 5. Teste

- dy kërkesa të njëpasnjëshme kthejnë **identikisht** të njëjtin trup
- kërkesa e dytë nuk prek bazën — e provuar duke e ndryshuar rreshtin drejt me
  SQL dhe duke pritur përgjigjen **e vjetër**
- pas TTL-së, ndryshimi shfaqet
- `offset=20` **nuk** cache-ohet: një ndryshim i drejtpërdrejtë në bazë duket
  menjëherë
- me Redis-in i rrëzuar, të dyja rrugët kthejnë `200` me të dhëna të freskëta
- çelësi ka TTL: `redis.ttl(key)` kthen numër pozitiv, **jo** `-1`

Testi i fundit është i vogël dhe mbron rregullin që një çelës pa TTL është bug
që nuk shfaqet kurrë vetë.

---

# Slice 4 — Invalidimi

**Çfarë mëson:** se çdo shkrues duhet të dijë çfarë prish, dhe se TTL-ja është ajo
që të shpëton kur dikush harron.

## 1. Kush prish çfarë

| Shkrimi | Çelësat që bien |
| --- | --- |
| `POST /events/:id/publish` | lista e eventeve, detaji i atij eventi, 404-shi negativ |
| `PATCH /events/:id` | lista (ndryshon emri/data), detaji i atij eventi |
| `POST /events/:id/ticket-types` | detaji i atij eventi |
| `PATCH /ticket-types/:id` | detaji i eventit **prind** |
| Rezervim / anulim / konfirmim | **asgjë** — shiko më poshtë |

Rreshti i parafundit është kurthi: `PATCH /ticket-types/:id` ka `id`-në e tier-it,
jo të eventit. Çelësi që duhet pastruar është i **prindit**, dhe `eventId` del
nga rreshti që service-i ka në dorë tashmë.

**Rreshti i fundit është vendimi i vërtetë i këtij slice.**

## 2. Pse rezervimet nuk invalidojnë asgjë

Një rezervim ndryshon `quantity_available`, dhe ai numër rri brenda çelësit të
detajit. Logjikisht duhet pastruar.

**Dhe nuk e pastrojmë.** Pse?

Sepse gjatë një dropi inventari ndryshon disa herë në sekondë. Invalidimi në çdo
rezervim do të thotë:

- çelësi hidhet aty për aty, çdo herë
- kërkesa tjetër bën miss dhe pyet bazën
- pra, në pikun e ngarkesës, cache-i **nuk ekziston**

Kjo është mënyra më e zakonshme si një cache bëhet i padobishëm pa e vënë re
askush: ai punon mrekullisht gjatë qetësisë dhe zhduket pikërisht në çastin kur
duhej.

Ndaj: **inventari vjetrohet me TTL (10 s), nuk invalidohet.** Dhe seksioni 6 i
leksionit është arsyeja pse kjo është e sigurt — numri është orientues, `UPDATE`-i
me kusht i Fazës 4 është autoriteti.

Metadata (emri, data, statusi) **invalidohet**, sepse ndryshon rrallë dhe
pasaktësia atje vihet re.

> Ky dallim — *çfarë ndryshon rrallë invalidohet, çfarë ndryshon vazhdimisht
> skadon* — është vendimi që dallon një cache që ndihmon nga një që thjesht
> shton pjesë lëvizëse.

## 3. Kodi

```ts
// In EventService.publishForCaller, after the save
await this.cacheService.forget(
  cacheKeys.eventDetail(event.id),
  cacheKeys.eventMissing(event.id),
  cacheKeys.eventsFirstPage(DEFAULT_PAGE_SIZE),
);
```

**Invalidohet pas commit-it, jo brenda transaksionit.** Brenda tij, një rollback
i mëvonshëm do të kishte pastruar një çelës që duhej të kishte mbetur — i
padëmshëm, por i gabuar. Dhe anasjelltas, një fshirje që ndodh para commit-it hap
një dritare ku leximi mbush prapë çelësin me të dhënat **e vjetra**.

Rendi i saktë është: **commit, pastaj fshi.**

```ts
const published = await this.dataSource.transaction(...);

await this.cacheService.forget(...);

return published;
```

## 4. Çelësi i listës, dhe një nder i vogël

`cacheKeys.eventsFirstPage(limit)` varet nga `limit`, ndaj teorikisht ka deri 50
çelësa liste. Invalidimi duhet t'i prekë të gjithë.

Dy mënyra:

**Fshij sipas modelit** — `SCAN` me `cache:events:list:*`. Punon, por `SCAN` është
iterativ dhe `KEYS` nuk duhet përdorur kurrë në produksion (bllokon serverin për
sa zgjat).

**Cache-o vetëm `limit` të parazgjedhur.** Një çelës i vetëm, një fshirje. Çdo
`limit` i dhënë shprehimisht shkon drejt e në bazë.

**E dyta.** Pothuajse i gjithë trafiku i vërtetë nuk vendos `limit` fare, dhe një
çelës i vetëm e kthen invalidimin në një komandë pa asnjë iterim.

## 5. Teste

- publikimi i një eventi e shfaq atë te `GET /events` **menjëherë**, pa pritur TTL
- `PATCH` i emrit duket menjëherë te `GET /events/:id`
- shtimi i një tier-i duket menjëherë te detaji
- `PATCH /ticket-types/:id` invalidon detajin e eventit **prind**
- një rezervim **nuk** invalidon: `quantityAvailable` i cache-uar mbetet i vjetër
  deri sa të skadojë TTL-ja — dhe ky test regjistron vendimin e seksionit 2
- një rezervim mbi vlerën e vjetruar ende **ia del** ose kthen `409` saktësisht,
  sepse autoriteti është `UPDATE`-i me kusht, jo cache-i

Testi i fundit është ai që i bashkon Fazën 4 dhe Fazën 5.

---

# Slice 5 — Stampede dhe penetration

**Çfarë mëson:** se cache-i krijon mënyra të reja dështimi, dhe se të dyja kanë
zgjidhje të vogla.

## 1. Single-flight

```ts
async wrapSingleFlight<T>(
  key: string,
  load: () => Promise<T>,
  ttlSeconds: number,
): Promise<T> {
  const cached = await this.read<T>(key);

  if (cached !== null) {
    return cached;
  }

  // NX: exactly one winner. PX: a crashed winner cannot hold it forever.
  const won = await this.redis.set(`${key}:lock`, '1', 'PX', LOCK_MS, 'NX');

  if (won === null) {
    // Someone else is already recomputing. Give them a moment.
    const refreshed = await this.waitForKey<T>(key);

    if (refreshed !== null) {
      return refreshed;
    }
    // They were too slow or they died. One extra query is not a disaster.
  }

  const value = await load();

  await this.write(key, value, ttlSeconds);
  await this.redis.del(`${key}:lock`);

  return value;
}
```

Tri gjëra që duhen vënë re, sepse secila është një bug i shmangur:

**`PX` është i detyrueshëm.** Një bllokim pa skadim i mbajtur nga një proces i
rrëzuar bllokon rillogaritjen e atij çelësi **përgjithmonë**. Çdo bllokim i
shpërndarë duhet të skadojë.

**Humbësi nuk pret pa kufi.** `waitForKey` bën disa rilexime të shkurtra dhe
dorëzohet. Degradimi është "një query shtesë", që është pikërisht sjellja pa
cache — e ngadaltë dhe e saktë.

**Bllokimi mbrohet nga stampede-i, nuk mbron të dhënat.** Nëse dy procese
rillogaritin njëkohësisht, nuk prishet asgjë: të dy lexojnë të njëjtën bazë dhe
shkruajnë të njëjtën përgjigje. Ky bllokim është **optimizim**, dhe prandaj
dështimi i tij ka pasojë vetëm një query më shumë. Një bllokim mbi të cilin varet
korrektësia do të ishte gjë tjetër — dhe `CLAUDE.md` e ndalon bllokimin e
shpërndarë pikërisht për të.

## 2. Negative caching

```ts
async findPublishedById(id: string): Promise<Event> {
  const missing = await this.cacheService.exists(cacheKeys.eventMissing(id));

  if (missing) {
    throw new NotFoundException(EVENT_NOT_FOUND);
  }

  const event = await this.cacheService.wrap(
    cacheKeys.eventDetail(id),
    () => this.queryPublished(id),
    this.config.detailTtlSeconds,
  );

  if (event === null) {
    // Short TTL: a freshly published event must not stay invisible.
    await this.cacheService.remember(cacheKeys.eventMissing(id), MISSING_TTL);

    throw new NotFoundException(EVENT_NOT_FOUND);
  }

  return event;
}
```

**Një çelës i veçantë `:missing`, jo një `null` i ruajtur te çelësi i detajit.** Një
`null` i ruajtur si vlerë e ngatërron "nuk ka në cache" me "nuk ekziston", dhe ajo
dykuptimësi do të kthehej në bug.

**TTL-ja negative është e shkurtër dhe publikimi e fshin.** Ndryshe një organizator
publikon dhe eventi i tij mbetet `404` për sa zgjat TTL-ja — një gabim që do t'i
dukej si i rastësishëm.

**Një drafti i padukshëm kthen njësoj `404`.** Nuk cache-ojmë "ekziston por nuk
është publik" veçmas. Rregulli i Fazës 2 mbetet: për të jashtmin, drafti dhe
inekzistenti janë e njëjta gjë, dhe cache-i nuk guxon të krijojë një kanal që i
dallon.

## 3. Teste

**Stampede**

- 50 kërkesa njëkohësisht mbi një çelës të ftohtë prodhojnë **një** grup query-sh,
  i numëruar me një spy mbi metodën e bazës
- bllokimi skadon: me bllokimin e vendosur me dorë dhe pa u lëshuar kurrë, kërkesat
  prapë ia dalin pas skadimit
- të 50 përgjigjet janë identike

**Penetration**

- një UUID inekzistent i kërkuar 50 herë prek bazën **një** herë
- publikimi e fshin çelësin negativ: `404` pastaj `200` pa pritur TTL
- një id i shformuar ende merr `400` nga `ParseUUIDPipe` dhe nuk shkruan asnjë
  çelës
- një draft kthen `404` dhe çelësi negativ **nuk** e dallon nga një i inekzistent

---

# Slice 6 — BullMQ

**Çfarë mëson:** se radhët të detyrojnë të shkruash kod që e duron të ekzekutohet
dy herë.

## 1. Pyetje për miratim: çfarë punë?

Spec-u e ndalon shtimin e punëve pa arsye biznesi, dhe arsyeja më e mirë —
skadimi i rezervimeve — i **takon Fazës 6**.

Dy mundësi, dhe duhet zgjedhur:

**(a) Faza 5 ngre vetëm infrastrukturën.** Radha, worker-i, fikja e qetë, dhe
testet e besueshmërisë mbi një punë diagnostike që nuk prek të dhëna biznesi.
Faza 6 shton punën e vërtetë në rreshtin e parë.

**(b) Faza 5 sjell një punë të vërtetë: pastrimin e `refresh_tokens`.**

E dyta ka një nevojë të vërtetë që ekziston tashmë. Faza 1 ndërtoi rotacionin e
refresh token-ave, ndaj tabela **vetëm rritet**: çdo rifreskim lë pas një rresht
të revokuar, dhe asgjë nuk e fshin kurrë. Nuk është rregull biznesi — është
mirëmbajtje — dhe është idempotente nga natyra (`DELETE` i atyre që kanë
skaduar).

**Rekomandimi: (b).** Një punë e vërtetë, e vogël, pa rregull biznesi të
trilluar, dhe tabela që rritet pa kufi është problem i ditës kur askush nuk e
pret.

Nëse e preferon (a), slice-i mbetet i njëjti pa seksionin 5.

## 2. Wiring

```ts
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [redisConfig.KEY],
      useFactory: (config: ConfigType<typeof redisConfig>) => ({
        connection: { host: config.host, port: config.port },
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 1000 },
          // Without these, Redis fills with the history of every job ever run.
          removeOnComplete: { age: 3600, count: 100 },
          removeOnFail: { age: 86400 },
        },
      }),
    }),
  ],
})
export class QueueModule {}
```

**`removeOnComplete` nuk është kursim, është mbrojtje.** BullMQ i mban punët e
përfunduara derisa t'i thuash të mos i mbajë. Me `noeviction`, një histori që
rritet pa kufi mbush memorien dhe pastaj **shkrimet dështojnë** — përfshirë
shkrimet e radhës. Kthehet i njëjti rregull i leksionit, seksioni 10.

**Dështimet mbahen më gjatë (24 h) se suksesët (1 h)**, sepse një punë e dështuar
është gjëja e vetme që do të duash të shohësh.

## 3. Prodhuesi

```ts
await this.cleanupQueue.add(
  'purge-expired-tokens',
  {},
  {
    // A deterministic jobId makes a second add a no-op while the first is known.
    jobId: `purge:${dayStamp()}`,
    repeat: { pattern: '0 * * * *' },
  },
);
```

## 4. Worker-i, dhe fikja e qetë

```ts
@Processor('cleanup')
export class CleanupProcessor extends WorkerHost implements OnModuleDestroy {
  private readonly logger = new Logger(CleanupProcessor.name);

  constructor(private readonly refreshTokenService: RefreshTokenService) {
    super();
  }

  async process(job: Job): Promise<{ deleted: number }> {
    const deleted = await this.refreshTokenService.purgeExpired();

    this.logger.log(`Purged ${String(deleted)} expired refresh tokens`);

    return { deleted };
  }

  // Let an in-flight job finish instead of being killed mid-transaction.
  async onModuleDestroy(): Promise<void> {
    await this.worker.close();
  }
}
```

**Fikja e qetë ka rëndësi më shumë se sa duket.** Pa `worker.close()`, `Ctrl+C`
mund të vrasë një punë në mes të një transaksioni. Postgres-i do të bëjë rollback
— ndaj të dhënat janë të sigurta — por bllokimi i punës te Redis rri derisa të
skadojë, dhe puna rifillon pa nevojë.

Nest-i ka tashmë `enableShutdownHooks()` nga Faza 0, ndaj `onModuleDestroy`
thirret vërtet. Ajo pjesë është e lidhur; ky slice vetëm e përdor.

## 5. Puna

```ts
// In RefreshTokenService
async purgeExpired(): Promise<number> {
  const { affected } = await this.refreshTokensRepo
    .createQueryBuilder()
    .delete()
    .where('expires_at < now()')
    .execute();

  return affected ?? 0;
}
```

**Idempotente nga natyra.** Ekzekutimi i dytë fshin zero rreshta. Nuk ka nevojë
për bookkeeping, nuk ka nevojë për kontroll gjendjeje — vetëm mungesë e pasojës
së dytë.

Kjo është forma më e mirë e një punë idempotente: jo "e sigurt sepse kontrollon",
por **e sigurt sepse nuk ka gjë për të kontrolluar.**

## 6. Besueshmëria, e demonstruar

| Veti | Si provohet |
| --- | --- |
| At-least-once | Një punë që hedh gabim provohet `attempts` herë |
| Exponential backoff | Vulat kohore mes provave rriten |
| Punë të vonuara | Një `delay` nuk ekzekutohet para kohe |
| Idempotenca | Puna thirret dy herë; pasoja është e njëjta |
| `jobId` i njëjtë | Dy `add` me të njëjtin id prodhojnë një punë |
| Fikja e qetë | `worker.close()` pret punën në fluturim |
| Mbijetesa e rindezjes | Punët ekzistojnë ende pas rindezjes së Redis-it (AOF) |

Rreshti i fundit është ai që justifikon `appendonly yes` të slice-it 1. Pa të, ai
test dështon — dhe kjo është mënyra si një vendim konfigurimi bëhet i provuar në
vend që i besuar.

## 7. Çfarë **nuk** bën kjo fazë

- **Pa publikim brenda transaksionit.** Leksioni, seksioni 12. Redis-i nuk bën
  rollback bashkë me Postgres-in; fiksi i vërtetë është outbox-i i Fazës 7.
- **Pa skadim rezervimesh.** Faza 6, me arsye biznesi dhe dizajn idempotence.
- **Pa dead-letter queue.** Faza 6 e vendos, kur të ketë një punë me pasojë
  biznesi që ia vlen të ruhet.
- **Pa worker të veçantë.** Worker-i rri në të njëjtin proces. Ndarja është
  bisedë e Fazës 10, kur imazhet dhe shkallëzimi bëhen të vërtetë.

---

# Vendime që presin miratim

| # | Pyetja | Rekomandimi |
| --- | --- | --- |
| Q1 | Një Redis apo dy (cache + radhë)? | **Një**, `noeviction`, TTL i detyrueshëm, hapësirë çelësash e kufizuar |
| Q2 | Fail open apo fail closed kur bie Redis? | **Fail open**, i loguar si `error` |
| Q3 | Punë në Fazën 5, apo vetëm infrastrukturë? | **Pastrimi i `refresh_tokens`** — nevojë e vërtetë, pa rregull biznesi |
| Q4 | Terminus për health check? | **Jo**, shtyhet në Fazën 10 kur duhet ndarja liveness/readiness |
| Q5 | TTL: 30 s listë / 10 s detaj? | Po, me rezervimin se detaji përmban inventar |
| Q6 | A invalidojnë rezervimet cache-in e detajit? | **Jo** — TTL e trajton; invalidimi do t'i hiqte cache-in pikërisht në pik |
| Q7 | Kufij veçmas për rrugët e autentikimit? | **Po**, 10/min, shumë nën kufirin publik |

---

# Regjistrimi i zbatimit

**Bërë dhe verifikuar, 2026-10-04.** `typecheck`, `typecheck:db`, `lint`,
`build` të pastra. **48 teste njësi** dhe **225 teste end-to-end** jeshile —
nga 202 para kësaj faze.

## Vendimet, siç u morën

| # | Pyetja | Vendimi |
| --- | --- | --- |
| Q1 | Një Redis apo dy | **Një**, `noeviction`, AOF, TTL i detyrueshëm |
| Q2 | Fail open apo closed | **Fail open**, i loguar si `error` |
| Q3 | Punë në Fazën 5 | **Pastrimi i `refresh_tokens`** |
| Q4 | Terminus | **Jo**, shtyhet në Fazën 10 |
| Q5 | TTL-të | 30 s listë, 10 s detaj, 10 s negativ |
| Q6 | Rezervimet invalidojnë? | **Jo** — TTL-ja e trajton |
| Q7 | Kufij veçmas për auth | **Po**, 10/min kundrejt 120/min |

## Katër gjetje gjatë zbatimit

Të katra janë i njëjti mësim: **verifiko kundrejt paketës së instaluar.**

**1. `ThrottlerStorage.increment` ka pesë argumente**, jo dy:
`(key, ttl, limit, blockDuration, throttlerName)`. Dhe `ttl` vjen në
**milisekonda**, ndërsa `timeToExpire` kthehet në **sekonda**. Verifikuar te
`node_modules/@nestjs/throttler/dist/throttler.service.js`, jo nga kujtesa.

**2. `ThrottlerStorageRecord` nuk ri-eksportohet** nga rrënja e paketës. Një
import i thellë te `dist/` është pikërisht si lindi bug-u i rxjs-it në Fazën 5
të mëparshme, ndaj tipi nxirret nga vetë ndërfaqja:

```ts
type ThrottlerRecord = Awaited<ReturnType<ThrottlerStorage['increment']>>;
```

**3. `import Redis from 'ioredis'` nuk kompilon** nën `nodenext`: eksporti i
parazgjedhur zgjidhet si namespace, jo si klasë. Duhet `import { Redis }`.

**4. BullMQ 6 e hoqi `repeat` nga `JobsOptions`.** Punët e përsëritura tani
kalojnë nëpër `queue.upsertJobScheduler(id, repeatOpts, template)`. Upsert-i
nën një id fiks është ajo që e ndal rinisjen e aplikacionit nga grumbullimi i
planifikimeve.

## Dy gjëra që ndryshuan nga plani

**Cache-i rri te controller-i, jo te service-i.** Një entitet i kaluar nëpër
JSON kthehet me `startsAt` si varg, dhe mapper-i pastaj thërret `.toISOString()`
mbi një varg. Përgjigjja e mapuar është tashmë JSON-safe. Rregulli i vërtetë i
seksionit 7 mbahet: cache-i shkruhet me dorë, për rrugë, dhe **jo** si
interceptor mbi çdo `GET`.

**Invalidimi i tier-it doli jashtë transaksionit.** E kisha shkruar brenda, që
është gabim: një lexim midis fshirjes dhe commit-it e rimbush çelësin me
rreshtin e vjetër, dhe pastaj i riu bën commit mbi një cache të vjetruar.
Commit, pastaj fshi.

## Verifikuar në një aplikacion që punon

```
GET /api/v1/health
{"status":"ok","database":"up","cache":"up","uptimeSeconds":5}

X-RateLimit-Limit: 120 · X-RateLimit-Remaining: 118 · X-RateLimit-Reset: 53

redis-cli config get maxmemory-policy  →  noeviction
redis-cli ttl cache:events:list        →  23
redis-cli --scan 'bull:maintenance:*'  →  repeat:purge-expired-tokens
```

## Teste që vlen t'i dish

- `does not reach the database on a hit` — ndryshon rreshtin prapa shpine dhe
  pret përgjigjen **e vjetër**. E vetmja mënyrë e ndershme ta provosh.
- `gives every key a TTL` — `redis.ttl(key) > 0`. Një çelës pa TTL është bug
  që nuk shfaqet kurrë vetë.
- `does not cache a deep page` — hapësira e çelësave duhet të mbetet e
  kufizuar, ndryshe `noeviction` bëhet bombë me sahat.
- `editing a tier invalidates the parent event, not the tier` — kurthi i
  seksionit 1 të slice-it 4.
- `ignores a forged X-Forwarded-For` — `trust proxy` i fikur, dhe testi që e
  mban të fikur derisa Faza 11 ta meritojë.
- `allows requests when Redis is unreachable` dhe `still serves both public
  routes` — dy testet që e regjistrojnë fail-open-in si vendim.

## Çfarë mbetet

- **`RATE_LIMIT_WINDOW_SECONDS` është dritare fikse.** Kufizimi i njohur
  (dyfishi i kufirit përreth kufirit të dritares) është pranuar te slice 2.
- **Matja e ngarkesës nuk u bë.** Cache-i u justifikua me volum, jo me latencë,
  dhe ai pohim meriton një numër — sa lidhje pool-i kursehen në pik.
- **`npm audit` raporton 5 dobësi** nga varësitë e reja tranzitive. Track-u i
  sigurisë e ka `npm audit` te faza "Later"; shënohet këtu që të mos harrohet.
