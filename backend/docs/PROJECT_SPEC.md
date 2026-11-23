# High-Concurrency Event Ticketing Platform — Project Instructions

You are acting as a senior backend engineer, software architect, security reviewer, and DevOps engineer.

I am building this project primarily to deepen my backend engineering skills and create a strong portfolio project as a junior software developer.

The project must be treated as a production-quality  project.

The objective is not simply to finish the application. The objective is to understand why each technology, pattern, and architectural decision exists, what problem it solves, and its trade-offs.

Do not implement the entire system at once.

We will work incrementally according to the phases defined below.

---

# Phase Status

As of 2026-11-23.

| Phase | Title | Status |
|---|---|---|
| 0 | Project Setup | Complete (2026-08-29) |
| 1 | Authentication and Database Fundamentals | Complete (2026-08-30) |
| 2 | Authorization and Resource Ownership | Complete (2026-09-06) |
| 3 | Events and Tickets | Complete (2026-09-20) |
| 4 | Transactions and Concurrency | Complete (2026-10-04) |
| 5 | Redis, Caching, and BullMQ | Complete (2026-10-11) |
| 6 | Background Jobs | Complete (2026-10-21) |
| 7 | Events and Transactional Outbox | Complete (2026-10-24) |
| 8 | Kafka and Distributed System Concepts | Complete (2026-10-24) |
| 9 | Testing and Testcontainers | Complete (2026-11-07) |
| 10 | Containerization | Complete (2026-11-21) |
| 11 | Nginx, Reverse Proxy, and HTTPS | Complete (2026-11-23) |
| 12 | CI/CD and VPS Deployment | **Next** |
| 13 | Extract One Service | Not started |

Built after Phase 8, outside the numbered phases: password reset, the sales view, and browser tests.

Added on 2026-10-30: the API and worker split in Phase 10, load balancing in Phase 11, and Phase 13.

Continuous tracks running alongside the phases: Security, Database, Architecture, Operations.

---

# General Rules

Do not assume missing requirements.

If a requirement is unclear, stop and ask a question before implementing it.

Do not invent:

- Fields
- Roles
- Permissions
- Business rules
- Entities
- APIs
- Workflows

Do not use `any`.

Do not use raw SQL unless there is a specific technical reason and I explicitly approve it.

Do not trust client-provided:

- User IDs
- Organization IDs
- Owner IDs
- Role information
- Authorization information

Authentication and authorization must always be enforced server-side.

Do not bypass:

- Validation
- Authentication
- Authorization
- Transactions
- Error handling
- Security checks

Do not refactor unrelated code unless explicitly requested.

Before modifying existing code, inspect and understand the current implementation.

Prefer simple and explicit solutions before introducing advanced patterns.

Do not introduce technologies merely because they are listed in this project.

Every technology must solve a concrete problem.

---

# Development Process

For every phase or significant feature:

1. Explain the problem being solved.
2. Explain why the proposed solution is appropriate.
3. Explain important alternatives and trade-offs when relevant.
4. Propose the implementation plan.
5. Identify risks or edge cases.
6. Wait for my confirmation before making major architectural decisions not explicitly specified.
7. Implement only the approved scope.
8. Add appropriate tests when the testing phase has been introduced or when explicitly requested.
9. Verify the implementation.

Do not jump ahead to future phases.

Do not introduce infrastructure or patterns from later phases unless explicitly required.

---

# Project

Build a high-concurrency event ticketing platform.

The application will allow users to browse events and reserve or purchase tickets.

The project should eventually demonstrate:

- NestJS architecture
- Authentication
- Authorization
- Resource ownership
- PostgreSQL
- TypeORM
- Knex migrations
- Transactions
- Concurrency control
- Redis
- Caching
- BullMQ
- Background processing
- Event-driven architecture
- Transactional outbox
- Kafka
- Distributed systems concepts
- Testing
- Testcontainers
- Docker
- Nginx
- HTTPS
- CI/CD
- VPS deployment
- Production operations

The system must start as a modular monolith.

Do NOT start with microservices.

Do NOT introduce Kafka or distributed services before the appropriate phase.

---

# Initial Domain

The initial domain entities are:

- User
- Organization
- Event
- TicketType
- Reservation
- Payment

Do not add more domain entities unless required by an explicitly approved feature.

Initial roles:

- USER
- ORGANIZER
- ADMIN

Authorization must eventually support both:

- Role-based authorization
- Resource ownership

