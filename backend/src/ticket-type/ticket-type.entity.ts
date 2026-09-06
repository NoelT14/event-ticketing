import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Event } from '../event/event.entity.js';

@Entity('ticket_types')
export class TicketType {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', name: 'event_id' })
  eventId: string;

  @ManyToOne(() => Event, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'event_id' })
  event: Event;

  @Column({ type: 'text' })
  name: string;

  @Column({ type: 'int' })
  priceCredits: number;

  @Column({ type: 'int' })
  quantityTotal: number;

  @Column({ type: 'int' })
  quantityAvailable: number;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
