import 'reflect-metadata';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsDateString,
  IsDefined,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
  validate,
} from 'class-validator';
import { Type } from 'class-transformer';
import { DomainError } from '../domain/domain-error';
import { SeatsValidationPipe, toFieldErrors, UuidParamPipe } from './validation.pipe';

enum Color {
  Red = 'red',
  Blue = 'blue',
}

class Child {
  @IsString() label!: unknown;
}

class Everything {
  @IsDefined() req!: unknown;
  @IsNotEmpty() notEmpty!: unknown;
  @MinLength(3) short!: unknown;
  @MaxLength(2) long!: unknown;
  @IsEmail() email!: unknown;
  @IsUUID() id!: unknown;
  @IsInt() int!: unknown;
  @Min(5) small!: unknown;
  @Max(5) big!: unknown;
  @IsIn(['a', 'b']) choice!: unknown;
  @IsEnum(Color) color!: unknown;
  @IsDateString() when!: unknown;
  @IsISO8601() iso!: unknown;
  @IsArray() list!: unknown;
  @ArrayMinSize(2) few!: unknown;
  @ArrayMaxSize(1) many!: unknown;
  @ArrayUnique() dupes!: unknown;
  @ValidateNested() @Type(() => Child) child!: Child;
}

/** Coverage review 2026-12-19: class-validator constraint → rule + params of R§12 (T028). */
describe('toFieldErrors', () => {
  it('happy: every mapped constraint gives its rule and params; nested fields are dotted', async () => {
    const o = Object.assign(new Everything(), {
      notEmpty: '',
      short: 'ab',
      long: 'abc',
      email: 'x',
      id: 'x',
      int: 1.5,
      small: 1,
      big: 9,
      choice: 'c',
      color: 'green',
      when: 'x',
      iso: 'x',
      list: 'x',
      few: [1],
      many: [1, 2],
      dupes: [1, 1],
      child: Object.assign(new Child(), { label: 5 }),
    });
    const fields = toFieldErrors(await validate(o));
    const byField = Object.fromEntries(fields.map((f) => [f.field, { rule: f.rule, params: f.params }]));
    expect(byField).toEqual({
      req: { rule: 'required', params: {} },
      notEmpty: { rule: 'required', params: {} },
      short: { rule: 'minLength', params: { min: 3 } },
      long: { rule: 'maxLength', params: { max: 2 } },
      email: { rule: 'email', params: {} },
      id: { rule: 'uuid', params: {} },
      int: { rule: 'integer', params: {} },
      small: { rule: 'min', params: { min: 5 } },
      big: { rule: 'max', params: { max: 5 } },
      choice: { rule: 'oneOf', params: { values: ['a', 'b'] } },
      color: { rule: 'oneOf', params: { values: ['red', 'blue'] } },
      when: { rule: 'dateTime', params: {} },
      iso: { rule: 'dateTime', params: {} },
      list: { rule: 'arraySize', params: {} },
      few: { rule: 'arraySize', params: { min: 2 } },
      many: { rule: 'arraySize', params: { max: 1 } },
      dupes: { rule: 'unique', params: {} },
      'child.label': { rule: 'string', params: {} },
    });
  });

  it('edge: a constraint named like a rule keeps its name; an unknown one maps to required; no target → no params', () => {
    expect(
      toFieldErrors([
        { property: 'a', constraints: { cursor: 'x' }, children: [] },
        { property: 'b', constraints: { somethingElse: 'x' } },
        { property: 'c', constraints: { minLength: 'x' } },
        { property: 'd' },
      ]),
    ).toEqual([
      { field: 'a', rule: 'cursor', params: {} },
      { field: 'b', rule: 'required', params: {} },
      { field: 'c', rule: 'minLength', params: { min: undefined } },
    ]);
  });

  it('edge: a prefix is put before every field', () => {
    expect(toFieldErrors([{ property: 'x', constraints: { isString: 'x' } }], 'body')).toEqual([
      { field: 'body.x', rule: 'string', params: {} },
    ]);
  });
});

describe('SeatsValidationPipe', () => {
  it('negative: an unknown field → DomainError VALIDATION_FAILED with unknownField', async () => {
    const pipe = new SeatsValidationPipe();
    await expect(pipe.transform({ label: 'a', extra: 1 }, { type: 'body', metatype: Child })).rejects.toEqual(
      new DomainError('VALIDATION_FAILED', {}, [{ field: 'extra', rule: 'unknownField', params: {} }]),
    );
  });
});

describe('UuidParamPipe', () => {
  it('edge (A1): an upper-case uuid returns in canonical lower-case form', () => {
    expect(new UuidParamPipe('id').transform('0190A6F0-0000-7000-8000-00000000ABCD')).toBe('0190a6f0-0000-7000-8000-00000000abcd');
  });

  it('happy: a uuid passes through', () => {
    expect(new UuidParamPipe('id').transform('0190a6f0-0000-7000-8000-000000000000')).toBe('0190a6f0-0000-7000-8000-000000000000');
  });

  it.each(['x', '', 5 as unknown as string])('validation: %p → VALIDATION_FAILED on the named field', (v) => {
    expect(() => new UuidParamPipe('eventId').transform(v)).toThrow(
      new DomainError('VALIDATION_FAILED', {}, [{ field: 'eventId', rule: 'uuid', params: {} }]),
    );
  });
});

class TwoRules {
  @MinLength(3)
  @IsString()
  word!: unknown;
}

describe('toFieldErrors lookup (coverage review)', () => {
  it('edge: two decorators on one property → the params of the failing one are found', async () => {
    expect(toFieldErrors(await validate(Object.assign(new TwoRules(), { word: 'ab' })))).toEqual([
      { field: 'word', rule: 'minLength', params: { min: 3 } },
    ]);
  });
});
