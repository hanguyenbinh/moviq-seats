import { IsDefined } from 'class-validator';

/** Presence only; types, bounds and formats are domain rules (R§12, `validateNewEvent`). */
export class CreateEventDto {
  @IsDefined() title!: unknown;
  @IsDefined() startsAt!: unknown;
  @IsDefined() capacity!: unknown;
}
