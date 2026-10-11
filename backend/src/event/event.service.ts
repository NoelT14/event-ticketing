import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, Repository } from 'typeorm';
import { Event } from './event.entity.js';
import { CreateEventDto, UpdateEventDto } from './dto/event.dto.js';
import { AuthenticatedUser } from '../auth/authenticated-request.js';
import { isForeignKeyViolation } from '../database/postgres-error.js';
import { canReach } from '../organization/organization.service.js';
import { EventStatus } from './events-status.js';
import { Role } from '../users/role.js';
import { TicketType } from '../ticket-type/ticket-type.entity.js';
import { cacheKeys } from '../cache/cache-keys.js';
import { CacheService } from '../cache/cache.service.js';

const EVENT_NOT_FOUND = 'Event not found';
const ORGANIZATION_NOT_FOUND = 'Organization not found';
const ORGANIZATION_FK = 'events_organization_id_foreign';

@Injectable()
export class EventService {
  constructor(
    @InjectRepository(Event)
    private readonly eventsRepo: Repository<Event>,
    @InjectRepository(TicketType)
    private readonly ticketTypesRepo: Repository<TicketType>,
    private readonly cacheService: CacheService,
  ) { }

  async createForOganizer(
    dto: CreateEventDto,
    caller: AuthenticatedUser,
    organizationId: string,
  ): Promise<Event> {
    if (!canReach(organizationId, caller)) {
      throw new NotFoundException(ORGANIZATION_NOT_FOUND);
    }

    assertDateOrder(dto.startsAt, dto.endsAt);

    try {
      return await this.eventsRepo.save(
        this.eventsRepo.create({
          organizationId,
          name: dto.name,
          description: dto.description ?? null,
          startsAt: dto.startsAt,
          endsAt: dto.endsAt,
          status: EventStatus.Draft,
        }),
      );
    } catch (error) {
      // canReach passes an ADMIN through for any id, including one that does
      // not exist. Let the foreign key decide rather than checking first,
      // which would be a race.
      if (isForeignKeyViolation(error, ORGANIZATION_FK)) {
        throw new NotFoundException(ORGANIZATION_NOT_FOUND);
      }

      throw error;
    }
  }

  async findforCaller(id: string, caller: AuthenticatedUser): Promise<Event> {
    const event = await this.eventsRepo.findOne({
      where: this.findScopeFor(id, caller),
    });

    if (event === null) {
      throw new NotFoundException(EVENT_NOT_FOUND);
    }
    return event;
  }

  async updateForCaller(
    id: string,
    caller: AuthenticatedUser,
    dto: UpdateEventDto,
  ): Promise<Event> {
    const event = await this.findforCaller(id, caller);

    const startsAt = dto.startsAt ?? event.startsAt;
    const endsAt = dto.endsAt ?? event.endsAt;

    assertDateOrder(startsAt, endsAt);

    Object.assign(event, {
      name: dto.name ?? event.name,
      description: dto.description ?? event.description,
      startsAt,
      endsAt,
    });

    const saved = await this.eventsRepo.save(event);

    await this.cacheService.forget(
      cacheKeys.eventDetail(saved.id),
      cacheKeys.eventsFirstPage(),
    );

    return saved;
  }

  async publishForCaller(
    id: string,
    caller: AuthenticatedUser,
  ): Promise<Event> {
    const event = await this.findforCaller(id, caller);

    if (event.status === EventStatus.Published) {
      throw new ConflictException('Event is already published');
    }

    const tierCount = await this.ticketTypesRepo.countBy({ eventId: event.id });

    if (tierCount === 0) {
      throw new ConflictException(
        'Cannot publish an event with no ticket types',
      );
    }

    event.status = EventStatus.Published;

    const published = await this.eventsRepo.save(event);

    await this.cacheService.forget(
      cacheKeys.eventDetail(published.id),
      cacheKeys.eventMissing(published.id),
      cacheKeys.eventsFirstPage(),
    );

    return published;
  }

  private findScopeFor(
    id: string,
    caller: AuthenticatedUser,
  ): FindOptionsWhere<Event> {
    if (caller.role === Role.Admin) {
      return { id };
    }
    if (caller.organizationId === null) {
      throw new NotFoundException(EVENT_NOT_FOUND);
    }

    return { id, organizationId: caller.organizationId };
  }

  async listPublished(
    limit: number,
    offset: number,
  ): Promise<[Event[], number]> {
    return this.eventsRepo.findAndCount({
      where: { status: EventStatus.Published },
      order: { startsAt: 'ASC', id: 'ASC' },
      take: limit,
      skip: offset,
    });
  }

  async findPublishedById(id: string): Promise<Event> {
    const event = await this.eventsRepo.findOne({
      where: { id, status: EventStatus.Published },
    });
    if (event === null) {
      throw new NotFoundException(EVENT_NOT_FOUND);
    }

    return event;
  }

  async listTicketTypes(eventId: string): Promise<TicketType[]> {
    return this.ticketTypesRepo.find({
      where: { eventId },
      order: { priceCredits: 'ASC', name: 'ASC' },
    });
  }

  async listForOrganization(
    organizationId: string,
    caller: AuthenticatedUser,
    limit: number,
    offset: number,
  ): Promise<[Event[], number]> {
    if (!canReach(organizationId, caller)) {
      throw new NotFoundException(ORGANIZATION_NOT_FOUND);
    }

    return this.eventsRepo.findAndCount({
      where: { organizationId },
      order: { startsAt: 'ASC', id: 'ASC' },
      take: limit,
      skip: offset,
    });
  }
}

function assertDateOrder(startsAt: Date, endsAt: Date): void {
  if (endsAt.getTime() <= startsAt.getTime()) {
    throw new BadRequestException('endsAt must be after startsAt');
  }
}
