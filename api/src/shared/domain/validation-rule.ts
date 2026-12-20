/**
 * Field validation rules sent in `fields[].rule` (R§12). The web shows t('validation.' + rule, params).
 * Plain TypeScript with no imports: copied into the web app by web/scripts/copy-contracts.mjs.
 */
export const ValidationRule = {
  required: 'required',
  string: 'string',
  minLength: 'minLength',
  maxLength: 'maxLength',
  email: 'email',
  uuid: 'uuid',
  integer: 'integer',
  min: 'min',
  max: 'max',
  oneOf: 'oneOf',
  dateTime: 'dateTime',
  maxFuture: 'maxFuture',
  passwordBytes: 'passwordBytes',
  arraySize: 'arraySize',
  unique: 'unique',
  unknownField: 'unknownField',
  atLeastOneField: 'atLeastOneField',
  malformedJson: 'malformedJson',
  cursor: 'cursor',
  sort: 'sort',
  keyFormat: 'keyFormat',
} as const;

export type ValidationRule = (typeof ValidationRule)[keyof typeof ValidationRule];