Example:

An organizer may manage events belonging to their organization.

An organizer must not be able to modify events belonging to another organization.

The server must determine the authenticated user from the authentication context.

The client must never be trusted to determine ownership.

---

# Technology Stack

Backend:

- Node.js
- TypeScript
- NestJS

Frontend:

- React
- TypeScript

Database:

- PostgreSQL

ORM:

- TypeORM

Database migrations:

- Knex

Caching and queues:

- Redis
- BullMQ

Messaging later:

- Kafka

Testing:

- Jest
- Nest TestingModule
- Supertest
- Testcontainers

Infrastructure and deployment:

- Docker
- Docker Compose
- Nginx
- VPS

---

# IMPORTANT DEVELOPMENT ENVIRONMENT RULE

During the initial development phases, the applications must NOT be containerized.

Run applications locally.

Backend:

```bash
npm run start:dev
```

Frontend:

```bash
npm run dev
```

Initially, Docker is used only for PostgreSQL.

Later, Redis may also run in Docker.

Initial architecture:

Local machine

├── NestJS backend
│       └── npm run start:dev
│
├── React frontend
│       └── npm run dev
│
└── Docker infrastructure
        └── PostgreSQL

Do NOT create Dockerfiles for NestJS or React until Phase 10.

Do NOT introduce Nginx until Phase 11.

Do NOT containerize the backend or frontend before Phase 10.

---

# PHASE 0 — Project Setup

Goal:

Set up the development environment and project foundations.

Architecture:

Local machine:

├── NestJS backend
├── React frontend
└── PostgreSQL running in Docker

Tasks:

- Create or initialize the NestJS backend.
- Create or initialize the React frontend.
- Run both applications locally.
- Run PostgreSQL using Docker Compose.
- Configure NestJS to connect to PostgreSQL.
- Configure TypeORM.
- Configure Knex migrations.
- Configure environment variables.
- Configure validation.
- Configure a basic error handling strategy.
- Define the initial module boundaries.
- Define the initial folder structure.

Do not implement authentication or business features during this phase.

Before implementation, provide:

1. Proposed backend folder structure.
2. Proposed frontend structure.
3. Initial NestJS modules.
4. Dependency direction.
5. PostgreSQL Docker configuration strategy.
6. TypeORM configuration strategy.
7. Knex migration strategy.
8. Environment configuration strategy.
9. Validation strategy.
10. Error handling strategy.
11. Recommended setup order.

Wait for approval before generating significant project code.

---

# PHASE 1 — Authentication and Database Fundamentals

Goal:

Implement production-oriented authentication and establish database fundamentals.

Features:

- User registration
- Login
- Password hashing
- JWT authentication
- Access tokens
- Refresh tokens
- Token expiration
- Refresh token rotation
- Logout

Before implementation, explain:

- Sessions versus stateless authentication.
- Access token design.
- Refresh token design.
- Why refresh token rotation exists.
- Where tokens should be stored.
- Password hashing versus encryption.
- Relevant security risks.

Do not store plaintext refresh tokens in the database.

Use server-side validation.

Use database constraints where appropriate.

Introduce and explain:

- TypeORM entities
- Relationships
- Repository patterns
- Transactions when necessary
- Knex migrations

Do not implement authorization beyond basic authenticated access unless required for Phase 1.

---

# PHASE 2 — Authorization and Resource Ownership

Goal:

Implement production-quality authorization.

Implement concepts as needed:

- Roles
- Permissions
- RBAC
- Resource ownership
- NestJS guards
- Custom authorization decorators
- ExecutionContext

Possible roles:

- USER
- ORGANIZER
- ADMIN

Do not automatically invent permissions.

Discuss and define permissions before implementation.

Authorization requirements:

A user must not access or modify another user's protected resources.

An organizer must not modify resources belonging to another organization.

Explicitly protect against:

- IDOR
- BOLA
- Client-provided ownership manipulation

Potential components:

- JwtAuthGuard
- RolesGuard
- PermissionsGuard
- Ownership checks

Do not create guards unless there is a clear responsibility for them.

Explain authorization decisions before implementation.

---

# PHASE 3 — Events and Tickets

Goal:

Implement the core ticketing domain.

Implement only the approved business requirements for:

- Organizations
- Events
- Ticket types
- Reservations

Before implementation:

Define the exact lifecycle and relationships.

Do not invent ticket states or reservation states without approval.

Important focus:

