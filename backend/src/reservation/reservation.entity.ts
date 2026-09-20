import { Column, CreateDateColumn, Entity, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from "typeorm";
import { TicketType } from "../ticket-type/ticket-type.entity.js";
import { User } from "../users/user.entity.js";
import { ReservationStatus } from "./reservation-status.js";

@Entity('reservations')
export class Reservation {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column({ type: 'uuid', name: 'user_id' })
    userId: string;

    @ManyToOne(() => User, { onDelete: "RESTRICT", nullable: false })
    @JoinColumn({ name: 'user_id' })

    @Column({ type: 'uuid', name: 'ticket_type_id' })
    ticketTypeId: string;


    @ManyToOne(() => TicketType, { onDelete: 'RESTRICT', nullable: false })
    @JoinColumn({ name: 'ticket_type_id' })
    ticketType: TicketType;

    @Column({ type: 'int' })
    quantity: number;

    @Column({ type: 'text', default: ReservationStatus.Pending })
    status: ReservationStatus;

    @Column({ type: 'timestamptz' })
    expiresAt: Date;

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt: Date;

    @UpdateDateColumn({ type: 'timestamptz' })
    updatedAt: Date;


}
