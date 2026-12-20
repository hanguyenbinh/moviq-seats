import { EntityManager } from '@mikro-orm/postgresql';
import { ReadScope } from '../../application/unit-of-work';

const EM = Symbol('seats:em');

type WithEm = ReadScope & { [EM]?: EntityManager };

/** Attaches the EntityManager to an opaque scope (unit of work only). */
export function attachEm<S extends ReadScope>(scope: S, em: EntityManager): S {
  Object.defineProperty(scope, EM, { value: em, enumerable: false });
  return scope;
}

/** Turns an opaque Tx / ReadScope back into its MikroORM EntityManager (repositories only; T025). */
export function emOf(scope: ReadScope): EntityManager {
  const em = (scope as WithEm)[EM];
  if (!em) throw new Error('emOf: scope has no EntityManager');
  return em;
}
