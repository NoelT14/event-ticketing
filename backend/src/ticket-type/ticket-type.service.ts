import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, FindOptionsWhere, Repository } from 'typeorm';
import type { AuthenticatedUser } from '../auth/authenticated-request.js';
import { EventService } from '../event/event.service.js';
import { Role } from '../users/role.js';
import type {
  CreateTicketTypeDto,
  UpdateTicketTypeDto,
} from './dto/ticket-type.dto.js';
import { TicketType } from './ticket-type.entity.js';
import { isUniqueViolation } from '../database/postgres-error.js';
import { cacheKeys } from '../cache/cache-keys.js';
import { CacheService } from '../cache/cache.service.js';

const TICKET_TYPE_NOT_FOUND = 'Ticket type not found';
const NAME_UNIQUE_INDEX = 'ticket_types_event_id_name_unique';

@Injectable()
export class TicketTypeService {
  constructor(
    @InjectRepository(TicketType)
    private readonly ticketTypesRepo: Repository<TicketType>,
    private readonly eventService: EventService,
    private readonly dataSource: DataSource,
    private readonly cacheService: CacheService,
  ) { }

  async createForEvent(
    eventId: string,
    caller: AuthenticatedUser,
    dto: CreateTicketTypeDto,
  ): Promise<TicketType> {
    const event = await this.eventService.findforCaller(eventId, caller);

    try {
      const ticket = await this.ticketTypesRepo.save(
        this.ticketTypesRepo.create({
          eventId: event.id,
          name: dto.name,
          priceCredits: dto.priceCredits,
          quantityTotal: dto.quantityTotal,
          quantityAvailable: dto.quantityTotal,
        }),
      );

      // Tiers are only read inside the event detail, so that key is stale.
      await this.cacheService.forget(cacheKeys.eventDetail(event.id));

      return ticket;
    } catch (error: unknown) {
      if (isUniqueViolation(error, NAME_UNIQUE_INDEX)) {
        throw new ConflictException('Ticket type name already taken');
      }

      throw error;
    }
  }

  // Section 5. Scoped read, then the capacity arithmetic:
  //   sold = quantityTotal - quantityAvailable
  //   newAvailable = newTotal - sold, and reject when that would be negative.
  async updateForCaller(
    id: string,
    caller: AuthenticatedUser,
    dto: UpdateTicketTypeDto,
  ): Promise<TicketType> {
    const saved = await this.dataSource.transaction(async (manager) => {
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

      if (ticketType === null) {
        throw new NotFoundException(TICKET_TYPE_NOT_FOUND);
      }

      const sold = ticketType.quantityTotal - ticketType.quantityAvailable;
      const nextTotal = dto.quantityTotal ?? ticketType.quantityTotal;

      if (nextTotal < sold) {
        throw new BadRequestException(
          `Cannot reduce capacity below ${String(sold)} already reserved`,
        );
      }

      ticketType.name = dto.name ?? ticketType.name;
      ticketType.priceCredits = dto.priceCredits ?? ticketType.priceCredits;
      ticketType.quantityTotal = nextTotal;
      ticketType.quantityAvailable = nextTotal - sold;

      try {
        return await manager.save(ticketType);
      } catch (error) {
        if (isUniqueViolation(error, NAME_UNIQUE_INDEX)) {
          throw new ConflictException('Ticket type name already taken');
        }

        throw error;
      }
    });

    // After the commit: inside it, a read could re-cache the row being replaced.
    await this.cacheService.forget(cacheKeys.eventDetail(saved.eventId));

    return saved;
  }

  private scopeFor(
    id: string,
    caller: AuthenticatedUser,
  ): FindOptionsWhere<TicketType> {
    if (caller.role === Role.Admin) {
      return { id };
    }

    if (caller.organizationId === null) {
      throw new NotFoundException(TICKET_TYPE_NOT_FOUND);
    }

    return { id, event: { organizationId: caller.organizationId } };
  }
}
