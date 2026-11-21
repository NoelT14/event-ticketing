import { WorkerHost } from '@nestjs/bullmq';
import type { Type } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants.js';
import { getMetadataArgsStorage } from 'typeorm';
import { ApiModule } from '../src/api.module.js';
import { PasswordResetProcessor } from '../src/auth/password-reset.processor.js';
import { KafkaEventConsumer } from '../src/kafka/kafka-event-consumer.js';
import { KafkaService } from '../src/kafka/kafka.service.js';
import { OutboxProcessor } from '../src/outbox/outbox.processor.js';
import { OutboxRelay } from '../src/outbox/outbox.relay.js';
import { OutboxScheduler } from '../src/outbox/outbox.scheduler.js';
import { MaintenanceProcessor } from '../src/queue/maintenance.processor.js';
import { MaintenanceScheduler } from '../src/queue/maintenance.scheduler.js';
import { ReservationExpiryConsumer } from '../src/reservation/reservation-expiry.consumer.js';
import { ReservationExpiryProcessor } from '../src/reservation/reservation-expiry.processor.js';
import { ReservationExpiryScheduler } from '../src/reservation/reservation-expiry.scheduler.js';
import { TicketSalesProjector } from '../src/sales/ticket-sales.projector.js';
import { SeedModule } from '../src/scripts/seed.module.js';
import { WorkerModule } from '../src/worker.module.js';

// Everything that runs without an HTTP request: it belongs in the worker and nowhere in the API.
const BACKGROUND: Type<unknown>[] = [
  KafkaService,
  MaintenanceProcessor,
  MaintenanceScheduler,
  OutboxRelay,
  OutboxProcessor,
  OutboxScheduler,
  ReservationExpiryProcessor,
  ReservationExpiryScheduler,
  ReservationExpiryConsumer,
  TicketSalesProjector,
  PasswordResetProcessor,
];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function providerClass(provider: unknown): Type<unknown> | undefined {
  if (typeof provider === 'function') {
    return provider as Type<unknown>;
  }
  if (!isObject(provider)) {
    return undefined;
  }
  if (typeof provider.useClass === 'function') {
    return provider.useClass as Type<unknown>;
  }
  return typeof provider.provide === 'function' ? (provider.provide as Type<unknown>) : undefined;
}

// A TypeOrmModule.forFeature repository provider names its entity here.
function providerEntity(provider: unknown): Function | undefined {
  if (!isObject(provider) || !isObject(provider.targetEntitySchema)) {
    return undefined;
  }
  const target = provider.targetEntitySchema.target;
  return typeof target === 'function' ? target : undefined;
}

interface Reachable {
  providers: Set<Type<unknown>>;
  entities: Set<Function>;
}

// Read from the module declarations, so no connection is opened and nothing starts.
function reachableFrom(root: Type<unknown>): Reachable {
  const reachable: Reachable = { providers: new Set(), entities: new Set() };
  const visited = new Set<unknown>();

  const visit = (entry: unknown): void => {
    // A promise is ConfigModule.forRoot: configuration, no providers of ours.
    if (visited.has(entry) || entry instanceof Promise) {
      return;
    }
    visited.add(entry);

    let imports: unknown[];
    let providers: unknown[];
    if (typeof entry === 'function') {
      imports = asList(Reflect.getMetadata(MODULE_METADATA.IMPORTS, entry));
      providers = asList(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, entry));
    } else if (isObject(entry) && typeof entry.forwardRef === 'function') {
      visit((entry.forwardRef as () => unknown)());
      return;
    } else if (isObject(entry) && typeof entry.module === 'function') {
      visit(entry.module);
      imports = asList(entry.imports);
      providers = asList(entry.providers);
    } else {
      return;
    }

    for (const provider of providers) {
      const cls = providerClass(provider);
      if (cls !== undefined) {
        reachable.providers.add(cls);
      }
      const entity = providerEntity(provider);
      if (entity !== undefined) {
        reachable.entities.add(entity);
      }
    }
    imports.forEach(visit);
  };

  visit(root);
  return reachable;
}

// TypeORM refuses to start when a registered entity relates to one that is not registered.
function missingRelationTargets(entities: Set<Function>): string[] {
  const missing: string[] = [];
  for (const relation of getMetadataArgsStorage().relations) {
    if (typeof relation.target !== 'function' || !entities.has(relation.target)) {
      continue;
    }
    const type: unknown = relation.type;
    // Relations are declared as `() => Entity`; an arrow function has no prototype.
    const related: unknown =
      typeof type === 'function' && type.prototype === undefined ? (type as () => unknown)() : type;
    if (typeof related === 'function' && !entities.has(related)) {
      missing.push(`${relation.target.name}#${relation.propertyName} -> ${related.name}`);
    }
  }
  return missing;
}

describe('process split', () => {
  it('the API holds no Kafka client, BullMQ worker, consumer, schedule or relay', () => {
    const { providers } = reachableFrom(ApiModule);

    expect(BACKGROUND.filter((cls) => providers.has(cls)).map((cls) => cls.name)).toEqual([]);

    // Catches a background class added later that is not on the list above.
    const runners = [...providers].filter(
      (cls) =>
        cls.prototype instanceof WorkerHost || cls.prototype instanceof KafkaEventConsumer,
    );
    expect(runners.map((cls) => cls.name)).toEqual([]);
  });

  it('the worker holds every one of them', () => {
    const { providers } = reachableFrom(WorkerModule);

    expect(BACKGROUND.filter((cls) => !providers.has(cls)).map((cls) => cls.name)).toEqual([]);
  });

  it.each([
    ['ApiModule', ApiModule],
    ['WorkerModule', WorkerModule],
    ['SeedModule', SeedModule],
  ])('%s registers every entity its relations point to', (_name, root) => {
    expect(missingRelationTargets(reachableFrom(root).entities)).toEqual([]);
  });
});
