import { Entity, PrimaryGeneratedColumn, Column, ManyToOne, JoinColumn, CreateDateColumn, UpdateDateColumn } from "typeorm";
import { Reservation } from "../reservation/reservation.entity.js";
import { User } from "../users/user.entity.js";


@Entity('payments')
export class Payment {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column({ type: 'uuid', name: 'reservation_id' })
    reservationId: string;

    @ManyToOne(() => Reservation, { onDelete: 'RESTRICT', nullable: false })
    @JoinColumn({ name: 'reservation_id' })
    reservation: Reservation;

    @Column({ type: 'uuid', name: 'user_id' })
    userId: string;

    @ManyToOne(() => User, { onDelete: 'RESTRICT', nullable: false })
    @JoinColumn({ name: 'user_id' })
    user: User;

    @Column({ type: 'int' })
    amountCredits: number;

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt: Date;

    @UpdateDateColumn({ type: 'timestamptz' })
    updatedAt: Date;
}