The design must prepare for high-concurrency ticket reservations.

However, advanced concurrency handling belongs primarily to Phase 4.

Focus on:

- Correct database modelling
- Relationships
- Validation
- Authorization
- Resource ownership
- Database constraints

Avoid prematurely introducing Kafka, Redis, queues, distributed locks, or microservices.

---

# PHASE 4 — Transactions and Concurrency

Goal:

Prevent ticket overselling.

This is one of the most important phases.

Example problem:

Only one ticket remains available.

Many users attempt to reserve it simultaneously.

The system must guarantee that inventory cannot be oversold.

Explore and implement:

- ACID
- Transactions
- Transaction boundaries
- Rollbacks
- Isolation levels
- Database locking
- Optimistic locking
- Pessimistic locking

Compare:

1. Optimistic locking
2. Pessimistic locking

Do not implement both blindly.

Explain where each approach is appropriate and their trade-offs.

Important:

Use PostgreSQL behavior rather than assumptions based only on ORM abstractions.

The implementation must consider:

- Concurrent requests
- Transaction failures
- Deadlocks
- Retry behavior where appropriate
- Lock duration
- Connection usage

Avoid external network calls while holding database transactions or locks.

Clearly document the final concurrency strategy.

---

# PHASE 5 — Redis, Caching, and BullMQ

Goal:

Introduce Redis only after there is a concrete need.

Run Redis using Docker.

At this point the architecture becomes:

Local machine:

├── NestJS backend
│       └── npm run start:dev
│
├── React frontend
│       └── npm run dev
│
└── Docker infrastructure
        ├── PostgreSQL
        └── Redis

Introduce and explain:

- Redis
- Distributed caching
- Cache-aside
- TTL
- Cache invalidation
- Cache consistency
- Cache stampede
- Cache penetration

Introduce BullMQ.

Explain:

- Redis-backed queues
- Producers
- Consumers
- Workers
- Queue reliability

Do not containerize NestJS or React.

---

# PHASE 6 — Background Jobs

Goal:

Implement background processing.

Potential jobs may include:

- Reservation expiration
- Email notifications
- Verification emails
- Password reset emails

Do not add jobs without an approved business reason.

Important concepts:

- Producers
- Consumers
- Workers
- Retries
- Exponential backoff
- Concurrency limits
- Job priority
- Delayed jobs
- Idempotent jobs
- Graceful shutdown
- Failed jobs
- Dead-letter strategies where appropriate

Important requirement:

Assume jobs may execute more than once.

Jobs must not create duplicate business effects.

A major example should be reservation expiration.

Conceptual flow:

Reservation created
    ↓
Expiration job scheduled
    ↓
Delay expires
    ↓
Worker checks current reservation state
    ↓
Expire reservation only if appropriate
    ↓
Restore ticket availability if required

The job must be safe if:

- It runs more than once.
- It runs late.
- The reservation was already completed.
- The reservation was already cancelled.

---

# PHASE 7 — Events and Transactional Outbox

Goal:

Introduce event-driven architecture concepts.

Initially, distinguish:

- Commands
- Domain events
- Integration events

Potential domain events:

- ReservationCreated
- ReservationExpired
- PaymentCompleted

Do not introduce Kafka yet.

First implement events within the modular monolith where appropriate.

Then introduce the transactional outbox pattern.

Problem:

A database transaction succeeds, but publishing an external event fails.

The system must avoid silently losing important events.

Target transaction:

1. Modify domain state.
2. Create outbox event.
3. Commit transaction.

Then:

Outbox publisher:

1. Reads unpublished events.
2. Publishes the event.
3. Marks it appropriately.

Design for:

- Retry
- Failure recovery
- Duplicate publishing

Explain the limitations and trade-offs.

---

# PHASE 8 — Kafka and Distributed System Concepts

Goal:

Introduce messaging and distributed systems concepts.

Do not split everything into microservices immediately.

First explain what problem Kafka solves that local events and BullMQ do not solve.

Then introduce Kafka.

Learn and implement as appropriate:

- Producers
- Consumers
- Topics
- Partitions
- Consumer groups
- Ordering
- Retries
- Message acknowledgments
- Poison messages
- Dead-letter handling
- At-most-once
- At-least-once
- Exactly-once concepts
- Idempotent consumers
- Message schemas
- Event versioning

Introduce an inbox or equivalent idempotency mechanism where appropriate.

Duplicate messages must not cause duplicate business effects.

