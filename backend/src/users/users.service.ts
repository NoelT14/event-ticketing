import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from './user.entity.js';
import { Role } from './role.js';
import { appConfig } from '../config/app.config.js';
import type { ConfigType } from '@nestjs/config';

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly usersRepo: Repository<User>,
    @Inject(appConfig.KEY)
    private readonly appConfiguration: ConfigType<typeof appConfig>,
  ) {}

  async create(
    email: string,
    passwordHash: string,
    role: Role = Role.User,
  ): Promise<User> {
    const user = this.usersRepo.create({
      email,
      passwordHash,
      role,
      credits: this.appConfiguration.startingCredits,
    });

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

  async grantCredits(id: string, amount: number): Promise<User> {
    const { affected } = await this.usersRepo.increment(
      { id },
      'credits',
      amount,
    );

    if (affected === 0) {
      throw new NotFoundException('User Not Found');
    }

    const user = await this.findById(id);

    if (user === null) {
      throw new NotFoundException('User Not Found');
    }

    return user;
  }
}
