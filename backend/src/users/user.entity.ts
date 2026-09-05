import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Role } from './role.js';

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'text', unique: true })
  email: string;

  /**
   * `select: false` keeps the hash out of every query that does not explicitly
   * ask for it, so it cannot be leaked by accident. Slice 2 has to opt back in
   * with `addSelect` to verify a password.
   */
  @Column({ type: 'text', select: false })
  passwordHash: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @Column({ type: 'text', default: Role.User })
  role: Role;
}
