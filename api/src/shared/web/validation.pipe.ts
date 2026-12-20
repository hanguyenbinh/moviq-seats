import { ArgumentMetadata, Injectable, PipeTransform, ValidationError, ValidationPipe } from '@nestjs/common';
import { getMetadataStorage, isUUID } from 'class-validator';
import { DomainError, FieldError } from '../domain/domain-error';
import { ValidationRule } from '../domain/validation-rule';

type RuleOf = (c: unknown[]) => { rule: ValidationRule; params: Record<string, unknown> };

/** class-validator constraint → rule and params of R§12 (custom validators use the rule name itself). */
const RULES: Record<string, RuleOf> = {
  isDefined: () => ({ rule: 'required', params: {} }),
  isNotEmpty: () => ({ rule: 'required', params: {} }),
  isString: () => ({ rule: 'string', params: {} }),
  minLength: (c) => ({ rule: 'minLength', params: { min: c[0] } }),
  maxLength: (c) => ({ rule: 'maxLength', params: { max: c[0] } }),
  isEmail: () => ({ rule: 'email', params: {} }),
  isUuid: () => ({ rule: 'uuid', params: {} }),
  isInt: () => ({ rule: 'integer', params: {} }),
  min: (c) => ({ rule: 'min', params: { min: c[0] } }),
  max: (c) => ({ rule: 'max', params: { max: c[0] } }),
  isIn: (c) => ({ rule: 'oneOf', params: { values: c[0] } }),
  isEnum: (c) => ({ rule: 'oneOf', params: { values: Object.values((c[0] as object) ?? {}) } }),
  isDateString: () => ({ rule: 'dateTime', params: {} }),
  isIso8601: () => ({ rule: 'dateTime', params: {} }),
  isArray: () => ({ rule: 'arraySize', params: {} }),
  arrayMinSize: (c) => ({ rule: 'arraySize', params: { min: c[0] } }),
  arrayMaxSize: (c) => ({ rule: 'arraySize', params: { max: c[0] } }),
  arrayUnique: () => ({ rule: 'unique', params: {} }),
  whitelistValidation: () => ({ rule: 'unknownField', params: {} }),
};

function constraintsOf(target: object | undefined, property: string, key: string): unknown[] {
  if (!target) return [];
  const metas = getMetadataStorage().getTargetValidationMetadatas(target.constructor, '', true, false);
  const meta = metas.find((m) => m.propertyName === property && (m.name === key || m.type === key));
  return meta?.constraints ?? [];
}

/** Flattens class-validator errors into `fields[{field, rule, params}]` (nested paths dotted). */
export function toFieldErrors(errors: ValidationError[], prefix = ''): FieldError[] {
  const out: FieldError[] = [];
  for (const e of errors) {
    const field = prefix ? `${prefix}.${e.property}` : e.property;
    for (const key of Object.keys(e.constraints ?? {})) {
      const known = RULES[key];
      if (known) out.push({ field, ...known(constraintsOf(e.target, e.property, key)) });
      else if (key in ValidationRule) out.push({ field, rule: key as ValidationRule, params: {} });
      else out.push({ field, rule: 'required', params: {} });
    }
    if (e.children?.length) out.push(...toFieldErrors(e.children, field));
  }
  return out;
}

/** class-validator → DomainError(VALIDATION_FAILED, fields[{field, rule, params}]) (R§3 step 7, R§12; T028). */
@Injectable()
export class SeatsValidationPipe extends ValidationPipe {
  constructor() {
    super({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      validationError: { target: true, value: false },
      exceptionFactory: (errors) => new DomainError('VALIDATION_FAILED', {}, toFieldErrors(errors)),
    });
  }
}

/** `:id` must be a uuid → 400 VALIDATION_FAILED field `<name>` rule `uuid` (R§12; T028). Returned lower-case: the canonical form is what cache, lock and admission keys use (review A1). */
export class UuidParamPipe implements PipeTransform<string, string> {
  constructor(readonly field: string) {}
  transform(value: string, _metadata?: ArgumentMetadata): string {
    if (typeof value !== 'string' || !isUUID(value)) {
      throw new DomainError('VALIDATION_FAILED', {}, [{ field: this.field, rule: 'uuid', params: {} }]);
    }
    return value.toLowerCase();
  }
}