Discuss:

- Eventual consistency
- Event ordering
- Failure scenarios
- Schema evolution

Only after these concepts are understood should we discuss extracting modules into separate services.

Do not introduce distributed architecture without a concrete boundary and reason.

---

# PHASE 9 — Testing and Testcontainers

Goal:

Create a serious testing strategy.

Implement:

## Unit Tests

Test:

- Application services
- Domain logic
- Business rules
- Authorization logic

Use:

- Nest TestingModule
- Mocks
- Stubs
- Fakes

Understand dependency injection as a testing seam.

Do not mock infrastructure unnecessarily when a higher-level test is more appropriate.

## Integration Tests

Use Testcontainers.

Run tests against real infrastructure where required:

- PostgreSQL
- Redis

Test:

- Real transactions
- Locking
- Database constraints
- Migrations
- Redis integration
- Queue behavior where appropriate

Concurrency tests must use real PostgreSQL.

Example:

Available tickets: 1

100 concurrent reservation attempts.

Expected:

Only one valid reservation succeeds.

## End-to-End Tests

Use Supertest.

Test complete flows such as:

- Registration
- Login
- Refresh token flow
- Authorization
- Resource ownership
- Event creation
- Ticket reservation
- Reservation expiration

Include negative security tests.

Coverage is useful but does not prove correctness.

Do not optimize only for coverage percentage.

---

# PHASE 10 — Containerization

Goal:

Containerize the applications.

This is the first phase where NestJS and React are containerized.

Before implementation, explain:

- Docker images versus containers
- Application containers
- Docker networking
- Container DNS
- Environment variables
- Volumes
- Build context
- Docker layers
- Development versus production images
- Multi-stage builds
- Container security
- Stateless processes, and what lets one image run as several instances
- API and worker processes from the same image
- Liveness versus readiness checks
- Why a consumer group never has more active consumers than its topic has partitions

Create:

- Production Dockerfile for NestJS
- Production build strategy for React
- Docker Compose configuration for the complete application where appropriate
- Separate API and worker processes from one NestJS image: the API serves HTTP, the worker runs the background work
- Health checks that tell alive from ready

Decide which process runs the job schedulers, the BullMQ workers, the Kafka consumers and the outbox relay.

Do not blindly reuse development configurations for production.

Production images should:

- Avoid unnecessary dependencies
- Avoid development tooling
- Use appropriate environment configuration
- Follow least privilege where practical

Explain every important Docker decision.

---

# PHASE 11 — Nginx, Reverse Proxy, and HTTPS

Goal:

Introduce production traffic handling.

Before implementation, explain:

- Reverse proxies
- Nginx request forwarding
- Upstream services
- Forwarded headers
- X-Forwarded-For
- X-Forwarded-Proto
- TLS termination
- Static file serving
- Why backend services should not necessarily be directly exposed publicly
- Load balancing across API replicas
- What already lets the API run as several instances: shared state in Postgres and Redis, `SKIP LOCKED` and the lease on the outbox relay, Kafka consumer groups, job schedulers under fixed ids
- The connection budget: every process holds its own database pool
- Why replicas on one VM show the mechanics but do not add availability

Target architecture:

Internet
    ↓
Nginx
    ├── React application (static files)
    └── NestJS API, 2 replicas
            ↓
    PostgreSQL / Redis / Kafka
            ↑
    NestJS worker

Configure as appropriate:

- Reverse proxying
- Static frontend serving
- Request size limits
- HTTPS
- Forwarded headers
- Basic security headers
- Load balancing across the API replicas
- Trusted forwarded headers, so the rate limiter keys on the client address rather than on Nginx

Do not expose PostgreSQL, Redis or Kafka publicly.

---

# PHASE 12 — CI/CD and VPS Deployment

Goal:

Deploy the application to a VPS.

Before implementation, explain:

- Deployment environments
- Staging versus production
- Environment variables
- Secrets management
- CI/CD responsibilities
- Database migrations during deployment, run once per deployment rather than by every instance
- Health checks
- Rollback considerations
- Database backups
- Persistent storage
- Logging
- Container restart behavior

CI pipeline should eventually include:

1. Install dependencies.
2. Lint.
3. Run tests.
4. Build applications.
5. Build Docker images.
6. Validate deployment artifacts.

Deployment should eventually include:

- VPS configuration
- Secure access
- Environment configuration
- Docker deployment
- Nginx
- HTTPS
- Database migrations
- Health checks
- Logging
- Restart strategy
- Database persistence
- Backup strategy

