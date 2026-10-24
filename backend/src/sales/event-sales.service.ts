import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { AuthenticatedUser } from '../auth/authenticated-request.js';
import { Role } from '../users/role.js';
import type {
  EventSalesResponse,
  TicketTypeSalesResponse,
} from './dto/event-sales-response.dto.js';

const EVENT_NOT_FOUND = 'Event not found';

interface SalesRow {
  ticket_type_id: string | null;
  name: string | null;
  tickets_sold: number;
  credits_earned: number;
}

@Injectable()
export class EventSalesService {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  async forCaller(
    eventId: string,
    caller: AuthenticatedUser,
  ): Promise<EventSalesResponse> {
    // Raw SQL: a scoped three-way left join with defaults reads more plainly than the builder.
    // A flag, not a null wildcard: a caller with no organization then matches nothing.
    const rows: SalesRow[] = await this.dataSource.query(
      `SELECT t.id AS ticket_type_id, t.name,
              COALESCE(s.tickets_sold, 0) AS tickets_sold,
              COALESCE(s.credits_earned, 0) AS credits_earned
         FROM events e
         LEFT JOIN ticket_types t ON t.event_id = e.id
         LEFT JOIN ticket_type_sales s ON s.ticket_type_id = t.id
        WHERE e.id = $1 AND ($2::boolean OR e.organization_id = $3)
        ORDER BY t.price_credits, t.name`,
      [eventId, caller.role === Role.Admin, caller.organizationId],
    );

    // No row at all: the event does not exist, or it is not the caller's.
    if (rows.length === 0) {
      throw new NotFoundException(EVENT_NOT_FOUND);
    }

    return {
      eventId,
      ticketTypes: rows.flatMap((row): TicketTypeSalesResponse[] =>
        row.ticket_type_id === null || row.name === null
          ? []
          : [
              {
                ticketTypeId: row.ticket_type_id,
                name: row.name,
                ticketsSold: row.tickets_sold,
                creditsEarned: row.credits_earned,
              },
            ],
      ),
    };
  }
}
