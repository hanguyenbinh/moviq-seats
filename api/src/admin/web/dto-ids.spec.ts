import 'reflect-metadata';
import { MarkReadDto } from '../../notifications/web/notifications.dto';
import { SeatsValidationPipe } from '../../shared/web/validation.pipe';
import { AddRegistrationDto, AdminCreateEventDto, BulkCancelEventsDto, BulkRemoveRegistrationsDto } from './events.dto';
import { BulkUsersDto } from './users.dto';

const U = '0190a6f0-0000-7000-8000-00000000abcd';
const UP = U.toUpperCase();
const run = (type: new () => object, value: object) => new SeatsValidationPipe().transform(value, { type: 'body', metatype: type });

/** Review finding A1: a body uuid reaches lock and cache keys, so it is canonical (lower-case) after validation. */
describe('body uuids are lower-cased', () => {
  it('happy: organizerId / userId', async () => {
    expect(await run(AdminCreateEventDto, { title: 't', startsAt: 's', capacity: 1, organizerId: UP })).toMatchObject({ organizerId: U });
    expect(await run(AddRegistrationDto, { userId: UP })).toMatchObject({ userId: U });
  });
  it('happy: id arrays', async () => {
    expect(await run(BulkCancelEventsDto, { ids: [UP] })).toMatchObject({ ids: [U] });
    expect(await run(BulkRemoveRegistrationsDto, { registrationIds: [UP] })).toMatchObject({ registrationIds: [U] });
    expect(await run(BulkUsersDto, { action: 'disable', ids: [UP] })).toMatchObject({ ids: [U] });
    expect(await run(MarkReadDto, { ids: [UP] })).toMatchObject({ ids: [U] });
  });
  it('edge: the same id in two cases is a duplicate (400), not two ids', async () => {
    await expect(run(BulkCancelEventsDto, { ids: [U, UP] })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
  it('validation: a non-uuid still fails', async () => {
    await expect(run(AddRegistrationDto, { userId: 'nope' })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});
