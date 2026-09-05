import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from './user.entity.js';
import { Role } from './role.js';

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly usersRepo: Repository<User>,
  ) {}

  async create(
    email: string,
    passwordHash: string,
    role: Role = Role.User,
  ): Promise<User> {
    const user = this.usersRepo.create({ email, passwordHash, role });

    return this.usersRepo.save(user);
  }

  // Named for the credential it pulls in: passwordHash is select: false.
  async findByEmailWithPasswordHash(email: string): Promise<User | null> {
    return this.usersRepo
      .createQueryBuilder('user')
      .addSelect('user.passwordHash')
      .where('user.email = :email', { email })
      .getOne();
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.usersRepo.findOne({ where: { email } });
  }

  async findById(id: string): Promise<User | null> {
    return this.usersRepo.findOne({ where: { id } });
  }

  async setRole(id: string, role: Role): Promise<void> {
    await this.usersRepo.update({ id }, { role });
  }
}
