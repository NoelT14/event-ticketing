import {
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { EventService } from './event.service.js';
import type { AuthenticatedUser } from '../auth/authenticated-request.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { Roles } from '../auth/roles.decorator.js';
import { Role } from '../users/role.js';
import { EventResponse, toEventResponse } from './dto/event-response.dto.js';
import { UpdateEventDto } from './dto/event.dto.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { paginated, Paginated } from '../common/types/paginated.js';
import {
  DEFAULT_PAGE_SIZE,
  PaginationQueryDto,
} from '../common/dto/pagination-query.dto.js';
import { cacheKeys } from '../cache/cache-keys.js';
import { CacheService } from '../cache/cache.service.js';
import { redisConfig } from '../config/redis.config.js';
import {
  EventDetailsResponse,
  toEventDetailsReponse,
} from './dto/event-details-response.dto.js';

@Controller('events')
export class EventController {
  constructor(
    private readonly eventService: EventService,
    private readonly cacheService: CacheService,
    @Inject(redisConfig.KEY)
    private readonly config: ConfigType<typeof redisConfig>,
  ) { }

  @Get()
  async list(
    @Query() dto: PaginationQueryDto,
  ): Promise<Paginated<EventResponse>> {
    // Only the first page is cached: every limit/offset pair would be a new key.
    if (dto.offset !== 0 || dto.limit !== DEFAULT_PAGE_SIZE) {
      return this.loadPage(dto);
    }

    return this.cacheService.wrap(cacheKeys.eventsFirstPage(), () =>
      this.loadPage(dto),
    );
  }

  @Get(':id')
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<EventDetailsResponse> {
    if (await this.cacheService.exists(cacheKeys.eventMissing(id))) {
      throw new NotFoundException('Event not found');
    }

    const cached = await this.cacheService.read<EventDetailsResponse>(
      cacheKeys.eventDetail(id),
    );

    if (cached !== null) {
      return cached;
    }

    try {
      const event = await this.eventService.findPublishedById(id);

      const detail = toEventDetailsReponse(
        event,
        await this.eventService.listTicketTypes(event.id),
      );

      await this.cacheService.write(
        cacheKeys.eventDetail(id),
        detail,
        this.config.cacheDetailTtlSeconds,
      );

      return detail;
    } catch (error) {
      if (error instanceof NotFoundException) {
        await this.cacheService.remember(
          cacheKeys.eventMissing(id),
          this.config.cacheMissingTtlSeconds,
        );
      }

      throw error;
    }
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.Organizer, Role.Admin)
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() caller: AuthenticatedUser,
    @Body() updateEventDto: UpdateEventDto,
  ): Promise<EventResponse> {
    return toEventResponse(
      await this.eventService.updateForCaller(id, caller, updateEventDto),
    );
  }

  @Post(':id/publish')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.Organizer, Role.Admin)
  async publish(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() caller: AuthenticatedUser,
  ): Promise<EventResponse> {
    return toEventResponse(
      await this.eventService.publishForCaller(id, caller),
    );
  }

  private async loadPage(
    dto: PaginationQueryDto,
  ): Promise<Paginated<EventResponse>> {
    const [events, total] = await this.eventService.listPublished(
      dto.limit,
      dto.offset,
    );

    return paginated(events.map(toEventResponse), total, dto);
  }
}
