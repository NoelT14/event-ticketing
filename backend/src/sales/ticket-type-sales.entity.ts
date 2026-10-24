import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('ticket_type_sales')
export class TicketTypeSales {
  @PrimaryColumn({ type: 'uuid' })
  ticketTypeId: string;

  @Column({ type: 'int', default: 0 })
  ticketsSold: number;

  @Column({ type: 'int', default: 0 })
  creditsEarned: number;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