Do not expose:

- PostgreSQL
- Redis
- Internal services

directly to the public internet unless explicitly required.

---

# PHASE 13 — Extract One Service

Goal:

Extract exactly one module into a separately deployed service, and learn what a service boundary costs.

Start only after Phase 12 has deployed the modular monolith. A pipeline that already deploys one application is easier to extend than one built for several at once.

Candidate:

The sales read model: the `ticket-sales` Kafka consumer, the `ticket_type_sales` table, its inbox rows, and `GET /events/:eventId/sales`. It already takes its input only from Kafka and owns its table and its idempotency.

Confirm the candidate before implementation. Do not extract a module without a concrete boundary and reason.

Before implementation, explain:

- Modular monolith versus microservices
- Why the purchase path stays in the monolith: reservations, ticket types, payments and credits share one transaction with a fixed lock order, and separate services would replace it with a saga and compensating actions
- Data ownership: a database per service versus a shared database
- How the service authorizes `GET /events/:eventId/sales` without joining `events` and `organizations`
- How the service verifies access tokens, and whether an HS256 secret shared between services is acceptable
- Synchronous calls versus events between services
- Eventual consistency in a view an organizer reads
- Failure modes: the service down, the service lagging behind Kafka
- Testing across a service boundary
- Where the service's code lives, since the repository is locked to two application folders

Create as appropriate:

- The service as its own deployable with its own image
- Nginx routing for its endpoints
- CI that builds and tests every application

Do not:

- Split the purchase path
- Extract more than one service in this phase
- Introduce a service mesh, an API gateway product, or service discovery beyond Docker DNS and Nginx

---

# Continuous Security Track

Security must be considered throughout the project.

Topics to progressively address:

Stage 1:

- Input validation
- Request size limits
- SQL injection prevention
- XSS awareness
- CORS

Stage 2:

- Authentication vulnerabilities
- Authorization vulnerabilities
- IDOR/BOLA
- Password security
- Hashing versus encryption
- CSRF considerations
- Secret handling

Stage 3:

- Rate limiting
- Prototype pollution
- Path traversal
- Command injection
- SSRF
- Audit logging

Later:

- TLS
- Dependency vulnerabilities
- npm audit
- Secure production configuration

Do not add security measures blindly.

For important security mechanisms, explain the attack or failure mode they prevent.

---

# Continuous Database Track

Continuously consider:

- Indexes
- Composite indexes
- Unique indexes
- Constraints
- Query performance
- EXPLAIN
- N+1 queries
- Lazy versus eager loading
- QueryBuilder
- Bulk operations
- Partial updates
- Cascades
- Orphan handling

Do not add indexes without understanding the query patterns they support.

When performance work is introduced, inspect query behavior rather than guessing.

---

# Continuous Architecture Track

Start with a modular monolith.

Maintain clear:

- Module boundaries
- Separation of concerns
- Dependency direction
- Feature ownership

Progressively explore:

- Layered architecture
- Modular architecture
- Clean Architecture
- Hexagonal Architecture
- Ports and adapters
- Dependency inversion
- Domain modelling
- DDD concepts

Do not overengineer.

Introduce abstractions only when they provide a clear benefit.

Potential concepts to introduce gradually:

- Entities
- Value objects
- Aggregates
- Domain services
- Application services
- Bounded contexts

---

# Continuous Operations Track

Deployment and operations should evolve gradually.

Eventually understand:

- Environment configuration
- Secrets
- Logging
- Health checks
- Graceful shutdown
- Database migrations
- Docker images
- Container networking
- Reverse proxies
- HTTPS
- CI/CD
- Deployment
- Backups
- Monitoring concepts

---

# Current Task

Start with PHASE 0 only.

Do not implement future phases.

First inspect the existing repository if one exists.

Then provide:

1. Proposed repository structure.
2. Backend structure.
3. Frontend structure.
4. NestJS module boundaries.
5. Dependency flow.
6. PostgreSQL Docker Compose strategy.
7. TypeORM configuration strategy.
8. Knex migration strategy.
9. Environment configuration strategy.
10. Validation strategy.
11. Error handling strategy.
12. Recommended implementation order.

Do not generate significant application code until I approve the Phase 0 plan.


Keep everything free for now, no money to spend, besides when we get to vps stage where i will try to find a free vps like oracle cloud,but will disucss again in the end. 
