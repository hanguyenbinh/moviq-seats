import { LockMode } from '@mikro-orm/core';
import * as bcrypt from 'bcrypt';
import { v7 as uuidv7 } from 'uuid';
import { EventEntity } from '../../src/events/infrastructure/persistence/event.entity';
import { RegistrationEntity } from '../../src/events/infrastructure/persistence/registration.entity';
import { UserEntity } from '../../src/identity/infrastructure/persistence/user.entity';
import { testEm } from './db';

export interface TestUser {
  id: string;
  email: string;
  password: string;
  role: 'USER' | 'ADMIN';
  tokenVersion: number;
}

let counter = 0;
const unique = (): string => `${Date.now().toString(36)}${(counter++).toString(36)}`;

/** Persists an app_user through the ORM (bcrypt cost 4 for speed). */
export async function insertUser(
  o: {
    role?: 'USER' | 'ADMIN';
    status?: 'ACTIVE' | 'DISABLED' | 'DELETED';
    email?: string;
    name?: string;
    password?: string;
    mustChangePassword?: boolean;
    tokenVersion?: number;
    preferredLocale?: 'en' | 'vi' | null;
  } = {},
): Promise<TestUser> {
  const em = await testEm();
  const email = o.email ?? `user-${unique()}@seats.test`;
  const password = o.password ?? 'Passw0rd!test';
  const user = em.create(UserEntity, {
    id: uuidv7(),
    name: o.name ?? `User ${email.split('@')[0]}`,
    email,
    passwordHash: await bcrypt.hash(password, 4),
    role: o.role ?? 'USER',
    status: o.status ?? 'ACTIVE',
    tokenVersion: o.tokenVersion ?? 1,
    mustChangePassword: o.mustChangePassword ?? false,
    preferredLocale: o.preferredLocale ?? null,
  });
  await em.flush();
  return { id: user.id, email, password, role: user.role, tokenVersion: user.tokenVersion };
}

export async function insertEvent(o: {
  createdBy: string;
  title?: string;
  startsAt?: Date;
  capacity?: number;
  status?: 'SCHEDULED' | 'CANCELLED';
}): Promise<{ id: string }> {
  const em = await testEm();
  const event = em.create(EventEntity, {
    id: uuidv7(),
    title: o.title ?? `Event ${unique()}`,
    startsAt: o.startsAt ?? new Date(Date.now() + 7 * 24 * 3600 * 1000),
    capacity: o.capacity ?? 10,
    status: o.status ?? 'SCHEDULED',
    createdBy: o.createdBy,
  });
  await em.flush();
  return { id: event.id };
}

/** Adds a registration with the next seq and keeps the event counters right (no business rules applied). */
export async function addRegistration(
  eventId: string,
  userId: string,
  status: 'CONFIRMED' | 'WAITLISTED' | 'CANCELLED',
): Promise<{ id: string; seq: number }> {
  const em = await testEm();
  return em.transactional(async (tx) => {
    const event = await tx.findOneOrFail(EventEntity, eventId, { lockMode: LockMode.PESSIMISTIC_WRITE });
    const seq = event.nextSeq;
    event.nextSeq = seq + 1;
    if (status === 'CONFIRMED') event.confirmedCount += 1;
    if (status === 'WAITLISTED') event.waitlistCount += 1;
    const now = new Date();
    const reg = tx.create(RegistrationEntity, {
      id: uuidv7(),
      eventId,
      userId,
      status,
      seq,
      confirmedAt: status === 'CONFIRMED' ? now : null,
      cancelledAt: status === 'CANCELLED' ? now : null,
      cancelledBy: status === 'CANCELLED' ? 'SELF' : null,
    });
    return { id: reg.id, seq };
  });
}
