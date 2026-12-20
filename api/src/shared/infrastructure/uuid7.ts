import { v7 as uuidv7 } from 'uuid';
import { IdGenerator } from '../application/id-generator';

export class Uuid7Generator implements IdGenerator {
  next(): string {
    return uuidv7();
  }
}
